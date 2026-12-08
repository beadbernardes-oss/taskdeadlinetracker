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
// Timeout primeiro (é o motivo da aba existir); All por último
const CATS = [
  { value: 'timeout', label: 'Timeout API' },
  { value: 'merchant', label: 'Merchant' },
  { value: 'nopay', label: 'No payment' },
  { value: 'other', label: 'Other' },
  { value: 'all', label: 'All' },
];
const CAT_KEYS = CATS.map((c) => c.value);
const HEARTBEAT = 5046; // sem sinal da integração: loja pausada sozinha
// Como cada categoria e cada número é contado (aparece no "How it's counted")
const DEFS = [
  ['Timeout API', 'Paid order the store did not accept before the timeout (code 5042), or cancelled because the integration stopped sending a heartbeat and the store was auto-paused (code 5046). Usually an integration problem.'],
  ['Merchant', 'Paid order cancelled by the store.'],
  ['No payment', 'The order was never paid (payment failed, timed out or the customer gave up). The store never received it.'],
  ['Other', 'Paid order cancelled by the customer, customer service, the courier or the system for any other reason.'],
  ['API orders', 'PAID orders received through the API in the period. Orders that were never paid (No payment) are not counted.'],
  ['Timeout rate', 'PAID orders cancelled by timeout ÷ PAID API orders. Shown for stores with at least 20 paid API orders and vendors with at least 200.'],
  ['Paid cancel rate', 'PAID orders cancelled (every category except No payment) ÷ PAID API orders.'],
  ['Merchant / Other cancellation rate', 'PAID orders cancelled in that category ÷ PAID API orders.'],
  ['No payment cancellation rate', 'Orders that were never paid ÷ all orders placed (PAID API orders + never-paid orders), since these orders are not part of the paid total.'],
  ['Paused', 'The store is paused on Keeta today.'],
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
  const presets = [{ n: 1, label: `Latest day (${dayLabel(max, false)})` }, { n: 7, label: 'Last 7 days' }, { n: 14, label: 'Last 14 days' }, { n: 30, label: 'Last 30 days' }];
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
        <div class="col-dr-grid">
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
const NOT_TIMEOUT = 'code.is.null,code.not.in.(5042,5046)';
// A categoria é filtrada no banco (antes do limite de linhas), com a mesma regra da função col_refresh_day
function ordersQuery(store, range, cat) {
  let qy = sb.from('col_orders').select('order_id, dt, order_ts, cancel_ts, code, initiator, paid', { count: 'exact' })
    .eq('shop_id', store.id).gte('dt', range.from).lte('dt', range.to);
  if (cat === 'nopay') qy = qy.eq('paid', false);
  if (cat === 'timeout') qy = qy.eq('paid', true).in('code', TIMEOUT_CODES);
  if (cat === 'merchant') qy = qy.eq('paid', true).eq('initiator', 2).or(NOT_TIMEOUT);
  if (cat === 'other') qy = qy.eq('paid', true).or('and(initiator.is.null,code.is.null),and(initiator.is.null,code.not.in.(5042,5046)),and(initiator.neq.2,code.is.null),and(initiator.neq.2,code.not.in.(5042,5046))');
  return qy.order('order_ts', { ascending: false }).limit(MAX_ORDERS);
}
const median = (xs) => { const v = xs.filter((x) => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) / 2)] : null; };

function Orders({ store, range, cat }) {
  const [state, setState] = useState(null); // { rows, total } | { err }
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setState(null);
    db(() => ordersQuery(store, range, cat)).then(({ data, error, count }) => {
      if (!live) return;
      setState(error ? { err: error.message } : { rows: data || [], total: count ?? (data || []).length });
    });
    return () => { live = false; };
  }, [store.id, range.from, range.to, cat, tick]);
  if (!state) return html`<div class="col-orders" aria-busy="true">${[0, 1, 2].map(() => html`<div class="col-skel" />`)}</div>`;
  if (state.err) return html`<div class="col-orders"><${Problem} what="Could not load this store's orders." detail=${state.err} onRetry=${() => setTick(tick + 1)} /></div>`;
  const list = state.rows.map((o) => ({ ...o, cat: catOf(o), mins: minsBetween(o.order_ts, o.cancel_ts) }));
  const multiDay = range.from !== range.to;
  if (!list.length) return html`<div class="col-orders"><p class="col-note">No ${cat === 'all' ? '' : `${CAT_LABEL[cat]} `}cancellations for this store in the period.</p></div>`;
  // Com uma categoria escolhida, o que é igual em todas as linhas vira uma frase de resumo
  const reasons = new Set(list.map(reasonOf)); const bys = new Set(list.map((o) => o.initiator));
  const showReason = cat === 'all' || reasons.size > 1; const showBy = cat === 'all' || bys.size > 1;
  const times = list.map((o) => o.order_ts).filter(Boolean).sort();
  const fmtTs = (ts) => `${dayLabel(ts.slice(0, 10), false)} ${hhmm(ts)}`;
  const hb = list.filter((o) => Number(o.code) === HEARTBEAT).length;
  const med = median(list.map((o) => o.mins));
  return html`<div class="col-orders">
    ${cat !== 'all' && html`<p class="col-osum">
      <b>${n0(state.total)} ${CAT_LABEL[cat]} ${state.total === 1 ? 'cancellation' : 'cancellations'}</b>
      ${times.length > 1 && html` · ${fmtTs(times[0])} to ${fmtTs(times[times.length - 1])}`}
      ${med != null && html` · usually ${med} min after the order`}
      ${!showReason && html` · ${reasonOf(list[0])}`}
      ${!showBy && BY[list[0].initiator] && html` · by ${BY[list[0].initiator].toLowerCase()}`}
      ${cat === 'timeout' && hb > 0 && html` · ${n0(hb)} with no heartbeat`}
    </p>`}
    <table class="col-otable">
      <thead><tr><th class="col-oid">Order ID</th><th>${multiDay ? 'Ordered' : 'Ordered at'}</th><th class="num">Cancelled after</th>${showReason && html`<th>Reason</th>`}${showBy && html`<th class="col-oby">Cancelled by</th>`}</tr></thead>
      <tbody>${list.map((o) => html`<tr>
        <td class="mono col-oid">${o.order_id}</td>
        <td class="mono">${multiDay && html`<span class="muted">${dayLabel(o.dt, false)} · </span>`}${hhmm(o.order_ts)}</td>
        <td class="num mono" title=${o.cancel_ts ? `Cancelled at ${hhmm(o.cancel_ts)}` : ''}>${o.mins == null ? '–' : `${o.mins} min`}</td>
        ${showReason && html`<td>${cat === 'all' && html`<span class="col-tag" data-c=${o.cat}>${CAT_LABEL[o.cat]}</span> `}${reasonOf(o)}</td>`}
        ${showBy && html`<td class="muted col-oby">${BY[o.initiator] || '–'}</td>`}
      </tr>`)}</tbody>
    </table>
    ${state.total > list.length && html`<p class="col-note">Showing the latest ${n0(list.length)} of ${n0(state.total)}. Narrow the date range to see the rest.</p>`}
  </div>`;
}

// Erro com texto simples, botão de tentar de novo e o detalhe técnico escondido
function Problem({ what, detail, onRetry }) {
  return html`<div class="col-problem" role="alert">
    <span>${what}</span>
    ${onRetry && html`<button type="button" class="btn btn-sm" onClick=${onRetry}>Try again</button>`}
    ${detail && html`<details><summary>Details</summary><code>${detail}</code></details>`}
  </div>`;
}

// ---------- Painel ----------
const COLS = [
  { key: 'paid', label: 'API orders', tip: 'Orders paid through the API in the period' },
  { key: 'cnt', label: 'Cancelled', tip: 'Cancelled orders in the selected category' },
  { key: 'timeout', label: 'Timeout API', tip: 'Not accepted before timeout, or no heartbeat from the integration' },
  { key: 'merchant', label: 'Merchant', tip: 'Cancelled by the store' },
  { key: 'nopay', label: 'No payment', tip: 'Order was never paid' },
  { key: 'rate', label: 'Paid cancel rate', tip: 'Paid orders cancelled ÷ API orders' },
];
const TRATE_COL = { key: 'trate', label: 'Timeout rate', tip: 'Paid orders cancelled by timeout ÷ paid API orders (stores with at least 20 paid API orders)' };
const VCOLS = [
  { key: 'timeoutShops', label: 'Stores with timeout' },
  { key: 'timeout', label: 'Timeout API' },
  { key: 'paid', label: 'API orders' },
  { key: 'vrate', label: 'Timeout rate' },
];
const MIN_STORE = 20; const MIN_VENDOR = 200; // volume mínimo para a taxa não enganar
const PAGE = 100;
const BY_LABEL = { merchant: 'Merchant ID or name', brand: 'Brand ID or name', vendor: 'POS vendor app ID or name' };
const BY_HINT = { merchant: 'Store ID or part of the name', brand: 'Brand ID or part of the name', vendor: 'Integration app ID or vendor name' };
const BY_NOUN = { merchant: 'merchant', brand: 'brand', vendor: 'POS vendor app' };
const BY_MODES = { merchant: 'Merchant', brand: 'Brand', vendor: 'POS vendor' };
const defaultSort = (cat) => (cat === 'timeout' ? { key: 'trate', dir: -1 } : { key: 'cnt', dir: -1 });

// A visão fica no endereço (#/cancel?cat=…&from=…), para reabrir ou mandar o link
const readHash = () => Object.fromEntries(new URLSearchParams((location.hash.split('?')[1] || '')));
const writeHash = (p) => {
  const qs = new URLSearchParams(Object.entries(p).filter(([, v]) => v)).toString();
  const next = `#/cancel${qs ? `?${qs}` : ''}`;
  if (/^#\/cancel/.test(location.hash) && location.hash !== next) history.replaceState(null, '', next);
};

// Cabeçalho ordenável (mesmo comportamento nas duas tabelas)
const SortTh = ({ col, sort, onSort, label }) => html`<th class="num" data-k=${col.key} aria-sort=${sort.key === col.key ? (sort.dir < 0 ? 'descending' : 'ascending') : 'none'}>
  <button type="button" class="col-sort" title=${col.tip || ''} onClick=${() => onSort(col.key)}>${label || col.label}${sort.key === col.key && html`<${Icon} n="down" s=${13} cls=${sort.dir > 0 ? 'up' : ''} />`}</button></th>`;
const sortRows = (list, sort, tie) => list.sort((a, b) => ((a[sort.key] ?? -1) - (b[sort.key] ?? -1)) * sort.dir || tie(a, b));

export function Col() {
  const u = U();
  const h0 = useMemo(readHash, []);
  const [meta, setMeta] = useState(undefined); // undefined = carregando; null = sem sincronização
  const [by, setBy] = useState(BY_MODES[h0.by] ? h0.by : 'merchant');
  const [q, setQ] = useState(h0.q || '');
  const [range, setRange] = useState({ from: null, to: null });
  const [cat, setCat] = useState(CAT_KEYS.includes(h0.cat) ? h0.cat : 'timeout');
  const [applied, setApplied] = useState(null);
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [sort, setSort] = useState(defaultSort(CAT_KEYS.includes(h0.cat) ? h0.cat : 'timeout'));
  const [vsort, setVsort] = useState({ key: 'vrate', dir: -1 });
  const [openId, setOpenId] = useState(null);
  const [vendor, setVendor] = useState(null);
  const [allVendors, setAllVendors] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [hb, setHb] = useState(null); // timeouts por falta de sinal (5046) no escopo
  const pendingVendor = useRef(h0.vendor || null);
  const seq = useRef(0);

  const max = meta?.to || yesterday();
  const min = meta?.from || isoAdd(max, -30);
  const defRange = (m) => ({ from: isoAdd(m.to, -6) < m.from ? m.from : isoAdd(m.to, -6), to: m.to });

  const run = async (p) => {
    const my = ++seq.current; // só a busca mais recente vale
    setBusy(true); setErr(null); setOpenId(null); setShown(PAGE);
    const call = () => db(() => sb.rpc('col_stores', { p_from: p.from, p_to: p.to, p_by: p.by, p_q: p.q || null }));
    let { data, error } = await call();
    // Banco "frio" (primeira consulta depois de um tempo parado) pode passar do limite de tempo: tenta mais uma vez
    if (error && /statement timeout/i.test(error.message || '')) ({ data, error } = await call());
    if (my !== seq.current) return;
    setBusy(false);
    if (error) { setErr({ msg: setupMsg(error), retry: p }); return; }
    const stores = (data?.stores || []).map(toStore);
    const vendors = (data?.vendors || []).map(toVendor);
    setApplied(p);
    setRes({ shops: data?.shops || 0, paid: data?.paid || 0, stores, vendors });
    const pv = pendingVendor.current; pendingVendor.current = null;
    setVendor(pv && vendors.some((v) => v.vendor === pv) ? pv : null);
  };

  // Primeira carga: situação da sincronização e a visão do endereço (ou os últimos 7 dias)
  useEffect(() => {
    if (u.cloud !== 'in' && u.cloud !== 'syncing') return;
    if (meta !== undefined) return;
    (async () => {
      const { data, error } = await db(() => sb.from('col_sync').select('data, updated_at').maybeSingle());
      if (error) { setMeta(null); setErr({ msg: setupMsg(error) }); return; }
      const m = data ? { ...data.data, syncedAt: data.updated_at } : null;
      setMeta(m);
      if (!m) return;
      const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && d >= m.from && d <= m.to;
      const r = ok(h0.from) && ok(h0.to) && h0.from <= h0.to ? { from: h0.from, to: h0.to } : defRange(m);
      setRange(r);
      run({ by, q: q.trim(), ...r });
    })();
  }, [u.cloud]);

  // Período, modo de busca e texto se aplicam sozinhos (o texto espera a pessoa parar de digitar)
  const changeRange = (r) => { setRange(r); run({ by, q: q.trim(), ...r }); };
  const changeBy = (b) => { setBy(b); if (q.trim() && range.from) run({ by: b, q: q.trim(), ...range }); };
  useEffect(() => {
    if (!applied || (applied.q || '') === q.trim()) return undefined;
    const t = setTimeout(() => run({ by, q: q.trim(), ...range }), 450);
    return () => clearTimeout(t);
  }, [q]);
  const search = (e) => { e && e.preventDefault(); if (range.from) run({ by, q: q.trim(), ...range }); };
  const changeCat = (c) => { setCat(c); setSort(defaultSort(c)); setOpenId(null); setShown(PAGE); };
  const reset = () => {
    if (!meta) return;
    const r = defRange(meta);
    setBy('merchant'); setQ(''); setRange(r); changeCat('timeout'); setVendor(null);
    run({ by: 'merchant', q: '', ...r });
  };

  useEffect(() => { if (applied) writeHash({ cat: cat === 'timeout' ? '' : cat, from: applied.from, to: applied.to, by: applied.q ? applied.by : '', q: applied.q, vendor }); }, [applied, cat, vendor]);

  const pool = useMemo(() => (res ? res.stores.filter((s) => !vendor || s.vendor === vendor) : []), [res, vendor]);

  const rows = useMemo(() => {
    const val = (s) => (cat === 'all' ? s.all : s[cat]);
    const list = pool.filter((s) => val(s) > 0).map((s) => ({
      ...s, cnt: val(s),
      rate: s.paid ? pct(s.all - s.nopay, s.paid) : null,
      trate: s.paid >= MIN_STORE ? pct(s.timeout, s.paid) : null,
    }));
    return sortRows(list, sort, (a, b) => b.cnt - a.cnt || a.id - b.id);
  }, [pool, cat, sort]);

  const kpi = useMemo(() => {
    if (!res) return null;
    const sum = (k) => pool.reduce((a, s) => a + s[k], 0);
    const v = vendor && res.vendors.find((x) => x.vendor === vendor);
    return {
      all: sum('all'), timeout: sum('timeout'), merchant: sum('merchant'), nopay: sum('nopay'),
      paid: v ? v.paid : res.paid, shops: v ? v.shops : res.shops,
      other: sum('other'),
      timeoutStores: pool.filter((s) => s.timeout > 0).length, merchantStores: pool.filter((s) => s.merchant > 0).length,
      nopayStores: pool.filter((s) => s.nopay > 0).length, otherStores: pool.filter((s) => s.other > 0).length,
      shown: cat === 'all' ? sum('all') : sum(cat),
    };
  }, [res, pool, vendor, cat]);

  // Quantos timeouts foram por falta de sinal da integração (5046), no mesmo escopo das caixas
  useEffect(() => {
    if (!res || !applied) return undefined;
    let live = true; setHb(null);
    const ids = pool.filter((s) => s.timeout > 0).map((s) => s.id);
    const scoped = !!(applied.q || vendor);
    if (scoped && !ids.length) { setHb(0); return undefined; }
    let qy = sb.from('col_orders').select('order_id', { count: 'exact', head: true })
      .eq('code', HEARTBEAT).eq('paid', true).gte('dt', applied.from).lte('dt', applied.to);
    if (scoped) qy = qy.in('shop_id', ids.slice(0, 400));
    db(() => qy).then(({ count, error }) => { if (live && !error) setHb(count ?? 0); });
    return () => { live = false; };
  }, [res, vendor]);

  const vendors = useMemo(() => {
    if (!res) return [];
    const list = res.vendors.filter((v) => v.timeout > 0).map((v) => ({ ...v, vrate: v.paid >= MIN_VENDOR ? pct(v.timeout, v.paid) : null }));
    return sortRows(list, vsort, (a, b) => b.timeout - a.timeout || String(a.vendor).localeCompare(String(b.vendor)));
  }, [res, vsort]);

  const toggleSort = (setter) => (key) => setter((s) => (s.key === key ? { key, dir: -s.dir } : { key, dir: -1 }));
  // Na visão Timeout, a taxa de timeout substitui a taxa de cancelamento; a coluna da categoria escolhida some (repetiria a de cancelados)
  const cols = COLS.filter((c) => c.key !== cat).map((c) => (c.key === 'rate' && cat === 'timeout' ? TRATE_COL : c));
  const cell = (s, k) => {
    if (k === 'rate') return s.rate == null ? html`<span class="col-zero" title="No orders paid through the API in this period">no API orders</span>` : p1(s.rate);
    if (k === 'trate') return s.trate == null ? html`<span class="col-zero" title=${`Fewer than ${MIN_STORE} API orders in the period`}>–</span>` : p2(s.trate);
    if (k === 'paid') return n0(s.paid);
    if (k === 'cnt') return cat === 'timeout' ? html`<span class="col-pill">${n0(s.cnt)}</span>` : n0(s.cnt);
    if (!s[k]) return html`<span class="col-zero">0</span>`;
    return k === 'timeout' ? html`<span class="col-pill">${n0(s[k])}</span>` : n0(s[k]);
  };
  const noMatch = !!(applied?.q && res && !res.shops);
  const scopeLabel = applied && (applied.q ? `${BY_NOUN[applied.by]} “${applied.q}”` : 'all API stores');
  const filtersChanged = applied && (applied.by !== 'merchant' || applied.q || cat !== 'timeout' || vendor || meta && (applied.from !== defRange(meta).from || applied.to !== defRange(meta).to));

  // Setas do teclado andam entre as categorias (um só ponto de parada no Tab)
  const segKey = (e) => {
    const i = CAT_KEYS.indexOf(cat); const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const el = e.currentTarget;
    const next = CAT_KEYS[(i + d + CAT_KEYS.length) % CAT_KEYS.length];
    changeCat(next);
    setTimeout(() => el?.querySelector(`[data-c="${next}"]`)?.focus(), 0);
  };

  // Caixas de números: cada categoria mostra só as suas; All mostra todas (contagens numa linha, taxas embaixo)
  const kpiBoxes = () => {
    const k = kpi; const stores = (n) => `In ${n0(n)} ${n === 1 ? 'store' : 'stores'}`;
    const placed = k.paid + k.nopay; // pedidos feitos = pagos + nunca pagos
    const B = {
      api: { label: 'API Orders', value: n0(k.paid), note: `Paid orders received by API in ${n0(k.shops)} ${k.shops === 1 ? 'store' : 'stores'}` },
      timeout: { label: 'Timeout Cancelled Orders', value: n0(k.timeout), red: k.timeout > 0, note: `${stores(k.timeoutStores)}${hb ? ` · ${n0(hb)} with no heartbeat` : ''}` },
      merchant: { label: 'Merchant Cancelled Orders', value: n0(k.merchant), note: stores(k.merchantStores) },
      nopay: { label: 'No Payment Cancelled Orders', value: n0(k.nopay), note: `${stores(k.nopayStores)} · never paid, so the store never got them` },
      other: { label: 'Other Cancelled Orders', value: n0(k.other), note: stores(k.otherStores) },
      timeoutRate: { label: 'Timeout Cancellation Rate', value: p2(pct(k.timeout, k.paid)), note: 'Paid orders cancelled by timeout ÷ paid API orders' },
      merchantRate: { label: 'Merchant Cancellation Rate', value: p2(pct(k.merchant, k.paid)), note: 'Paid orders cancelled by the store ÷ paid API orders' },
      nopayRate: { label: 'No Payment Cancellation Rate', value: p2(pct(k.nopay, placed)), note: 'Never-paid orders ÷ orders placed (paid + never paid)' },
      otherRate: { label: 'Other Cancellation Rate', value: p2(pct(k.other, k.paid)), note: 'Paid orders cancelled for other reasons ÷ paid API orders' },
    };
    const pick = {
      timeout: ['api', 'timeout', 'timeoutRate'], merchant: ['api', 'merchant', 'merchantRate'],
      nopay: ['api', 'nopay', 'nopayRate'], other: ['api', 'other', 'otherRate'],
      all: ['api', 'timeout', 'merchant', 'nopay', 'other', 'timeoutRate', 'merchantRate', 'nopayRate', 'otherRate'],
    }[cat];
    return pick.map((id) => ({ ...B[id], rateRow: cat === 'all' && id === 'timeoutRate' }));
  };
  const emptyMsg = () => {
    const what = `No ${cat === 'all' ? '' : `${CAT_LABEL[cat]} `}cancellations`;
    const where = [vendor && `at ${vendor} stores`, applied.q && `for “${applied.q}”`].filter(Boolean).join(' ');
    const tip = applied.q ? ` Check the ${BY_NOUN[applied.by] || 'merchant'} ID or name, or widen the dates.` : ' Try a wider date range.';
    return `${what}${where ? ` ${where}` : ''} in this period.${tip}`;
  };

  // ----- estados de tela -----
  if (u.cloud === 'out') return html`<div class="col"><div class="col-empty"><${Icon} n="user" s=${20} /><div><b>Sign in to see the Cancelled Order Lens</b><p>The data is private to your account.</p></div></div></div>`;
  if (err?.msg === 'setup' || (meta === null && !err)) {
    return html`<div class="col"><div class="col-empty"><${Icon} n="alert" s=${20} /><div>
      <b>${err?.msg === 'setup' ? 'The Cancelled Order Lens is not set up in Supabase yet' : 'No data synced yet'}</b>
      <p>${err?.msg === 'setup'
        ? html`Run <code>supabase/schema-7-cancelamentos.sql</code> and the token block in <code>.secrets/col.txt</code> in the Supabase SQL Editor, then run <code>node scripts/cancel-sync.mjs</code>.`
        : html`Run <code>node scripts/cancel-sync.mjs</code> on your computer to load the last 31 days from Hive.`}</p>
    </div></div></div>`;
  }

  return html`<div class="col">
    <form class="col-bar" onSubmit=${search}>
      <label class="col-f"><span>Search by</span>
        <select class="col-input" value=${by} onChange=${(e) => changeBy(e.target.value)}>
          ${Object.entries(BY_MODES).map(([k, l]) => html`<option value=${k}>${l}</option>`)}
        </select>
      </label>
      <label class="col-f col-f-q"><span>${BY_LABEL[by]} <i>(optional)</i></span>
        <div class="col-q">
          <${Icon} n="search" s=${15} />
          <input class="col-input" value=${q} onInput=${(e) => setQ(e.target.value)} placeholder=${BY_HINT[by]} />
          ${q && html`<button type="button" class="col-q-x" aria-label="Clear search" onClick=${() => setQ('')}><${Icon} n="x" s=${14} /></button>`}
        </div>
      </label>
      <div class="col-f"><span>Date range</span><${DateRange} value=${range} onChange=${changeRange} min=${min} max=${max} /></div>
      <button class="btn btn-primary col-go" type="submit" disabled=${busy || !range.from}><${Icon} n="search" s=${15} />${busy ? 'Searching…' : 'Search'}</button>
      <div class="col-f col-f-cat"><span>Cancellation category</span>
        <div class="col-cat-row">
          <div class="seg col-seg" role="radiogroup" aria-label="Cancellation category" onKeyDown=${segKey}>
            ${CATS.map((c) => html`<button type="button" role="radio" aria-checked=${cat === c.value} tabindex=${cat === c.value ? 0 : -1} class=${cat === c.value ? 'on' : ''} data-c=${c.value} onClick=${() => changeCat(c.value)}>${c.label}</button>`)}
          </div>
          <details class="col-defs">
            <summary>How it's counted</summary>
            <dl>${DEFS.map(([t, d]) => html`<dt>${t}</dt><dd>${d}</dd>`)}</dl>
          </details>
        </div>
      </div>
      <p class="col-fresh">
        ${meta && html`${n0(meta.shops)} API stores (Cooperating or Paused) · data through ${dayLabel(meta.to)} · synced ${ago(meta.syncedAt)}`}
        ${filtersChanged && html` · <button type="button" class="col-link col-reset" onClick=${reset}>Reset filters</button>`}
      </p>
    </form>

    ${err && html`<${Problem} what="Could not load the cancellations." detail=${err.msg} onRetry=${err.retry ? () => run(err.retry) : null} />`}

    ${!res ? html`<div class="col-kpis" aria-busy="true">${[0, 1, 2].map(() => html`<div class="col-kpi col-skel-kpi" />`)}</div>`
    : noMatch ? html`<section class="col-card col-nomatch">
        <p><b>No ${BY_NOUN[applied.by]} matches “${applied.q}”.</b> Check the ID or name, or search it another way:</p>
        <div class="col-nomatch-actions">${Object.keys(BY_MODES).filter((k) => k !== applied.by).map((k) => html`<button type="button" class="btn btn-sm" onClick=${() => { setBy(k); run({ ...applied, by: k }); }}>Search “${applied.q}” as ${BY_MODES[k]}</button>`)}</div>
      </section>`
    : html`
    <p class="col-scope">Showing <b>${rangeLabel(applied)}</b> · ${scopeLabel}</p>
    <div class=${`col-kpis ${cat === 'all' ? 'col-kpis-all' : 'col-kpis-cat'} ${busy ? 'is-busy' : ''}`}>
      ${kpiBoxes().map((b) => html`<div class=${`col-kpi ${b.rateRow ? 'col-kpi-rate1' : ''}`} data-c=${b.red ? 'timeout' : null}><span>${b.label}</span><b>${b.value}</b><small>${b.note}</small></div>`)}
    </div>

    ${vendors.length > 0 && html`<section class="col-card">
      <div class="col-card-h"><h3>Timeout API by POS vendor</h3><p class="small muted">Click a vendor to see only its stores.</p></div>
      <div class="col-tablewrap"><table class="col-table col-vtable">
        <thead><tr><th>POS vendor</th>${VCOLS.map((c) => html`<${SortTh} col=${c} sort=${vsort} onSort=${toggleSort(setVsort)} />`)}</tr></thead>
        <tbody>${(allVendors ? vendors : vendors.slice(0, 6)).map((v) => html`<tr class=${vendor === v.vendor ? 'on' : ''}>
          <th scope="row"><button type="button" class="col-link" aria-pressed=${vendor === v.vendor} onClick=${() => { setVendor(vendor === v.vendor ? null : v.vendor); setOpenId(null); setShown(PAGE); }}>${v.vendor}</button></th>
          <td class="num" data-k="timeoutShops">${n0(v.timeoutShops)} <span class="muted">of ${n0(v.shops)}</span></td>
          <td class="num" data-k="timeout"><span class="col-pill">${n0(v.timeout)}</span></td>
          <td class="num" data-k="paid">${n0(v.paid)}</td>
          <td class="num" data-k="vrate">${v.vrate == null ? html`<span class="col-zero" title=${`Fewer than ${MIN_VENDOR} API orders in the period`}>–</span>` : p2(v.vrate)}</td>
        </tr>`)}</tbody>
      </table></div>
      ${vendors.length > 6 && html`<button type="button" class="btn btn-ghost btn-sm col-more" onClick=${() => setAllVendors(!allVendors)}>${allVendors ? 'Show fewer vendors' : `Show all ${vendors.length} vendors`}</button>`}
    </section>`}

    <section class="col-card">
      <div class="col-card-h col-card-row">
        <h3>Cancelled orders by store</h3>
        ${vendor && html`<span class="chip">${vendor}<button type="button" class="chip-x" aria-label=${`Remove the ${vendor} filter`} onClick=${() => setVendor(null)}><${Icon} n="x" s=${12} /></button></span>`}
        <span class="grow" />
        <span class="small muted" aria-live="polite">${n0(kpi.shown)} ${cat === 'all' ? '' : `${CAT_LABEL[cat]} `}cancelled ${kpi.shown === 1 ? 'order' : 'orders'} · ${n0(rows.length)} ${rows.length === 1 ? 'store' : 'stores'}</span>
      </div>
      ${!rows.length ? html`<p class="col-note">${emptyMsg()}</p>` : html`
      <div class="col-tablewrap col-stablewrap"><table class=${`col-table col-stable ${busy ? 'is-busy' : ''}`}>
        <thead><tr>
          <th class="col-x"><span class="sr-only">Orders</span></th>
          <th data-k="id">Store ID</th><th>Store</th>
          ${cols.map((c) => html`<${SortTh} col=${c} sort=${sort} onSort=${toggleSort(setSort)} label=${c.key === 'cnt' && cat !== 'all' ? CAT_LABEL[cat] : c.label} />`)}
        </tr></thead>
        <tbody>${rows.slice(0, shown).map((s) => { const open = openId === s.id; const toggle = () => setOpenId(open ? null : s.id); return html`
          <tr class=${`col-srow ${open ? 'open' : ''}`} onClick=${(e) => { if (!e.target.closest('button') && !window.getSelection()?.toString()) toggle(); }}>
            <td class="col-x"><button type="button" class="btn btn-icon btn-xs" aria-expanded=${open} aria-label=${`${open ? 'Hide' : 'Show'} the cancelled orders of ${s.name}`} onClick=${toggle}><${Icon} n=${open ? 'down' : 'right'} s=${15} /></button></td>
            <td class="mono" data-k="id">${s.id}</td>
            <td class="col-store"><b>${s.name}</b><small title=${s.appId ? `Integration app: ${s.appName || 'unnamed'} (ID ${s.appId})` : 'No integration app found in the last 31 days'}>${[s.brand && (s.brandId ? `${s.brand} (${s.brandId})` : s.brand), s.city, s.vendor].filter(Boolean).join(' · ')}${s.status === 'Paused' ? html` <span class="col-paused">Paused</span>` : ''}</small></td>
            ${cols.map((c) => html`<td class=${`num ${(c.key === 'rate' && s.rate >= 10) || c.key === 'cnt' ? 'col-strong' : ''}`} data-k=${c.key}>${cell(s, c.key)}</td>`)}
          </tr>
          ${open && html`<tr class="col-orow"><td colspan=${3 + cols.length}><${Orders} store=${s} range=${applied} cat=${cat} /></td></tr>`}`; })}
        </tbody>
      </table></div>
      ${rows.length > shown && html`<button type="button" class="btn btn-ghost btn-sm col-more" onClick=${() => setShown(shown + PAGE)}>Show ${n0(Math.min(PAGE, rows.length - shown))} more of ${n0(rows.length - shown)} stores</button>`}`}
    </section>`}
  </div>`;
}
