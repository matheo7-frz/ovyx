// OVYX — vérification des clés d'accès (extension, appli PC, APK)
import { createClient } from 'npm:@supabase/supabase-js@2';

const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const MAX_DEVICES = 5;
const PAID = ['active', 'on_trial', 'cancelled', 'past_due'];
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, authorization, apikey',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);

  let body: { action?: string; key?: string; install_id?: string; product?: string };
  try { body = await req.json(); } catch { return json({ valid: false, error: 'bad_request' }, 400); }

  const key = String(body.key || '').trim().toUpperCase();
  const installId = String(body.install_id || '').slice(0, 80);
  const product = String(body.product || 'inconnu').slice(0, 20);
  if (!/^OVYX-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(key)) {
    return json({ valid: false, error: 'invalid', message: 'Clé invalide.' });
  }

  const { data: p } = await sb.from('profiles').select('*').eq('access_key', key).maybeSingle();
  if (!p) return json({ valid: false, error: 'invalid', message: 'Clé invalide.' });

  const now = Date.now();
  const paid = p.sub_ends && new Date(p.sub_ends).getTime() > now && PAID.includes(p.sub_status);
  const trial = new Date(p.trial_end).getTime() > now;
  if (!paid && !trial) {
    return json({ valid: false, error: 'expired', name: p.discord_name, message: 'Ton accès est terminé.' });
  }

  // Limite d'appareils actifs sur 30 jours
  if (installId) {
    const since = new Date(now - 30 * 86400000).toISOString();
    const { data: devs } = await sb.from('devices').select('install_id').eq('profile_id', p.id).gte('last_seen', since);
    const known = (devs || []).some(d => d.install_id === installId);
    if (!known && (devs || []).length >= MAX_DEVICES) {
      return json({ valid: false, error: 'devices', name: p.discord_name, message: `Trop d'appareils (${MAX_DEVICES} max). Change ta clé sur le site pour tout remettre à zéro.` });
    }
    await sb.from('devices').upsert({ profile_id: p.id, install_id: installId, product, last_seen: new Date().toISOString() });
  }

  return json({
    valid: true,
    plan: paid ? 'pro' : 'trial',
    expires_at: paid ? p.sub_ends : p.trial_end,
    name: p.discord_name
  });
});
