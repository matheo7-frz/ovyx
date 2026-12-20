// Page de téléchargement : prend la meilleure qualité tout de suite,
// télécharge l'image et le son, puis les assemble en un seul fichier.
const $ = id => document.getElementById(id);
const P = new URLSearchParams(location.search);
const SRC = P.get('u'), KIND = P.get('k') || 'hls', TITLE = P.get('t') || 'video';
const FMT = P.get('f') === 'mp3' ? 'mp3' : 'mp4', LANG = P.get('l') || 'fr';
let ctrl = null, options = [];

$('title').textContent = TITLE;
document.title = 'Téléchargement · ' + TITLE;

function setStatus(txt, cls = '') { const s = $('status'); s.textContent = txt; s.className = cls; }
function mb(b) { return (b / 1048576).toFixed(1) + ' Mo'; }

function progress(frac, bytes, t0) {
  const p = Math.min(100, frac * 100);
  $('fill').style.width = p + '%';
  $('pct').textContent = p.toFixed(0) + ' %';
  if (bytes !== undefined) {
    $('mb').textContent = mb(bytes);
    const s = (Date.now() - t0) / 1000;
    if (s > 1) $('speed').textContent = mb(bytes / s) + '/s';
  }
}

async function start(opt) {
  ctrl = new AbortController();
  const signal = ctrl.signal;
  $('again').classList.add('hidden');
  $('cancel').classList.remove('hidden');
  $('quality').textContent = FMT === 'mp3' ? '🎵 Musique MP3' : opt.label;
  try {
    setStatus('Préparation…');
    if (FMT === 'mp3') return await startMp3(opt, signal);
    const vt = await Grab.resolveTrack(opt.video);
    const at = opt.audio ? await Grab.resolveTrack(opt.audio) : null;
    const totalParts = vt.segs.length + (vt.init ? 1 : 0) + (at ? at.segs.length + (at.init ? 1 : 0) : 0);
    let doneV = 0, doneA = 0, bytesV = 0, bytesA = 0;
    const t0 = Date.now();
    const upd = () => progress((doneV + doneA) / totalParts * 0.95, bytesV + bytesA, t0);

    setStatus(vt.live ? 'Direct : enregistrement de ce qui est disponible…' : 'Téléchargement de la vidéo et du son…');
    const [video, audio] = await Promise.all([
      Grab.downloadTrack(vt, (d, t, b) => { doneV = d; bytesV = b; upd(); }, signal),
      at ? Grab.downloadTrack(at, (d, t, b) => { doneA = d; bytesA = b; upd(); }, signal) : null
    ]);

    let out;
    setStatus('Assemblage de la vidéo et du son en un seul fichier…');
    try {
      out = await Grab.mux(video, vt.ext, audio, at && at.ext);
    } catch (e) {
      Grab.resetFfmpeg();
      // Vidéo trop grosse pour l'assemblage dans le navigateur
      save(new Blob([video]), TITLE + '.' + vt.ext);
      if (audio) save(new Blob([audio]), TITLE + ' (son).' + at.ext);
      progress(1);
      setStatus("Vidéo trop lourde pour l'assembler dans le navigateur : l'image et le son ont été enregistrés à part. L'appli PC assemble tout, quelle que soit la taille.", 'error');
      return done();
    }
    const blob = new Blob([out.data], { type: out.ext === 'mp4' ? 'video/mp4' : 'video/x-matroska' });
    save(blob, TITLE + (opt.height ? ' [' + opt.height + 'p]' : '') + '.' + out.ext);
    progress(1);
    setStatus('Terminé ✓ ' + mb(blob.size) + ' · ' + out.ext.toUpperCase() + ' avec le son', 'ok');
  } catch (e) {
    if (e.name === 'AbortError') setStatus('Téléchargement annulé.', 'error');
    else setStatus(e instanceof Grab.DrmError ? e.message : 'Erreur : ' + e.message, 'error');
  }
  done();
}

// Musique : on prend seulement le son (plus rapide), puis conversion en MP3
async function startMp3(opt, signal) {
  const track = await Grab.resolveTrack(opt.audio || opt.video);
  const total = track.segs.length + (track.init ? 1 : 0);
  const t0 = Date.now();
  setStatus('Téléchargement du son…');
  const data = await Grab.downloadTrack(track, (d, t, b) => progress(d / total * 0.85, b, t0), signal);
  setStatus('Conversion en MP3…');
  try {
    const mp3 = await Grab.toMp3(data, track.ext);
    save(new Blob([mp3], { type: 'audio/mpeg' }), TITLE + '.mp3');
    progress(1);
    setStatus('Terminé ✓ ' + mb(mp3.length) + ' · MP3', 'ok');
  } catch {
    Grab.resetFfmpeg();
    save(new Blob([data]), TITLE + ' (son).' + track.ext);
    setStatus('Conversion en MP3 impossible (fichier trop lourd) : le son a été enregistré dans son format d\'origine.', 'error');
  }
  done();
}

function done() {
  $('cancel').classList.add('hidden');
  $('again').classList.remove('hidden');
}

function save(blob, filename) {
  const url = URL.createObjectURL(blob);
  chrome.downloads.download({ url, filename: filename.replace(/[\\/:*?"<>|]/g, ''), conflictAction: 'uniquify' }, id => {
    const off = d => {
      if (d.id === id && d.state && d.state.current !== 'in_progress') {
        URL.revokeObjectURL(url);
        chrome.downloads.onChanged.removeListener(off);
      }
    };
    chrome.downloads.onChanged.addListener(off);
  });
}

$('cancel').onclick = () => ctrl && ctrl.abort();
$('again').onclick = () => start(options[$('qsel').value || 0]);
$('qsel').onchange = () => { if (ctrl) ctrl.abort(); setTimeout(() => start(options[$('qsel').value]), 50); };

(async () => {
  const lic = await licenseStatus();
  if (!lic.ok) {
    setStatus("Ton accès n'est pas actif. Ouvre l'extension pour entrer ta clé.", 'error');
    $('cancel').classList.add('hidden');
    return;
  }
  try {
    options = await Grab.analyze(SRC, KIND, LANG);
    if (!options.length) throw new Error('Aucune qualité trouvée.');
    if (options.length > 1 && FMT === 'mp4') {
      const sel = $('qsel');
      options.forEach((o, i) => sel.add(new Option(o.label, i)));
      sel.classList.remove('hidden');
    }
    start(options[0]); // meilleure qualité direct
  } catch (e) {
    setStatus(e instanceof Grab.DrmError ? e.message : 'Erreur : ' + e.message, 'error');
    done();
  }
})();
