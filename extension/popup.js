// Fenêtre de l'extension
const AUDIO_EXT = ['mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac'];
const $ = id => document.getElementById(id);

function cleanName(s) {
  return (s || 'video').replace(/[\\/:*?"<>|~#%&{}$!'`@+=]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100) || 'video';
}

function fmtSize(b) {
  if (!b) return '';
  if (b < 1048576) return (b / 1024).toFixed(0) + ' Ko';
  if (b < 1073741824) return (b / 1048576).toFixed(1) + ' Mo';
  return (b / 1073741824).toFixed(2) + ' Go';
}

async function scanPage(tabId) {
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        const out = [];
        document.querySelectorAll('video, audio, source').forEach(e => {
          const s = e.currentSrc || e.src;
          if (s && /^https?:/i.test(s)) out.push(s);
        });
        return out;
      }
    });
    return res.flatMap(r => r.result || []);
  } catch { return []; }
}

// Pour les flux HLS : on cache les sous-listes qui appartiennent déjà à une liste principale
async function hideHlsChildren(items) {
  const hls = items.filter(i => i.kind === 'hls');
  if (hls.length < 2) return items;
  const children = new Set();
  await Promise.all(hls.map(async it => {
    try {
      const r = await fetch(it.url, { credentials: 'include' });
      const t = await r.text();
      if (t.includes('#EXT-X-STREAM-INF')) {
        it.master = true;
        t.split(/\r?\n/).forEach(l => {
          const m = l.match(/URI="([^"]+)"/);
          const u = m ? m[1] : (!l.startsWith('#') && l.trim()) ? l.trim() : null;
          if (u) try { children.add(new URL(u, r.url).href.split('?')[0]); } catch {}
        });
      }
    } catch {}
  }));
  return items.filter(i => i.kind !== 'hls' || i.master || !children.has(i.url.split('?')[0]));
}

async function showLicense() {
  const st = await licenseStatus();
  const bar = $('licbar');
  if (st.ok) {
    $('lock').classList.add('hidden');
    bar.classList.remove('hidden');
    bar.className = 'licbar ' + st.mode;
    bar.textContent = st.owner ? '👑 Créateur · accès à vie' + (st.name ? ' · ' + st.name : '') : st.mode === 'pro'
      ? '⭐ Accès Premium actif' + (st.name ? ' · ' + st.name : '')
      : '🎁 Essai gratuit : encore ' + st.daysLeft + ' jour' + (st.daysLeft > 1 ? 's' : '');
    $('foot').classList.remove('hidden');
    return true;
  }
  $('lock').classList.remove('hidden');
  bar.classList.add('hidden');
  $('foot').classList.add('hidden');
  if (st.mode === 'expired') {
    $('lockTitle').textContent = 'Ton accès est terminé';
    $('lockText').innerHTML = 'Ton mois gratuit ou ton abonnement est fini. Abonne-toi sur le site pour continuer à télécharger. Ta clé reste la même.';
    $('openSite').textContent = "Voir les offres";
    $('openSite').classList.remove('discord');
  }
  return false;
}

// Sites où le navigateur ne voit pas la vraie vidéo : on passe par l'appli PC (yt-dlp)
const APP_SITES = /(^|\.)(youtube\.com|youtu\.be|music\.youtube\.com)$/i;

function showAppCard(tab, unlocked) {
  let host = '';
  try { host = new URL(tab.url).hostname; } catch {}
  const card = $('app');
  if (!APP_SITES.test(host) || !unlocked) { card.classList.add('hidden'); return false; }
  card.classList.remove('hidden');
  $('openApp').onclick = () => {
    chrome.tabs.update(tab.id, { url: 'ovyx://telecharger?url=' + encodeURIComponent(tab.url) + '&f=' + PREFS.fmt + '&l=' + PREFS.lang });
    setTimeout(() => window.close(), 300);
  };
  $('getApp').onclick = e => { e.preventDefault(); chrome.tabs.create({ url: APP.SITE + '/#telecharger' }); };
  return true;
}

let PREFS = { fmt: 'mp4', lang: 'fr' };
async function loadPrefs() {
  const r = await chrome.storage.local.get('prefs');
  PREFS = { ...PREFS, ...(r.prefs || {}) };
  document.querySelectorAll('#fmt button').forEach(b => {
    b.classList.toggle('on', b.dataset.v === PREFS.fmt);
    b.onclick = async () => { PREFS.fmt = b.dataset.v; await chrome.storage.local.set({ prefs: PREFS }); loadPrefs(); };
  });
  $('lang').value = PREFS.lang;
  $('lang').onchange = () => { PREFS.lang = $('lang').value; chrome.storage.local.set({ prefs: PREFS }); };
}

function fmtDur(s) {
  if (!s) return '';
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
  return h ? `${h} h ${String(m).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
}

async function render(tab, unlocked) {
  const viaApp = showAppCard(tab, unlocked);
  const title = cleanName(tab.title);
  let items = await chrome.runtime.sendMessage({ cmd: 'list', tabId: tab.id }) || [];
  const known = new Set(items.map(i => i.url));
  for (const url of await scanPage(tab.id)) {
    if (known.has(url)) continue;
    known.add(url);
    const path = new URL(url).pathname;
    const m = path.match(/\.([a-z0-9]{2,4})$/i);
    const ext = m ? m[1].toLowerCase() : 'mp4';
    items.push({ url, kind: ext === 'm3u8' ? 'hls' : ext === 'mpd' ? 'dash' : 'file', ext, size: 0, name: path.split('/').pop() || 'media' });
  }
  items = await hideHlsChildren(items);
  // Durée de chaque flux : la vraie vidéo (la plus longue) passe avant les bandes-annonces et les pubs
  await Promise.all(items.filter(i => i.kind !== 'file').slice(0, 8).map(async i => { i.dur = await Grab.duration(i.url, i.kind); }));
  await Promise.all(items.filter(i => i.kind === 'file' && !AUDIO_EXT.includes(i.ext)).slice(0, 8).map(i => new Promise(res => {
    const v = document.createElement('video');
    v.preload = 'metadata'; v.muted = true;
    const end = () => { i.dur = isFinite(v.duration) ? v.duration : 0; v.src = ''; res(); };
    v.onloadedmetadata = end; v.onerror = () => res(); setTimeout(res, 2500);
    v.src = i.url;
  })));
  items.sort((a, b) => (b.dur || 0) - (a.dur || 0) || (a.kind === 'file') - (b.kind === 'file') || (b.size || 0) - (a.size || 0));
  const mainIdx = items.length > 1 && items[0].dur ? 0 : -1;

  const list = $('list');
  list.innerHTML = '';
  $('empty').classList.toggle('hidden', items.length > 0 || viaApp);

  items.forEach((it, idx) => {
    const isAudio = AUDIO_EXT.includes(it.ext);
    const stream = it.kind !== 'file';
    const div = document.createElement('div');
    div.className = 'item';

    const badge = document.createElement('div');
    badge.className = 'badge' + (stream ? ' hls' : isAudio ? ' audio' : '');
    badge.textContent = stream ? 'MAX' : it.ext;

    const info = document.createElement('div');
    info.className = 'info';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = idx === 0 && !isAudio ? title : (it.name || title);
    name.title = it.url;
    const meta = document.createElement('div');
    meta.className = 'meta';
    const d = it.dur ? '⏱ ' + fmtDur(it.dur) + ' · ' : '';
    meta.textContent = d + (stream
      ? 'Vidéo entière + son · qualité max (jusqu\'à 4K)'
      : (isAudio ? 'Audio' : 'Vidéo') + (it.size ? ' · ' + fmtSize(it.size) : '') + ' · ' + it.ext.toUpperCase());
    if (idx === mainIdx) {
      const tag = document.createElement('span');
      tag.className = 'main';
      tag.textContent = '▶ Vidéo principale';
      info.prepend(tag);
    }
    info.append(name, meta);

    const actions = document.createElement('div');
    actions.className = 'actions';
    const dl = document.createElement('button');
    dl.textContent = 'Télécharger';
    if (stream) dl.className = 'cyan';
    dl.disabled = !unlocked;
    dl.onclick = () => {
      if (stream || PREFS.fmt === 'mp3') {
        chrome.tabs.create({ url: 'dl.html?k=' + it.kind + '&u=' + encodeURIComponent(it.url) + '&t=' + encodeURIComponent(title)
          + '&f=' + PREFS.fmt + '&l=' + PREFS.lang });
        window.close();
      } else {
        const suffix = idx > 0 ? ' (' + (idx + 1) + ')' : '';
        chrome.downloads.download({ url: it.url, filename: title + suffix + '.' + it.ext, conflictAction: 'uniquify' });
        dl.textContent = 'Lancé ✓';
        dl.disabled = true;
      }
    };
    const cp = document.createElement('button');
    cp.className = 'ghost';
    cp.textContent = 'Copier lien';
    cp.onclick = async () => { await navigator.clipboard.writeText(it.url); cp.textContent = 'Copié ✓'; };
    actions.append(dl, cp);

    div.append(badge, info, actions);
    list.append(div);
  });
}

// Nouvelle version sur GitHub ? (vérifié une fois toutes les 6 h)
async function checkUpdate() {
  const cur = chrome.runtime.getManifest().version;
  let { upd } = await chrome.storage.local.get('upd');
  if (!upd || Date.now() - upd.at > 6 * 3600000) {
    try {
      const r = await fetch(`https://api.github.com/repos/${APP.GITHUB_REPO}/releases/latest`, { credentials: 'omit' });
      const rel = await r.json();
      const asset = (rel.assets || []).find(a => a.name === 'OVYX-extension.zip');
      upd = { at: Date.now(), tag: (rel.tag_name || '').replace(/^v/i, ''), url: asset ? asset.browser_download_url : rel.html_url };
      await chrome.storage.local.set({ upd });
    } catch { return; }
  }
  const v = s => s.split('.').map(n => parseInt(n) || 0);
  const [a, b] = [v(upd.tag || '0'), v(cur)];
  const newer = a[0] - b[0] || (a[1] || 0) - (b[1] || 0) || (a[2] || 0) - (b[2] || 0);
  if (newer > 0) {
    const bar = $('updbar');
    bar.textContent = '⬆ Mettre à jour vers la version ' + upd.tag;
    bar.href = '#';
    bar.classList.remove('hidden');
    bar.onclick = async e => {
      e.preventDefault();
      bar.textContent = '⏳ Mise à jour en cours… (l\'appli OVYX s\'en occupe)';
      // L'appli PC télécharge et remplace les fichiers ; le service en arrière-plan recharge l'extension
      chrome.runtime.sendMessage({ cmd: 'selfUpdate', target: upd.tag, fallback: upd.url });
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      chrome.tabs.update(tab.id, { url: 'ovyx://maj-extension' });
    };
  }
}

async function main() {
  checkUpdate();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await loadPrefs();
  const unlocked = await showLicense();
  await render(tab, unlocked);

  $('openSite').onclick = () => chrome.tabs.create({ url: APP.SITE + '/compte.html' });
  $('account').onclick = e => { e.preventDefault(); chrome.tabs.create({ url: APP.SITE + '/compte.html' }); };
  $('logout').onclick = async e => { e.preventDefault(); await removeKey(); location.reload(); };
  $('activate').onclick = async () => {
    const key = $('keyInput').value;
    if (!key.trim()) return;
    $('keyMsg').textContent = 'Vérification…';
    try {
      const r = await activateKey(key);
      if (r.ok) location.reload();
      else $('keyMsg').textContent = r.mode === 'expired' ? 'Clé reconnue, mais ton accès est terminé.' : (r.error || 'Clé invalide.');
    } catch { $('keyMsg').textContent = 'Impossible de joindre le serveur.'; }
  };
  $('clear').onclick = async () => {
    await chrome.runtime.sendMessage({ cmd: 'clear', tabId: tab.id });
    render(tab, unlocked);
  };
}

main();
