// Cancelled Order Lens: cancelamentos das lojas integradas por API (order_receiving_method = tag_api_order,
// status Cooperating ou Paused). Os dados vêm do Hive pelo script scripts/cancel-sync.mjs e ficam nas tabelas
// col_* do Supabase (só a dona lê). O código do site é público: aqui só há rótulos, nenhum número.
import { html, useState, useEffect, useRef, useMemo } from './lib.js';
import { U } from './store.js';
import { sb, db } from './cloud.js';
import { Icon } from './ui.js';

// ---------- Categorias (a mesma regra da função col_stores no banco) ----------
// Cada pedido cai em uma só, nesta ordem: nunca pago → timeout da API → cancelado pela loja → outro motivo
const TIMEOUT_CODES = [5042, 5046];
const catOf = (o) => (!o.paid ? 'nopay' : TIMEOUT_CODES.includes(Number(o.code)) ? 'timeout' : Number(o.initiator) === 2 ? 'merchant' : 'other');
const CATS = [
  { value: 'all', label: 'All' },
  { value: 'timeout', label: 'Timeout API' },
  { value: 'merchant', label: 'Merchant' },
  { value: 'nopay', label: 'No payment' },
  { value: 'other', label: 'Other' },
];
const CAT_LABEL = { timeout: 'Timeout API', merchant: 'Merchant', nopay: 'No payment', other: 'Other' };
const BY = { 1: 'Customer', 2: 'Merchant', 3: 'Customer service', 4: 'System' };

// Motivo do cancelamento por cancel_code (tradução dos rótulos do dicionário de motivos do Keeta)
const REASON = {
  5041: 'Not paid in time', 504501: 'Payment failed', 504502: 'Customer cancelled the payment', 5045: 'Payment failed or cancelled by the customer',
  5030: 'Payment blocked by risk control', 5010: 'Customer cancelled the order', 5011: 'Customer asked for a refund',
  5042: 'Not accepted before timeout', 5046: 'No heartbeat from the integration: store auto-paused, open orders cancelled',
  5020: 'Courier cancelled several times', 5043: 'No courier accepted', 5044: 'Courier reported the store as closed', 5051: 'Wrong store address',
  5052: 'Customer did not pick up', 5053: 'Wrong delivery address', 5054: 'Customer refused the order', 5055: 'Courier had a problem on the way',
  5056: 'Courier had a problem on the way', 5057: 'Returned for force majeure', 5062: 'Order not completed for too long',
  1001: 'Change of plans', 1002: 'Ordered the wrong items', 1003: 'Wrong address or phone', 1004: 'Forgot to use a coupon', 1005: 'Forgot to add a note',
  1006: 'Store asked me to cancel', 1007: 'Other reason', 2001: 'Change of plans', 2002: 'Ordered the wrong items', 2003: 'Chose the wrong store',
  2004: 'Chose pickup by mistake', 2005: 'Forgot to use a coupon', 2006: 'Forgot to add a note', 2007: 'Store asked me to cancel', 2008: 'Other reason',
  500000: 'Other reason', 500001: 'Items unavailable', 500002: 'Temporarily closed', 500003: 'Short-staffed', 500004: 'Wrong item',
  500005: 'No courier available', 500006: 'Outside delivery area', 500007: 'No courier available', 500008: 'Agreed with the customer',
  500009: 'Price or menu set up wrong', 500010: 'Missing or wrong items', 500011: 'Internal problems at the store', 500012: 'Suspected fraud or prank',
  500013: 'Cancelled because of the customer', 500014: 'Could not reach the customer', 500015: 'Promotion error', 500016: 'Ordered outside opening hours',
  500017: 'No courier available', 500018: 'Delivery address in a risky area',
  501000: 'Other reason', 501001: 'No courier accepted', 501002: 'Wrong address or phone', 501003: 'Change of plans', 501004: 'Ordered by mistake',
  501005: 'Store was closed', 501006: 'Store out of stock', 501007: 'Delivery too slow', 501008: 'Courier said they could not deliver',
  501009: 'Packaging damaged or spilled', 501010: 'Items missing', 501011: 'Wrong items delivered', 501012: 'Foreign object in the food',
  501013: 'Felt sick after eating', 501014: 'Food spoiled or not fresh', 501015: 'Expired product', 501016: 'Bad taste', 501017: 'Order not received',
  501018: 'Items did not match the order', 501019: 'Received the wrong order', 501020: 'Chose pickup by mistake', 501021: 'Could not find the store',
  501022: 'Order completed but not picked up', 501023: 'Other reason', 501024: 'Fewer items than ordered', 501025: 'Wrong temperature',
  505001: 'Store slow to prepare', 505002: 'Store sent the wrong item', 505003: 'Food quality problem', 505004: 'Item missing', 505005: 'Packaging problem',
  505007: 'Store attitude', 505011: 'Other store problem', 505012: 'Courier could not continue', 505016: 'Food spilled or damaged',
  505017: 'Not delivered to the address', 505018: 'Courier attitude', 505019: 'Other courier problem', 505020: 'No courier accepted',
  505021: 'Map or navigation problem', 505022: 'System failure', 505026: 'Responsibility unclear: platform covered it', 505027: 'Other platform problem',
  506001: 'Store not open', 506002: 'Items out of stock', 506003: 'Account unavailable', 506004: 'Payment failed', 506005: 'Other reason',
  5050101: 'Store not open', 5050102: 'Food lost or taken', 5050103: 'Order notes not followed', 5050104: 'Food did not match the description',
  5050105: 'Taste below expectations', 5050106: 'Sold out', 5050107: 'Food taken by someone else', 5050108: 'Store had no record of the order',
  5050109: 'Sold out', 5050110: 'Store marked ready too early', 5050111: 'Bad taste', 5050112: 'Cutlery missing', 5050113: 'Food did not match the description',
  5050114: 'Store asked customer service to cancel', 5050201: 'Courier delivery too late', 5050202: 'Delivery error (address, item or cutlery)',
  5050203: 'Customer did not receive the order', 5050204: 'Food taken by someone else', 5050205: 'Food ready but courier slow to pick up',
  5050206: 'Order too large or heavy', 5050207: 'Courier marked delivered too early', 5050208: 'Courier marked delivered too early',
  5050209: 'Traffic accident', 5050210: 'Food arrived cold', 5050211: 'Delivered without notice', 5050212: 'Marked delivered too early',
  5050213: 'Courier damaged the food', 5050214: 'Courier had no change (cash order)', 5050401: 'Customer change of plans',
  5050402: 'Duplicate or wrong order', 5050403: 'Coupon problem', 5050404: 'Customer refused the order', 5050405: 'Could not reach the customer',
  5050406: 'Customer address problem', 5050407: 'Other customer problem', 5050408: 'Customer did not pick up', 5050409: 'Could not find the store',
  5050410: 'Could not reach the customer (cash order)', 5050411: 'Customer refused to pay (cash order)', 5050412: 'Customer did not have enough cash',
};
const reasonOf = (o) => REASON[o.code] || (o.code ? `Cancel code ${o.code}` : 'No cancel code');

// ---------- Formatos ----------
const nf = new Intl.NumberFormat('en-US');
const n0 = (v) => nf.format(Math.round(v || 0));
const pct = (a, b) => (b ? (a / b) * 100 : null);
const p1 = (v) => (v == null ? '–' : `${v < 10 && v > 0 ? v.toFixed(1) : Math.round(v)}%`);
const p2 = (v) => (v == null ? '–' : `${v.toFixed(v < 1 ? 2 : 1)}%`);
const isoAdd = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const yesterday = () => isoAdd(new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date()), -1);
const dayLabel = (iso, year = true) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const rangeLabel = (r) => (!r.from ? 'Select dates' : r.from === r.to ? dayLabel(r.from) : `${dayLabel(r.from, r.from.slice(0, 4) !== r.to.slice(0, 4))} – ${dayLabel(r.to)}`);
const daysIn = (r) => Math.round((new Date(`${r.to}T12:00Z`) - new Date(`${r.from}T12:00Z`)) / 864e5) + 1;
const hhmm = (ts) => (ts ? ts.slice(11, 16) : '–');
const minsBetween = (a, b) => (a && b ? Math.round((new Date(b.replace(' ', 'T')) - new Date(a.replace(' ', 'T'))) / 60000) : null);
const ago = (iso) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

// Linhas da função col_stores: [loja, nome, marca, nome da marca, cidade, status, vendor, pagos, cancelados, timeout, loja, sem pagamento, outros, id do app, nome do app]
const toStore = (a) => ({
  id: a[0], name: a[1] || `Store ${a[0]}`, brandId: a[2] || 0, brand: a[3] || '', city: a[4] || '', status: a[5] || '', vendor: a[6] || 'Unknown',
  paid: a[7] || 0, all: a[8] || 0, timeout: a[9] || 0, merchant: a[10] || 0, nopay: a[11] || 0, other: a[12] || 0,
  appId: a[13] || null, appName: a[14] || '',
});
const toVendor = (a) => ({ vendor: a[0], shops: a[1] || 0, paid: a[2] || 0, timeout: a[3] || 0, timeoutShops: a[4] || 0, paidCancel: a[5] || 0 });

// Problemas de configuração viram instruções em vez de erro técnico
const setupMsg = (e) => {
  const m = `${e?.code || ''} ${e?.message || e || ''}`;
  if (/42P01|PGRST20[25]|col_stores|col_sync|does not exist|schema cache/i.test(m)) return 'setup';
  return m.trim() || 'Something went wrong';
};

// ---------- Seletor de período (atalhos + calendário) ----------
function DateRange({ value, onChange, min, max }) {
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState(null); // primeiro clique do intervalo
  const [month, setMonth] = useState((value.to || max).slice(0, 7));
  const [right, setRight] = useState(false); // abre para a esquerda quando não cabe à direita
  const ref = useRef(null);
  const btn = useRef(null);
  // Fecha e devolve o foco ao botão, para quem usa teclado continuar de onde estava
  const close = (refocus = true) => { setOpen(false); if (refocus) btn.current?.focus(); };
  useEffect(() => {
    if (!open) return undefined;
    // Ao abrir, o foco entra no seletor (no atalho marcado ou no primeiro)
    (ref.current?.querySelector('.col-dr-presets button.on') || ref.current?.querySelector('.col-dr-presets button'))?.focus();
    const off = (e) => { if (ref.current && !ref.current.contains(e.target)) close(false); };
    const esc = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('pointerdown', off); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', off); document.removeEventListener('keydown', esc); };
  }, [open]);
  const toggle = () => {
    setPick(null); setMonth((value.to || max).slice(0, 7));
    const r = ref.current?.getBoundingClientRect();
    setRight(!!r && r.left + 440 > window.innerWidth - 12);
    setOpen(!open);
  };
  const preset = (n) => { onChange({ from: isoAdd(max, -(n - 1)) < min ? min : isoAdd(max, -(n - 1)), to: max }); close(); };
  const presets = [{ n: 1, label: 'Last day' }, { n: 7, label: 'Last 7 days' }, { n: 14, label: 'Last 14 days' }, { n: 30, label: 'Last 30 days' }];
  const first = new Date(`${month}-01T12:00:00Z`);
  const lead = first.getUTCDay();
  const len = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const cells = [...Array(lead).fill(null), ...Array.from({ length: len }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  const shift = (k) => { const d = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + k, 1)); setMonth(d.toISOString().slice(0, 7)); };
  const lo = pick || value.from; const hi = pick ? null : value.to;
  const click = (d) => {
    if (!pick) { setPick(d); return; }
    const [a, b] = d < pick ? [d, pick] : [pick, d];
    onChange({ from: a, to: b }); setPick(null); close();
  };
  return html`<div class="col-dr" ref=${ref}>
    <button type="button" ref=${btn} class="col-input col-dr-btn" aria-haspopup="dialog" aria-expanded=${open} onClick=${toggle}>
      <${Icon} n="calendar" s=${15} /><span>${rangeLabel(value)}</span>${value.from && html`<em>${daysIn(value)}d</em>`}
    </button>
    ${open && html`<div class=${`col-dr-pop ${right ? 'to-left' : ''}`} role="dialog" aria-label="Choose the date range">
      <div class="col-dr-presets">
        ${presets.map((p) => html`<button type="button" class=${value.to === max && daysIn(value) === p.n ? 'on' : ''} onClick=${() => preset(p.n)}>${p.label}</button>`)}
        <p class="col-dr-note">Data runs through ${dayLabel(max)}. Hive is one day behind.</p>
      </div>
      <div class="col-dr-cal">
        <div class="col-dr-head">
          <button type="button" class="btn btn-icon btn-xs" aria-label="Previous month" disabled=${`${month}-01` <= min} onClick=${() => shift(-1)}><${Icon} n="left" s=${15} /></button>
          <b>${first.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</b>
          <button type="button" class="btn btn-icon btn-xs" aria-label="Next month" disabled=${isoAdd(`${month}-01`, 31).slice(0, 7) > max.slice(0, 7)} onClick=${() => shift(1)}><${Icon} n="right" s=${15} /></button>
        </div>
        <div class="col-dr-grid" role="grid">
          ${['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((w) => html`<span class="col-dr-wd" aria-hidden="true">${w}</span>`)}
          ${cells.map((d) => (!d ? html`<span />` : html`<button type="button"
            class=${`col-dr-day ${d === lo || d === hi ? 'edge' : ''} ${lo && hi && d > lo && d < hi ? 'in' : ''}`}
            disabled=${d < min || d > max} aria-pressed=${d === lo || d === hi} aria-label=${dayLabel(d)} onClick=${() => click(d)}>${Number(d.slice(8))}</button>`))}
        </div>
        <p class="col-dr-hint">${pick ? `From ${dayLabel(pick)}: now pick the last day.` : 'Pick the first day, then the last.'}</p>
      </div>
    </div>`}
  </div>`;
}

// ---------- Pedidos de uma loja (linha aberta) ----------
const MAX_ORDERS = 1000; // o Supabase devolve no máximo 1.000 linhas por consulta
function Orders({ store, range, cat }) {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    let live = true;
    setRows(null); setErr(null);
    db(() => sb.from('col_orders').select('order_id, dt, order_ts, cancel_ts, code, initiator, paid')
      .eq('shop_id', store.id).gte('dt', range.from).lte('dt', range.to).order('cancel_ts', { ascending: false }).limit(MAX_ORDERS))
      .then(({ data, error }) => { if (!live) return; if (error) setErr(error.message); else setRows(data || []); });
    return () => { live = false; };
  }, [store.id, range.from, range.to]);
  if (err) return html`<div class="col-orders"><p class="col-note bad">Could not load the orders: ${err}</p></div>`;
  if (!rows) return html`<div class="col-orders" aria-busy="true">${[0, 1, 2].map(() => html`<div class="col-skel" />`)}</div>`;
  // Mais recentes primeiro, pela hora do pedido (a coluna que aparece)
  const list = rows.map((o) => ({ ...o, cat: catOf(o) })).filter((o) => cat === 'all' || o.cat === cat)
    .sort((x, y) => (y.order_ts || '').localeCompare(x.order_ts || ''));
  const multiDay = range.from !== range.to;
  if (!list.length) return html`<div class="col-orders"><p class="col-note">No ${cat === 'all' ? '' : `${CAT_LABEL[cat]} `}cancellations for this store in the period.</p></div>`;
  return html`<div class="col-orders">
    <table class="col-otable">
      <thead><tr><th>Order ID</th><th>${multiDay ? 'Ordered' : 'Ordered at'}</th><th class="num">Cancelled after</th><th>Reason</th><th>Cancelled by</th></tr></thead>
      <tbody>${list.map((o) => { const m = minsBetween(o.order_ts, o.cancel_ts); return html`<tr>
        <td class="mono">${o.order_id}</td>
        <td class="mono">${multiDay && html`<span class="muted">${dayLabel(o.dt, false)} · </span>`}${hhmm(o.order_ts)}</td>
        <td class="num mono" title=${o.cancel_ts ? `Cancelled at ${hhmm(o.cancel_ts)}` : ''}>${m == null ? '–' : `${m} min`}</td>
        <td>${cat === 'all' && html`<span class="col-tag" data-c=${o.cat}>${CAT_LABEL[o.cat]}</span> `}${reasonOf(o)}</td>
        <td class="muted">${BY[o.initiator] || '–'}</td>
      </tr>`; })}</tbody>
    </table>
    ${rows.length >= MAX_ORDERS && html`<p class="col-note">Showing the latest ${n0(MAX_ORDERS)} orders. Narrow the date range to see the rest.</p>`}
  </div>`;
}

// ---------- Painel ----------
const COLS = [
  { key: 'paid', label: 'Paid orders', tip: 'Orders paid through the API in the period' },
  { key: 'cnt', label: 'Cancelled', tip: 'Cancelled orders in the selected category' },
  { key: 'timeout', label: 'Timeout API', tip: 'Not accepted before timeout, or no heartbeat from the integration' },
  { key: 'merchant', label: 'Merchant', tip: 'Cancelled by the store' },
  { key: 'nopay', label: 'No payment', tip: 'Order was never paid' },
  { key: 'rate', label: 'Cancel rate', tip: 'Paid orders cancelled ÷ paid orders' },
];
const PAGE = 100;
const BY_LABEL = { merchant: 'Merchant ID or name', brand: 'Brand ID or name', vendor: 'POS vendor app ID or name' };
const BY_HINT = { merchant: 'Store ID or part of the name', brand: 'Brand ID or part of the name', vendor: 'Integration app ID or vendor name' };
const BY_NOUN = { merchant: 'merchant', brand: 'brand', vendor: 'POS vendor app' };

export function Col() {
  const u = U();
  const [meta, setMeta] = useState(undefined); // undefined = carregando; null = sem sincronização
  const [by, setBy] = useState('merchant');
  const [q, setQ] = useState('');
  const [range, setRange] = useState({ from: null, to: null });
  const [cat, setCat] = useState('all');
  const [applied, setApplied] = useState(null);
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [sort, setSort] = useState({ key: 'cnt', dir: -1 });
  const [openId, setOpenId] = useState(null);
  const [vendor, setVendor] = useState(null);
  const [allVendors, setAllVendors] = useState(false);
  const [shown, setShown] = useState(PAGE);

  const max = meta?.to || yesterday();
  const min = meta?.from || isoAdd(max, -30);

  const run = async (p) => {
    setBusy(true); setErr(null); setOpenId(null); setShown(PAGE); setVendor(null);
    const call = () => db(() => sb.rpc('col_stores', { p_from: p.from, p_to: p.to, p_by: p.by, p_q: p.q || null }));
    let { data, error } = await call();
    // Banco "frio" (primeira consulta depois de um tempo parado) pode passar do limite de tempo: tenta mais uma vez
    if (error && /statement timeout/i.test(error.message || '')) ({ data, error } = await call());
    setBusy(false);
    if (error) { setErr(setupMsg(error)); return; }
    setApplied(p);
    setRes({ shops: data?.shops || 0, paid: data?.paid || 0, stores: (data?.stores || []).map(toStore), vendors: (data?.vendors || []).map(toVendor) });
  };

  // Primeira carga: situação da sincronização e os últimos 7 dias
  useEffect(() => {
    if (u.cloud !== 'in' && u.cloud !== 'syncing') return;
    if (meta !== undefined) return;
    (async () => {
      const { data, error } = await db(() => sb.from('col_sync').select('data, updated_at').maybeSingle());
      if (error) { setMeta(null); setErr(setupMsg(error)); return; }
      const m = data ? { ...data.data, syncedAt: data.updated_at } : null;
      setMeta(m);
      if (!m) return;
      const r = { from: isoAdd(m.to, -6) < m.from ? m.from : isoAdd(m.to, -6), to: m.to };
      setRange(r);
      run({ by: 'merchant', q: '', ...r });
    })();
  }, [u.cloud]);

  const search = (e) => { e && e.preventDefault(); if (range.from) run({ by, q: q.trim(), ...range }); };

  const rows = useMemo(() => {
    if (!res) return [];
    const val = (s) => (cat === 'all' ? s.all : s[cat]);
    const list = res.stores
      .filter((s) => val(s) > 0 && (!vendor || s.vendor === vendor))
      .map((s) => ({ ...s, cnt: val(s), rate: pct(s.all - s.nopay, s.paid) }));
    const k = sort.key;
    return list.sort((a, b) => ((a[k] ?? -1) - (b[k] ?? -1)) * sort.dir || b.cnt - a.cnt || a.id - b.id);
  }, [res, cat, sort, vendor]);

  const kpi = useMemo(() => {
    if (!res) return null;
    const pool = res.stores.filter((s) => !vendor || s.vendor === vendor);
    const sum = (k) => pool.reduce((a, s) => a + s[k], 0);
    const all = sum('all'); const timeout = sum('timeout');
    const paid = vendor ? (res.vendors.find((v) => v.vendor === vendor)?.paid || 0) : res.paid;
    return { all, timeout, merchant: sum('merchant'), nopay: sum('nopay'), other: sum('other'), paid,
      shops: vendor ? (res.vendors.find((v) => v.vendor === vendor)?.shops || 0) : res.shops,
      timeoutStores: pool.filter((s) => s.timeout > 0).length, merchantStores: pool.filter((s) => s.merchant > 0).length,
      shown: cat === 'all' ? all : sum(cat) };
  }, [res, rows, vendor, cat]);

  const vendors = useMemo(() => (res ? res.vendors.filter((v) => v.timeout > 0).sort((a, b) => b.timeout - a.timeout || b.paid - a.paid) : []), [res]);

  const emptyMsg = () => {
    // A busca não achou nenhuma loja: dizer isso, e não "sem cancelamentos"
    if (applied.q && !res.shops) return `No ${BY_NOUN[applied.by] || 'merchant'} matches “${applied.q}”. Check the ID or name.`;
    const what = `No ${cat === 'all' ? '' : `${CAT_LABEL[cat]} `}cancellations`;
    const where = [vendor && `at ${vendor} stores`, applied.q && `for “${applied.q}”`].filter(Boolean).join(' ');
    const tip = applied.q ? ` Check the ${BY_NOUN[applied.by] || 'merchant'} ID or name, or widen the dates.` : ' Try a wider date range.';
    return `${what}${where ? ` ${where}` : ''} in this period.${tip}`;
  };
  // Com uma categoria escolhida, a coluna dela repetiria a de cancelados: some
  const cols = COLS.filter((c) => c.key !== cat);
  const cell = (s, k) => {
    if (k === 'rate') return p1(s.rate);
    if (k === 'paid' || k === 'cnt') return n0(s[k]);
    if (!s[k]) return html`<span class="col-zero">0</span>`;
    return k === 'timeout' ? html`<span class="col-pill">${n0(s[k])}</span>` : n0(s[k]);
  };
  const setSortKey = (key) => setSort((s) => (s.key === key ? { key, dir: -s.dir } : { key, dir: -1 }));

  // ----- estados de tela -----
  if (u.cloud === 'out') return html`<div class="col"><div class="col-empty"><${Icon} n="user" s=${20} /><div><b>Sign in to see the Cancelled Order Lens</b><p>The data is private to your account.</p></div></div></div>`;
  if (err === 'setup' || (meta === null && !err)) {
    return html`<div class="col"><div class="col-empty"><${Icon} n="alert" s=${20} /><div>
      <b>${err === 'setup' ? 'The Cancelled Order Lens is not set up in Supabase yet' : 'No data synced yet'}</b>
      <p>${err === 'setup'
        ? html`Run <code>supabase/schema-7-cancelamentos.sql</code> and the token block in <code>.secrets/col.txt</code> in the Supabase SQL Editor, then run <code>node scripts/cancel-sync.mjs</code>.`
        : html`Run <code>node scripts/cancel-sync.mjs</code> on your computer to load the last 31 days from Hive.`}</p>
    </div></div></div>`;
  }

  return html`<div class="col">
    <form class="col-bar" onSubmit=${search}>
      <label class="col-f"><span>Search by</span>
        <select class="col-input" value=${by} onChange=${(e) => setBy(e.target.value)}>
          <option value="merchant">Merchant</option><option value="brand">Brand</option><option value="vendor">POS vendor</option>
        </select>
      </label>
      <label class="col-f col-f-q"><span>${BY_LABEL[by]} <i>(optional)</i></span>
        <div class="col-q">
          <${Icon} n="search" s=${15} />
          <input class="col-input" value=${q} onInput=${(e) => setQ(e.target.value)} placeholder=${BY_HINT[by]} />
          ${q && html`<button type="button" class="col-q-x" aria-label="Clear search" onClick=${() => { setQ(''); if (applied?.q) run({ ...applied, q: '' }); }}><${Icon} n="x" s=${14} /></button>`}
        </div>
      </label>
      <div class="col-f"><span>Date range</span><${DateRange} value=${range} onChange=${setRange} min=${min} max=${max} /></div>
      <button class="btn btn-primary col-go" type="submit" disabled=${busy || !range.from}><${Icon} n="search" s=${15} />${busy ? 'Searching…' : 'Search'}</button>
      <div class="col-f col-f-cat"><span>Cancellation category</span>
        <div class="seg col-seg" role="radiogroup" aria-label="Cancellation category">
          ${CATS.map((c) => html`<button type="button" role="radio" aria-checked=${cat === c.value} class=${cat === c.value ? 'on' : ''} data-c=${c.value} onClick=${() => { setCat(c.value); setOpenId(null); setShown(PAGE); }}>${c.label}</button>`)}
        </div>
      </div>
      <p class="col-fresh">
        ${meta && html`${n0(meta.shops)} API stores (Cooperating or Paused) · data through ${dayLabel(meta.to)} · synced ${ago(meta.syncedAt)}`}
        ${applied && (applied.from !== range.from || applied.to !== range.to || applied.by !== by || (applied.q || '') !== q.trim()) && html` <b>Press Search to apply the new filters.</b>`}
      </p>
    </form>

    ${err && html`<p class="col-note bad" role="alert">Could not load the data: ${err}</p>`}

    ${!res ? html`<div class="col-kpis" aria-busy="true">${[0, 1, 2, 3, 4].map(() => html`<div class="col-kpi col-skel-kpi" />`)}</div>` : html`
    <div class=${`col-kpis ${busy ? 'is-busy' : ''}`}>
      <div class="col-kpi"><span>API Orders</span><b>${n0(kpi.paid)}</b><small>Paid orders received by API in ${n0(kpi.shops)} ${kpi.shops === 1 ? 'store' : 'stores'}</small></div>
      <div class="col-kpi" data-c=${kpi.timeout ? 'timeout' : null}><span>Timeout Cancelled Orders</span><b>${n0(kpi.timeout)}</b><small>In ${n0(kpi.timeoutStores)} ${kpi.timeoutStores === 1 ? 'store' : 'stores'} · ${p1(pct(kpi.timeout, kpi.all))} of all cancellations</small></div>
      <div class="col-kpi"><span>Merchant Cancelled Orders</span><b>${n0(kpi.merchant)}</b><small>In ${n0(kpi.merchantStores)} ${kpi.merchantStores === 1 ? 'store' : 'stores'} · ${p2(pct(kpi.merchant, kpi.paid))} of API orders</small></div>
      <div class="col-kpi"><span>No Payment Cancelled Orders</span><b>${n0(kpi.nopay)}</b><small>Never paid, so the store never got them</small></div>
      <div class="col-kpi"><span>Timeout Cancellation Rate</span><b>${p2(pct(kpi.timeout, kpi.paid))}</b><small>Timeout cancelled orders ÷ API orders</small></div>
    </div>

    ${vendors.length > 0 && html`<section class="col-card">
      <div class="col-card-h"><h3>Timeout API by POS vendor</h3><p class="small muted">Click a vendor to see only its stores.</p></div>
      <div class="col-tablewrap"><table class="col-table col-vtable">
        <thead><tr><th>POS vendor</th><th class="num">Stores with timeout</th><th class="num">Timeout API</th><th class="num">Paid orders</th><th class="num">Timeout rate</th></tr></thead>
        <tbody>${(allVendors ? vendors : vendors.slice(0, 6)).map((v) => html`<tr class=${vendor === v.vendor ? 'on' : ''}>
          <th scope="row"><button type="button" class="col-link" aria-pressed=${vendor === v.vendor} onClick=${() => { setVendor(vendor === v.vendor ? null : v.vendor); setOpenId(null); setShown(PAGE); }}>${v.vendor}</button></th>
          <td class="num">${n0(v.timeoutShops)} <span class="muted">of ${n0(v.shops)}</span></td>
          <td class="num"><span class="col-pill">${n0(v.timeout)}</span></td>
          <td class="num">${n0(v.paid)}</td>
          <td class="num">${p2(pct(v.timeout, v.paid))}</td>
        </tr>`)}</tbody>
      </table></div>
      ${vendors.length > 6 && html`<button type="button" class="btn btn-ghost btn-sm col-more" onClick=${() => setAllVendors(!allVendors)}>${allVendors ? 'Show fewer vendors' : `Show all ${vendors.length} vendors`}</button>`}
    </section>`}

    <section class="col-card">
      <div class="col-card-h col-card-row">
        <h3>Cancelled orders by store</h3>
        ${vendor && html`<span class="chip">${vendor}<button type="button" class="chip-x" aria-label=${`Remove the ${vendor} filter`} onClick=${() => setVendor(null)}><${Icon} n="x" s=${12} /></button></span>`}
        <span class="grow" />
        <span class="small muted">${n0(kpi.shown)} cancelled ${kpi.shown === 1 ? 'order' : 'orders'} · ${n0(rows.length)} ${rows.length === 1 ? 'store' : 'stores'}</span>
      </div>
      ${!rows.length ? html`<p class="col-note">${emptyMsg()}</p>` : html`
      <div class="col-tablewrap"><table class=${`col-table col-stable ${busy ? 'is-busy' : ''}`}>
        <thead><tr>
          <th class="col-x"><span class="sr-only">Orders</span></th>
          <th>Store ID</th><th>Store</th>
          ${cols.map((c) => html`<th class="num" aria-sort=${sort.key === c.key ? (sort.dir < 0 ? 'descending' : 'ascending') : 'none'}>
            <button type="button" class="col-sort" title=${c.tip} onClick=${() => setSortKey(c.key)}>${c.key === 'cnt' && cat !== 'all' ? CAT_LABEL[cat] : c.label}${sort.key === c.key && html`<${Icon} n="down" s=${13} cls=${sort.dir > 0 ? 'up' : ''} />`}</button></th>`)}
        </tr></thead>
        <tbody>${rows.slice(0, shown).map((s) => { const open = openId === s.id; const toggle = () => setOpenId(open ? null : s.id); return html`
          <tr class=${`col-srow ${open ? 'open' : ''}`} onClick=${(e) => { if (!e.target.closest('button') && !window.getSelection()?.toString()) toggle(); }}>
            <td class="col-x"><button type="button" class="btn btn-icon btn-xs" aria-expanded=${open} aria-label=${`${open ? 'Hide' : 'Show'} the cancelled orders of ${s.name}`} onClick=${toggle}><${Icon} n=${open ? 'down' : 'right'} s=${15} /></button></td>
            <td class="mono">${s.id}</td>
            <td class="col-store"><b>${s.name}</b><small title=${s.appId ? `Integration app: ${s.appName || 'unnamed'} (ID ${s.appId})` : 'No integration app found in the last 31 days'}>${[s.brand && (s.brandId ? `${s.brand} (${s.brandId})` : s.brand), s.city, s.vendor].filter(Boolean).join(' · ')}${s.status === 'Paused' ? html` <span class="col-paused">Paused</span>` : ''}</small></td>
            ${cols.map((c) => html`<td class=${`num ${c.key === 'rate' && s.rate >= 10 ? 'col-hot' : ''} ${c.key === 'cnt' ? 'col-strong' : ''}`}>${cell(s, c.key)}</td>`)}
          </tr>
          ${open && html`<tr class="col-orow"><td colspan=${3 + cols.length}><${Orders} store=${s} range=${applied} cat=${cat} /></td></tr>`}`; })}
        </tbody>
      </table></div>
      ${rows.length > shown && html`<button type="button" class="btn btn-ghost btn-sm col-more" onClick=${() => setShown(shown + PAGE)}>Show ${n0(Math.min(PAGE, rows.length - shown))} more of ${n0(rows.length - shown)} stores</button>`}`}
    </section>`}
  </div>`;
}
