importScripts('config.js', 'license.js');

// OVYX — fait par math_0235
// Écoute le trafic des onglets et repère les fichiers vidéo / audio / flux HLS.

const MEDIA_EXT = /\.(mp4|webm|mkv|mov|m4v|flv|3gp|mp3|m4a|aac|ogg|oga|opus|wav|flac)$/i;
const SKIP_EXT = /\.(ts|m4s|m4f|m4v_\d+|vtt|webvtt|key|srt)$/i;
const MIN_SIZE = 150 * 1024; // ignore les petits fichiers (pubs, sons d'interface)

const MIME_EXT = {
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/x-matroska': 'mkv', 'video/quicktime': 'mov',
  'video/x-flv': 'flv', 'video/3gpp': '3gp', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/wav': 'wav',
  'audio/x-wav': 'wav', 'audio/flac': 'flac', 'audio/webm': 'webm'
};

const lists = {}; // tabId -> Promise<Array>

function getList(tabId) {
  if (!lists[tabId]) {
    const k = 't' + tabId;
    lists[tabId] = chrome.storage.session.get(k).then(r => r[k] || []);
  }
  return lists[tabId];
}

async function saveList(tabId, list) {
  await chrome.storage.session.set({ ['t' + tabId]: list });
  updateBadge(tabId, list.length);
}

function updateBadge(tabId, n) {
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#ff1e50' }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: n ? String(n) : '' }).catch(() => {});
}

async function clearTab(tabId) {
  lists[tabId] = Promise.resolve([]);
  await chrome.storage.session.remove('t' + tabId);
  updateBadge(tabId, 0);
}

function header(headers, name) {
  const h = (headers || []).find(x => x.name.toLowerCase() === name);
  return h ? h.value : '';
}

// Clé de dédoublonnage : on retire les paramètres de morceaux (range, etc.)
function dedupeKey(url) {
  try {
    const u = new URL(url);
    ['range', 'rn', 'rbuf', 'bytestart', 'byteend', 'start', 'end'].forEach(p => u.searchParams.delete(p));
    return u.href;
  } catch { return url; }
}

async function addItem(tabId, item) {
  const list = await getList(tabId);
  const key = dedupeKey(item.url);
  const old = list.find(i => i.key === key);
  if (old) {
    if (item.size > (old.size || 0)) { old.size = item.size; await saveList(tabId, list); }
    return;
  }
  item.key = key;
  list.unshift(item);
  if (list.length > 100) list.length = 100;
  await saveList(tabId, list);
}

chrome.webRequest.onHeadersReceived.addListener(d => {
  if (d.tabId < 0) return;
  if (d.statusCode && (d.statusCode < 200 || d.statusCode >= 400)) return;
  const url = d.url;
  if (!/^https?:/i.test(url)) return;

  const mime = (header(d.responseHeaders, 'content-type').split(';')[0] || '').trim().toLowerCase();
  let size = parseInt(header(d.responseHeaders, 'content-length'), 10) || 0;
  const cr = header(d.responseHeaders, 'content-range');
  if (cr) { const m = cr.match(/\/(\d+)/); if (m) size = parseInt(m[1], 10); }

  let path = '';
  try { path = new URL(url).pathname; } catch { return; }

  let kind = null;
  if (/mpegurl/i.test(mime) || /\.m3u8$/i.test(path)) kind = 'hls';
  else if (/dash\+xml/i.test(mime) || /\.mpd$/i.test(path)) kind = 'dash';
  else if (SKIP_EXT.test(path) || mime === 'video/mp2t' || /iso\.segment/.test(mime)) return;
  else if (/^(video|audio)\//.test(mime) || MEDIA_EXT.test(path)) kind = 'file';
  if (!kind) return;
  if (kind === 'file' && size && size < MIN_SIZE) return;

  let ext = kind === 'hls' ? 'm3u8' : kind === 'dash' ? 'mpd' : (MIME_EXT[mime] || '');
  if (!ext) { const m = path.match(MEDIA_EXT); ext = m ? m[1].toLowerCase() : 'mp4'; }
  const name = decodeURIComponent(path.split('/').pop() || '') || 'media';

  addItem(d.tabId, { url, kind, mime, size, ext, name, time: Date.now() });
}, { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other', 'object'] }, ['responseHeaders']);

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading' && info.url) clearTab(tabId);
});

chrome.tabs.onRemoved.addListener(tabId => {
  delete lists[tabId];
  chrome.storage.session.remove('t' + tabId);
});

// Mise à jour : on attend que l'appli PC ait remplacé les fichiers, puis on recharge l'extension
async function waitForNewVersion(target, fallback) {
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    await new Promise(r => setTimeout(r, 2000));
    try {
      const m = await (await fetch(chrome.runtime.getURL('manifest.json') + '?t=' + Date.now(), { cache: 'no-store' })).json();
      if (m.version === target) { chrome.runtime.reload(); return; }
    } catch {}
    await chrome.storage.local.get('upd'); // garde le service actif
  }
  // L'extension n'a pas été installée depuis l'appli OVYX : on propose le téléchargement classique
  chrome.tabs.create({ url: fallback });
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.cmd === 'selfUpdate') { waitForNewVersion(msg.target, msg.fallback); return; }
  if (msg.cmd === 'list') { getList(msg.tabId).then(reply); return true; }
  if (msg.cmd === 'clear') { clearTab(msg.tabId).then(() => reply(true)); return true; }
});

// Signal « en ligne » toutes les 15 minutes (pour les compteurs du site), seulement avec une clé
chrome.alarms.create('ovyx-ping', { periodInMinutes: 15, delayInMinutes: 1 });
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'ovyx-ping') licenseStatus(true).catch(() => {}); });
