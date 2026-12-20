// Clé d'accès liée au compte Discord créé sur le site.
// L'extension ne lit, ne modifie et ne supprime jamais les cookies des sites.

async function getInstallId() {
  const r = await chrome.storage.local.get('installId');
  if (r.installId) return r.installId;
  const id = crypto.randomUUID();
  await chrome.storage.local.set({ installId: id });
  return id;
}

async function callApi(body) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(APP.API, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, product: 'extension' }), signal: ctrl.signal, credentials: 'omit'
    });
    return await r.json();
  } finally { clearTimeout(t); }
}

// Renvoie { ok, mode: 'nokey'|'trial'|'pro'|'expired', daysLeft, name, error }
async function licenseStatus(force = false) {
  const { lic } = await chrome.storage.local.get('lic');
  if (!lic || !lic.key) return { ok: false, mode: 'nokey' };
  if (!force && lic.result && Date.now() - lic.checkedAt < 6 * 3600000) return lic.result;
  try {
    const r = await callApi({ action: 'check', key: lic.key, install_id: await getInstallId() });
    const result = toResult(r);
    await chrome.storage.local.set({ lic: { key: lic.key, result, checkedAt: Date.now(), lastOk: result.ok ? Date.now() : lic.lastOk } });
    return result;
  } catch {
    // Serveur injoignable : on garde le dernier bon résultat quelques jours
    if (lic.result && lic.result.ok && Date.now() - (lic.lastOk || 0) < APP.OFFLINE_GRACE_DAYS * 86400000) return lic.result;
    return { ok: false, mode: 'expired', error: 'Serveur injoignable' };
  }
}

function toResult(r) {
  if (r.valid) {
    const daysLeft = Math.max(0, Math.ceil((new Date(r.expires_at) - Date.now()) / 86400000));
    return { ok: true, mode: r.plan === 'pro' ? 'pro' : 'trial', daysLeft, name: r.name, expires: r.expires_at, owner: !!r.owner };
  }
  return { ok: false, mode: r.error === 'expired' ? 'expired' : 'nokey', name: r.name, error: r.message || 'Clé invalide' };
}

async function activateKey(key) {
  key = key.trim().toUpperCase();
  const r = await callApi({ action: 'check', key, install_id: await getInstallId() });
  const result = toResult(r);
  if (result.mode !== 'nokey') {
    await chrome.storage.local.set({ lic: { key, result, checkedAt: Date.now(), lastOk: result.ok ? Date.now() : 0 } });
  }
  return result;
}

async function removeKey() {
  await chrome.storage.local.remove('lic');
}
