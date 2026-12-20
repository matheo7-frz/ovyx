// OVYX — vérification des clés d'accès (site, extension, appli PC, APK)
// + un seul essai gratuit par appareil et par réseau internet.
import { createClient } from 'npm:@supabase/supabase-js@2';

const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const MAX_DEVICES = 5;
const PAID = ['active', 'on_trial', 'cancelled', 'past_due', 'lifetime'];
// L'IP compte seulement là où c'est une connexion de maison (pas la 4G/5G du téléphone)
const IP_PRODUCTS = ['site', 'extension', 'pc'];
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, authorization, apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

let salt: string | null = null;
async function hash(v: string) {
  if (!salt) {
    const { data } = await sb.from('server_config').select('value').eq('name', 'hash_salt').single();
    salt = data?.value || 'ovyx';
  }
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + '|' + v));
  return Array.from(new Uint8Array(d)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function clientIp(req: Request) {
  const xf = req.headers.get('x-forwarded-for');
  return (req.headers.get('cf-connecting-ip') || (xf ? xf.split(',')[0] : '') || '').trim();
}

// Renvoie true si cet appareil ou ce réseau a déjà servi à un essai d'un AUTRE compte, plus ancien
async function trialAlreadyUsed(p: any, marks: { kind: string; hash: string }[]) {
  if (!marks.length) return false;
  const since = new Date(Date.now() - 365 * 86400000).toISOString();
  for (const m of marks) {
    const { data } = await sb.from('trial_marks')
      .select('profile_id, profiles!inner(created_at)')
      .eq('kind', m.kind).eq('hash', m.hash).neq('profile_id', p.id).gte('first_seen', since);
    if ((data || []).some((r: any) => new Date(r.profiles.created_at) < new Date(p.created_at))) return true;
  }
  await sb.from('trial_marks').upsert(marks.map(m => ({ ...m, profile_id: p.id })), { ignoreDuplicates: true });
  return false;
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);

  let body: { key?: string; install_id?: string; device_id?: string; product?: string };
  try { body = await req.json(); } catch { return json({ valid: false, error: 'bad_request' }, 400); }

  const key = String(body.key || '').trim().toUpperCase();
  const installId = String(body.install_id || '').slice(0, 80);
  const deviceId = String(body.device_id || '').slice(0, 128);
  const product = String(body.product || 'inconnu').slice(0, 20);
  if (!/^OVYX-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(key)) {
    return json({ valid: false, error: 'invalid', message: 'Clé invalide.' });
  }

  const { data: p } = await sb.from('profiles').select('*').eq('access_key', key).maybeSingle();
  if (!p) return json({ valid: false, error: 'invalid', message: 'Clé invalide.' });

  const now = Date.now();
  const paid = p.sub_ends && new Date(p.sub_ends).getTime() > now && PAID.includes(p.sub_status);
  let trial = new Date(p.trial_end).getTime() > now;

  // Pendant l'essai gratuit : on vérifie que l'appareil / la maison n'a pas déjà eu son mois gratuit
  if (!paid && trial) {
    const marks: { kind: string; hash: string }[] = [];
    if (deviceId) marks.push({ kind: 'device', hash: await hash('dev:' + deviceId) });
    else if (installId) marks.push({ kind: 'device', hash: await hash('ins:' + installId) });
    const ip = clientIp(req);
    if (ip && IP_PRODUCTS.includes(product)) marks.push({ kind: 'ip', hash: await hash('ip:' + ip) });
    if (await trialAlreadyUsed(p, marks)) {
      await sb.from('profiles').update({ trial_end: new Date().toISOString() }).eq('id', p.id);
      return json({
        valid: false, error: 'expired', reason: 'trial_used', name: p.discord_name,
        message: "Le mois gratuit a déjà été utilisé sur cet appareil ou cette connexion. Abonne-toi pour continuer."
      });
    }
  }

  if (!paid && !trial) {
    return json({ valid: false, error: 'expired', name: p.discord_name, message: 'Ton accès est terminé.' });
  }

  // Limite d'appareils actifs sur 30 jours (le site ne compte pas comme un appareil)
  if (installId && product !== 'site') {
    const since = new Date(now - 30 * 86400000).toISOString();
    const { data: devs } = await sb.from('devices').select('install_id').eq('profile_id', p.id).gte('last_seen', since);
    const known = (devs || []).some(d => d.install_id === installId);
    if (!known && (devs || []).length >= MAX_DEVICES) {
      return json({ valid: false, error: 'devices', name: p.discord_name, message: `Trop d'appareils (${MAX_DEVICES} max). Change ta clé sur le site pour tout remettre à zéro.` });
    }
    await sb.from('devices').upsert({ profile_id: p.id, install_id: installId, product, last_seen: new Date().toISOString() });
  }

  // Nettoyage RGPD de temps en temps
  if (Math.random() < 0.01) await sb.rpc('purge_old_marks');

  return json({
    valid: true,
    plan: paid ? 'pro' : 'trial',
    expires_at: paid ? p.sub_ends : p.trial_end,
    name: p.discord_name,
    owner: p.sub_status === 'lifetime'
  });
});
