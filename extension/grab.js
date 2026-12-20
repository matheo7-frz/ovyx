// Moteur de téléchargement : lit les flux HLS (.m3u8) et DASH (.mpd),
// télécharge l'image et le son dans la meilleure qualité, puis les assemble en un seul MP4.
// Les requêtes utilisent la session du navigateur telle quelle (cookies conservés, jamais modifiés).

const Grab = (() => {
  const CONCURRENCY = 6;
  const RETRIES = 4;

  class DrmError extends Error {}

  async function fetchText(url) {
    const r = await fetch(url, { credentials: 'include' });
    if (!r.ok) throw new Error('HTTP ' + r.status + ' sur ' + url);
    return { text: await r.text(), url: r.url || url };
  }

  const abs = (u, base) => new URL(u, base).href;

  function attrs(s) {
    const o = {};
    const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
    let m;
    while ((m = re.exec(s))) o[m[1]] = m[2].replace(/^"|"$/g, '');
    return o;
  }

  function extOf(url, fallback) {
    try {
      const m = new URL(url).pathname.match(/\.([a-z0-9]{2,4})$/i);
      if (m) {
        const e = m[1].toLowerCase();
        if (e === 'm4s' || e === 'm4v' || e === 'm4a' || e === 'cmfv' || e === 'cmfa') return 'mp4';
        if (['ts', 'mp4', 'webm', 'aac', 'mp3'].includes(e)) return e;
      }
    } catch {}
    return fallback;
  }

  // ---------- HLS ----------
  // Choisit la piste son : la langue voulue, sinon celle par défaut du site
  function pickLang(list, lang, getLang) {
    if (!list.length) return null;
    if (lang && lang !== 'orig') {
      const m = list.filter(x => (getLang(x) || '').startsWith(lang) ||
        (lang === 'fr' && /fran|french/i.test(x.name || '')) || (lang === 'en' && /engl/i.test(x.name || '')));
      if (m.length) return m[0];
    }
    return null;
  }

  async function analyzeHls(url, lang) {
    const { text, url: base } = await fetchText(url);
    if (!text.includes('#EXT-X-STREAM-INF')) {
      return [{ label: 'Qualité unique', height: 0, bw: 0, video: { hls: base }, audio: null }];
    }
    const lines = text.split(/\r?\n/);
    const variants = [];
    const audios = {};
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i].trim();
      if (l.startsWith('#EXT-X-MEDIA:')) {
        const a = attrs(l.slice(13));
        if (a.TYPE === 'AUDIO' && a.URI) {
          (audios[a['GROUP-ID']] ||= []).push({ uri: abs(a.URI, base), def: a.DEFAULT === 'YES', name: a.NAME || '', lang: (a.LANGUAGE || '').toLowerCase() });
        }
      } else if (l.startsWith('#EXT-X-STREAM-INF:')) {
        const a = attrs(l.slice(18));
        let j = i + 1;
        while (j < lines.length && (!lines[j].trim() || lines[j].trim().startsWith('#'))) j++;
        if (j < lines.length) {
          const res = (a.RESOLUTION || '').split('x');
          variants.push({ uri: abs(lines[j].trim(), base), bw: +a.BANDWIDTH || 0, height: +res[1] || 0, width: +res[0] || 0, audio: a.AUDIO, codecs: a.CODECS || '' });
        }
      }
    }
    // Ignore les variantes « image seulement » (I-frame) et garde la meilleure par résolution
    const best = {};
    for (const v of variants) {
      const k = v.height || v.bw;
      if (!best[k] || best[k].bw < v.bw) best[k] = v;
    }
    return Object.values(best)
      .sort((a, b) => (b.height - a.height) || (b.bw - a.bw))
      .map(v => {
        const group = v.audio && audios[v.audio];
        const au = group ? (pickLang(group, lang, x => x.lang) || group.find(x => x.def) || group[0]) : null;
        return {
          label: v.height ? qualityName(v.height) : Math.round(v.bw / 1000) + ' kb/s',
          height: v.height, bw: v.bw,
          video: { hls: v.uri },
          audio: au && au.uri !== v.uri ? { hls: au.uri } : null
        };
      });
  }

  async function resolveHlsTrack(url) {
    const { text, url: base } = await fetchText(url);
    const lines = text.split(/\r?\n/);
    const segs = [];
    let init = null, br = null, lastEnd = 0;
    for (const raw of lines) {
      const l = raw.trim();
      if (!l) continue;
      if (l.startsWith('#EXT-X-KEY:') || l.startsWith('#EXT-X-SESSION-KEY:')) {
        const a = attrs(l.slice(l.indexOf(':') + 1));
        if (a.METHOD && a.METHOD !== 'NONE') throw new DrmError('Ce flux est chiffré / protégé : il ne peut pas être téléchargé.');
      } else if (l.startsWith('#EXT-X-MAP:')) {
        const a = attrs(l.slice(11));
        init = { url: abs(a.URI, base), range: a.BYTERANGE ? byterange(a.BYTERANGE, 0).range : null };
      } else if (l.startsWith('#EXT-X-BYTERANGE:')) {
        br = l.slice(17);
      } else if (!l.startsWith('#')) {
        const seg = { url: abs(l, base) };
        if (br) { const b = byterange(br, lastEnd); seg.range = b.range; lastEnd = b.end; br = null; }
        segs.push(seg);
      }
    }
    if (!segs.length) throw new Error('Liste de morceaux vide.');
    const ext = init ? 'mp4' : extOf(segs[0].url, 'ts');
    return { init, segs, ext: ext === 'webm' ? 'webm' : ext, live: !text.includes('#EXT-X-ENDLIST') };
  }

  function byterange(s, lastEnd) {
    const [len, off] = s.split('@');
    const start = off !== undefined ? +off : lastEnd;
    return { range: [start, start + +len - 1], end: start + +len };
  }

  // ---------- DASH ----------
  function isoDur(s) {
    if (!s) return 0;
    const m = s.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?/);
    if (!m) return 0;
    return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
  }

  const kids = (el, name) => Array.from(el.children).filter(c => c.localName === name);
  const kid = (el, name) => kids(el, name)[0] || null;

  function baseOf(el, parentBase) {
    const b = kid(el, 'BaseURL');
    return b ? abs(b.textContent.trim(), parentBase) : parentBase;
  }

  function fillTpl(tpl, rep, number, time) {
    return tpl.replace(/\$(RepresentationID|Number|Time|Bandwidth)(?:%0(\d+)d)?\$/g, (_, k, pad) => {
      let v = k === 'RepresentationID' ? rep.id : k === 'Number' ? number : k === 'Time' ? time : rep.bw;
      v = String(v);
      return pad ? v.padStart(+pad, '0') : v;
    }).replace(/\$\$/g, '$');
  }

  function mergedTemplate(as, repEl) {
    const a = kid(as, 'SegmentTemplate');
    const r = kid(repEl, 'SegmentTemplate');
    if (!a && !r) return null;
    const get = n => (r && r.getAttribute(n)) ?? (a && a.getAttribute(n));
    const tl = (r && kid(r, 'SegmentTimeline')) || (a && kid(a, 'SegmentTimeline'));
    return {
      media: get('media'), init: get('initialization'),
      start: +(get('startNumber') ?? 1), timescale: +(get('timescale') || 1),
      duration: +(get('duration') || 0), timeline: tl
    };
  }

  function dashSegments(as, repEl, rep, base, periodDur) {
    const t = mergedTemplate(as, repEl);
    if (t && t.media) {
      const segs = [];
      const init = t.init ? { url: abs(fillTpl(t.init, rep, t.start, 0), base) } : null;
      if (t.timeline) {
        let time = 0, n = t.start;
        const S = kids(t.timeline, 'S');
        S.forEach((s, i) => {
          if (s.hasAttribute('t')) time = +s.getAttribute('t');
          const d = +s.getAttribute('d');
          let r = +(s.getAttribute('r') || 0);
          if (r < 0) {
            const next = S[i + 1] && S[i + 1].hasAttribute('t') ? +S[i + 1].getAttribute('t') : periodDur * t.timescale;
            r = Math.ceil((next - time) / d) - 1;
          }
          for (let k = 0; k <= r; k++) {
            segs.push({ url: abs(fillTpl(t.media, rep, n++, time), base) });
            time += d;
          }
        });
      } else if (t.duration) {
        const count = Math.ceil(periodDur * t.timescale / t.duration);
        for (let k = 0; k < count; k++) segs.push({ url: abs(fillTpl(t.media, rep, t.start + k, k * t.duration), base) });
      }
      return { init, segs };
    }
    const list = kid(repEl, 'SegmentList') || kid(as, 'SegmentList');
    if (list) {
      const ie = kid(list, 'Initialization');
      const init = ie ? { url: abs(ie.getAttribute('sourceURL') || '', base), range: rangeAttr(ie.getAttribute('range')) } : null;
      const segs = kids(list, 'SegmentURL').map(s => ({
        url: s.getAttribute('media') ? abs(s.getAttribute('media'), base) : base,
        range: rangeAttr(s.getAttribute('mediaRange'))
      }));
      return { init, segs };
    }
    // Fichier unique (SegmentBase ou juste BaseURL) : on prend le fichier entier
    return { init: null, segs: [{ url: base }] };
  }

  function rangeAttr(s) {
    if (!s) return null;
    const [a, b] = s.split('-').map(Number);
    return [a, b];
  }

  async function analyzeDash(url, lang) {
    const { text, url: mpdUrl } = await fetchText(url);
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const mpd = doc.documentElement;
    if (mpd.localName !== 'MPD') throw new Error('Fichier DASH illisible.');
    if (doc.getElementsByTagNameNS('*', 'ContentProtection').length) {
      throw new DrmError('Cette vidéo est protégée par DRM : elle ne peut pas être téléchargée.');
    }
    if (mpd.getAttribute('type') === 'dynamic') throw new Error('Les directs (lives) en DASH ne sont pas pris en charge.');

    const total = isoDur(mpd.getAttribute('mediaPresentationDuration'));
    const mpdBase = baseOf(mpd, mpdUrl);
    const periods = kids(mpd, 'Period');
    // Garde la période la plus longue (évite les pubs insérées)
    let period = periods[0], pDur = 0;
    for (const p of periods) {
      const d = isoDur(p.getAttribute('duration')) || (periods.length === 1 ? total : 0);
      if (d >= pDur) { pDur = d; period = p; }
    }
    if (!pDur) pDur = total;
    const pBase = baseOf(period, mpdBase);

    const videos = [], audios = [];
    for (const as of kids(period, 'AdaptationSet')) {
      const asBase = baseOf(as, pBase);
      for (const repEl of kids(as, 'Representation')) {
        const mime = repEl.getAttribute('mimeType') || as.getAttribute('mimeType') || '';
        const type = as.getAttribute('contentType') || mime.split('/')[0];
        const rep = {
          id: repEl.getAttribute('id'), bw: +repEl.getAttribute('bandwidth') || 0,
          height: +(repEl.getAttribute('height') || as.getAttribute('height') || 0),
          width: +(repEl.getAttribute('width') || as.getAttribute('width') || 0),
          ext: /webm/.test(mime) ? 'webm' : 'mp4',
          lang: (as.getAttribute('lang') || repEl.getAttribute('lang') || '').toLowerCase()
        };
        const base = baseOf(repEl, asBase);
        rep.track = { ...dashSegments(as, repEl, rep, base, pDur), ext: rep.ext };
        if (type === 'video') videos.push(rep);
        else if (type === 'audio') audios.push(rep);
      }
    }
    audios.sort((a, b) => b.bw - a.bw);
    const chosen = pickLang(audios, lang, x => x.lang) || audios[0];
    const audio = chosen ? chosen.track : null;
    if (!videos.length && audio) return [{ label: 'Audio', height: 0, bw: audios[0].bw, video: audio, audio: null }];

    const best = {};
    for (const v of videos) {
      const k = v.height || v.bw;
      if (!best[k] || best[k].bw < v.bw) best[k] = v;
    }
    return Object.values(best)
      .sort((a, b) => (b.height - a.height) || (b.bw - a.bw))
      .map(v => ({ label: v.height ? qualityName(v.height) : Math.round(v.bw / 1000) + ' kb/s', height: v.height, bw: v.bw, video: v.track, audio }));
  }

  function qualityName(h) {
    const tag = h >= 2160 ? ' · 4K' : h >= 1440 ? ' · 2K' : h >= 1080 ? ' · Full HD' : h >= 720 ? ' · HD' : '';
    return h + 'p' + tag;
  }

  async function analyze(url, kind, lang) {
    if (kind === 'file') return [{ label: 'Fichier', height: 0, bw: 0, video: { init: null, segs: [{ url }], ext: extOf(url, 'mp4') }, audio: null }];
    return kind === 'dash' ? analyzeDash(url, lang) : analyzeHls(url, lang);
  }

  // Durée d'un flux (en secondes) pour reconnaître la vraie vidéo d'une bande-annonce
  async function duration(url, kind) {
    try {
      const { text, url: base } = await fetchText(url);
      if (kind === 'dash') return isoDur((text.match(/mediaPresentationDuration="([^"]+)"/) || [])[1]);
      let t = text;
      if (t.includes('#EXT-X-STREAM-INF')) {
        const first = t.split(/\r?\n/).find(l => l.trim() && !l.startsWith('#'));
        if (!first) return 0;
        t = (await fetchText(abs(first.trim(), base))).text;
      }
      return [...t.matchAll(/#EXTINF:([\d.]+)/g)].reduce((s, m) => s + parseFloat(m[1]), 0);
    } catch { return 0; }
  }

  async function resolveTrack(t) {
    return t.hls ? resolveHlsTrack(t.hls) : t;
  }

  // ---------- Téléchargement des morceaux ----------
  async function fetchPart(p, signal) {
    let err;
    for (let a = 0; a < RETRIES; a++) {
      try {
        const headers = p.range ? { Range: `bytes=${p.range[0]}-${p.range[1]}` } : undefined;
        const r = await fetch(p.url, { credentials: 'include', headers, signal });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return new Uint8Array(await r.arrayBuffer());
      } catch (e) {
        if (signal && signal.aborted) throw e;
        err = e;
        await new Promise(res => setTimeout(res, 600 * (a + 1)));
      }
    }
    throw err;
  }

  // onProgress(doneParts, totalParts, bytes)
  async function downloadTrack(track, onProgress, signal) {
    const parts = (track.init ? [track.init] : []).concat(track.segs);
    const out = new Array(parts.length);
    let next = 0, done = 0, bytes = 0;
    async function worker() {
      while (true) {
        if (signal && signal.aborted) throw new DOMException('Annulé', 'AbortError');
        const i = next++;
        if (i >= parts.length) return;
        out[i] = await fetchPart(parts[i], signal);
        done++; bytes += out[i].length;
        onProgress && onProgress(done, parts.length, bytes);
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, parts.length) }, worker));
    const total = out.reduce((s, b) => s + b.length, 0);
    const all = new Uint8Array(total);
    let o = 0;
    for (let i = 0; i < out.length; i++) { all.set(out[i], o); o += out[i].length; out[i] = null; }
    return all;
  }

  // ---------- Assemblage image + son en un seul fichier ----------
  let ff = null;
  async function ffmpeg() {
    if (ff) return ff;
    const f = new FFmpegWASM.FFmpeg();
    await f.load({
      coreURL: chrome.runtime.getURL('lib/ffmpeg-core.js'),
      wasmURL: chrome.runtime.getURL('lib/ffmpeg-core.wasm')
    });
    ff = f;
    return f;
  }

  function resetFfmpeg() {
    try { ff && ff.terminate(); } catch {}
    ff = null;
  }

  async function run(f, args, out) {
    const code = await f.exec(args);
    if (code !== 0) throw new Error('ffmpeg code ' + code);
    const data = await f.readFile(out);
    if (!data || !data.length) throw new Error('fichier vide');
    return data;
  }

  // Renvoie { data, ext } : un seul fichier vidéo avec le son
  async function mux(video, vext, audio, aext) {
    if (!audio && vext === 'mp4') return { data: video, ext: 'mp4' };
    if (!audio && vext === 'webm') return { data: video, ext: 'webm' };
    const f = await ffmpeg();
    const vin = 'v.' + vext, ain = audio ? 'a.' + aext : null;
    await f.writeFile(vin, video);
    if (audio) await f.writeFile(ain, audio);
    const inputs = audio ? ['-i', vin, '-i', ain, '-map', '0:v:0', '-map', '1:a:0'] : ['-i', vin];
    const fixAac = (vext === 'ts' || aext === 'aac' || aext === 'ts') ? ['-bsf:a', 'aac_adtstoasc'] : [];
    const tries = [
      { out: 'out.mp4', args: [...inputs, '-c', 'copy', ...fixAac, 'out.mp4'] },
      { out: 'out.mkv', args: [...inputs, '-c', 'copy', 'out.mkv'] }
    ];
    try {
      for (const t of tries) {
        try {
          const data = await run(f, t.args, t.out);
          return { data, ext: t.out.split('.')[1] };
        } catch {}
      }
      throw new Error('Assemblage impossible');
    } finally {
      for (const n of [vin, ain, 'out.mp4', 'out.mkv']) if (n) { try { await f.deleteFile(n); } catch {} }
    }
  }

  // Convertit le son en MP3 (qualité max)
  async function toMp3(data, ext) {
    const f = await ffmpeg();
    const inp = 'in.' + (ext || 'mp4');
    await f.writeFile(inp, data);
    try {
      return await run(f, ['-i', inp, '-vn', '-c:a', 'libmp3lame', '-q:a', '0', 'out.mp3'], 'out.mp3');
    } finally {
      for (const n of [inp, 'out.mp3']) { try { await f.deleteFile(n); } catch {} }
    }
  }

  return { analyze, duration, resolveTrack, downloadTrack, mux, toMp3, resetFfmpeg, DrmError };
})();
