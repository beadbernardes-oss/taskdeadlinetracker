// Recebe os cancelamentos das lojas integradas por API, enviados pelo script scripts/cancel-sync.mjs,
// e guarda em col_shops, col_orders, col_days e col_sync (Cancelled Order Lens).
// Autenticação: header x-ingest-token (token aleatório com escopo 'col'; só o hash SHA-256 fica no banco).
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

async function sha256(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TS = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const MAX_ROWS = 6000;
const int = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : null; };
const str = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() && v !== 'NULL' ? v.trim().slice(0, max) : null);
const fail = (msg: string, status = 400) => new Response(JSON.stringify({ error: msg }), { status, headers: { 'content-type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });
  const token = req.headers.get('x-ingest-token') || '';
  if (token.length < 32) return new Response('forbidden', { status: 403 });
  const { data: tok } = await sb.from('ingest_tokens').select('user_id, scope').eq('token_hash', await sha256(token)).maybeSingle();
  if (!tok || tok.scope !== 'col') return new Response('forbidden', { status: 403 });
  const uid = tok.user_id;

  const raw = await req.text();
  if (raw.length > 2_000_000) return fail('too large', 413);
  let b: any;
  try { b = JSON.parse(raw); } catch { return fail('bad json'); }
  const rows: unknown[] = Array.isArray(b?.rows) ? b.rows : [];
  if (rows.length > MAX_ROWS) return fail('too many rows', 413);

  // Lojas do recorte: grava com o id da rodada; 'shops_done' apaga as que saíram do recorte
  if (b.op === 'shops') {
    const run = str(b.run, 40); if (!run) return fail('missing run');
    const out = rows.map((r: any) => ({
      user_id: uid, shop_id: int(r[0]), shop_name: str(r[1]), brand_id: int(r[2]) || 0, brand_name: str(r[3]),
      city: str(r[4], 80), status: str(r[5], 20), vendor: str(r[6], 80), vendor_id: int(r[7]), app_id: int(r[8]), app_name: str(r[9], 120), run_id: run,
    })).filter((r) => r.shop_id);
    const { error } = await sb.from('col_shops').upsert(out);
    if (error) return fail(error.message, 500);
    return Response.json({ ok: true, shops: out.length });
  }
  if (b.op === 'shops_done') {
    const run = str(b.run, 40); if (!run) return fail('missing run');
    const { error } = await sb.from('col_shops').delete().eq('user_id', uid).neq('run_id', run);
    if (error) return fail(error.message, 500);
    return Response.json({ ok: true });
  }

  // Pedidos cancelados de um dia: a primeira parte apaga o dia inteiro antes de gravar
  if (b.op === 'orders') {
    if (!DAY.test(b.dt || '')) return fail('bad dt');
    if (b.part === 0) {
      const { error } = await sb.from('col_orders').delete().eq('user_id', uid).eq('dt', b.dt);
      if (error) return fail(error.message, 500);
    }
    const out = rows.map((r: any) => ({
      user_id: uid, order_id: str(r[0], 30), shop_id: int(r[1]), dt: b.dt,
      order_ts: TS.test(r[2] || '') ? r[2] : null, cancel_ts: TS.test(r[3] || '') ? r[3] : null,
      code: int(r[4]), initiator: int(r[5]), paid: r[6] === 1 || r[6] === '1' || r[6] === true,
    })).filter((r) => r.order_id && r.shop_id);
    if (out.length) {
      const { error } = await sb.from('col_orders').upsert(out);
      if (error) return fail(error.message, 500);
    }
    // Última parte do dia: soma os cancelados por loja e categoria em col_days (o painel lê de lá)
    if (b.part === (Number(b.parts) || 1) - 1) {
      const { error } = await sb.rpc('col_refresh_day', { p_uid: uid, p_dt: b.dt });
      if (error) return fail(error.message, 500);
    }
    return Response.json({ ok: true, orders: out.length });
  }

  // Pedidos pagos via API por loja no dia (substitui só essa coluna; os cancelados somados ficam)
  if (b.op === 'days') {
    if (!DAY.test(b.dt || '')) return fail('bad dt');
    const { error: e1 } = await sb.from('col_days').update({ paid_orders: 0 }).eq('user_id', uid).eq('dt', b.dt);
    if (e1) return fail(e1.message, 500);
    const out = rows.map((r: any) => ({ user_id: uid, shop_id: int(r[0]), dt: b.dt, paid_orders: int(r[1]) || 0 })).filter((r) => r.shop_id);
    if (out.length) {
      const { error } = await sb.from('col_days').upsert(out);
      if (error) return fail(error.message, 500);
    }
    return Response.json({ ok: true, days: out.length });
  }

  // Tira os dias que saíram da janela
  if (b.op === 'prune') {
    if (!DAY.test(b.before || '')) return fail('bad before');
    for (const t of ['col_orders', 'col_days']) {
      const { error } = await sb.from(t).delete().eq('user_id', uid).lt('dt', b.before);
      if (error) return fail(error.message, 500);
    }
    return Response.json({ ok: true });
  }

  // Situação da sincronização (dias cobertos etc.), mostrada no painel
  if (b.op === 'meta') {
    const data = b.data && typeof b.data === 'object' && !Array.isArray(b.data) ? b.data : null;
    if (!data || JSON.stringify(data).length > 20_000) return fail('bad meta');
    // Junta com o que já existe: a sincronização diária e a lista de vendors com menu chegam em envios separados
    const { data: old } = await sb.from('col_sync').select('data').eq('user_id', uid).maybeSingle();
    const merged = { ...(old?.data || {}), ...data };
    const { error } = await sb.from('col_sync').upsert({ user_id: uid, data: merged, updated_at: new Date().toISOString() });
    if (error) return fail(error.message, 500);
    return Response.json({ ok: true });
  }

  return fail('unknown op');
});
