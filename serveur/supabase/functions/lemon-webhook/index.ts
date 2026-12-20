// OVYX — reçoit les paiements de Lemon Squeezy et met à jour les abonnements
import { createClient } from 'npm:@supabase/supabase-js@2';

const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const SECRET = Deno.env.get('LEMON_WEBHOOK_SECRET') || '';

async function hmac(raw: string) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

Deno.serve(async req => {
  if (req.method !== 'POST') return new Response('method', { status: 405 });
  const raw = await req.text();
  const sig = req.headers.get('X-Signature') || '';
  if (!SECRET || !same(await hmac(raw), sig)) return new Response('signature', { status: 401 });

  const ev = JSON.parse(raw);
  const name: string = ev.meta?.event_name || '';
  if (!name.startsWith('subscription_')) return new Response('ignoré');

  const a = ev.data?.attributes || {};
  const userId: string | undefined = ev.meta?.custom_data?.user_id;
  const subId = String(ev.data?.id || '');

  const update = {
    sub_status: a.status,
    sub_plan: a.variant_name || a.product_name || null,
    sub_ends: a.ends_at || a.renews_at || null,
    ls_subscription_id: subId,
    ls_customer_id: a.customer_id ? String(a.customer_id) : null
  };

  const q = userId
    ? sb.from('profiles').update(update).eq('id', userId)
    : sb.from('profiles').update(update).eq('ls_subscription_id', subId);
  const { error } = await q;
  if (error) return new Response(error.message, { status: 500 });
  return new Response('ok');
});
