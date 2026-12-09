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
const HEARTBEAT = 5046; // o aparelho de pedidos da loja (Order Manager ou app) parou de dar sinal: loja pausada sozinha
// Como cada categoria e cada número é contado (aparece no "How it's counted")
const DEFS = [
  ['Timeout API', html`Paid order the merchant did not accept before the timeout (code 5042), or cancelled because the store's order device (Keeta Order Manager or the app) stopped sending a heartbeat and the store was auto-paused (code 5046, shown as <b>no heartbeat</b>). 5042 usually points to the integration; 5046 to the device or the connection at the store.`],
  ['Merchant', html`Paid order cancelled by the merchant.`],
  ['No payment', html`The order was never paid (payment failed, timed out or the customer gave up). The merchant never received it.`],
  ['Other', html`Paid order cancelled by the customer, customer service, the courier or the system for any other reason.`],
  ['Paid cancelled', html`Timeout API + Merchant + Other: every cancellation of an order that was <b>paid</b>. No payment is left out because the merchant never got those orders.`],
  ['API Orders / Paid API orders', html`Orders <b>paid</b> through the API in the period. Never-paid orders are not counted.`],
  ['Category rates', html`Timeout, Merchant and Other rates, and the Paid cancellation rate: <b>paid</b> orders cancelled in that category ÷ <b>paid</b> API orders.`],
  ['No payment rate', html`Never-paid orders ÷ all orders placed (<b>paid</b> API orders + never-paid orders), because never-paid orders are not part of the paid total.`],
  ['Low volume', html`Merchants with fewer than 20 orders in the rate's base (vendors: 200) show "<i>N of M</i>" instead of a rate and are listed after the ranked merchants, ordered by count.`],
  ['Data gap', html`Cancellations of paid orders were found, but the API table has no paid orders for that merchant in the period. The two Hive sources disagree, so no rate is shown.`],
  ['Merchants with …', html`In the vendor table: how many of the vendor's merchants had at least one cancellation of that category.`],
  ['vs previous', html`Change against the period of the same length right before the selected one.`],
  ['Paused', html`The merchant is paused on Keeta today.`],
];
const CAT_LABEL = { timeout: 'Timeout API', merchant: 'Merchant', nopay: 'No payment', other: 'Other' };
const BY = { 1: 'Customer', 2: 'Merchant', 3: 'Customer service', 4: 'System' };

// Motivo do cancelamento por cancel_code (tradução dos rótulos do dicionário de motivos do Keeta)
const REASON = {
  5041: 'Not paid in time', 504501: 'Payment failed', 504502: 'Customer cancelled the payment', 5045: 'Payment failed or cancelled by the customer',
  5030: 'Payment blocked by risk control', 5010: 'Customer cancelled the order', 5011: 'Customer asked for a refund',
  5042: 'Not accepted before timeout', 5046: 'No heartbeat from the order device (Order Manager or app): store auto-paused, open orders cancelled',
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
  const [focusDay, setFocusDay] = useState(null); // dia que recebe o Tab (as setas andam entre os dias)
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
    setPick(null); setFocusDay(null); setMonth((value.to || max).slice(0, 7));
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
  const fd = focusDay || pick || value.to || max;
  const gridKey = (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (!step) return;
    e.preventDefault();
    const n = isoAdd(fd, step);
    if (n < min || n > max) return;
    if (n.slice(0, 7) !== month) setMonth(n.slice(0, 7));
    setFocusDay(n);
    setTimeout(() => ref.current?.querySelector(`[data-d="${n}"]`)?.focus(), 0);
  };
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
        <div class="col-dr-grid" onKeyDown=${gridKey}>
          ${['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((w) => html`<span class="col-dr-wd" aria-hidden="true">${w}</span>`)}
          ${cells.map((d) => (!d ? html`<span />` : html`<button type="button"
            class=${`col-dr-day ${d === lo || d === hi ? 'edge' : ''} ${lo && hi && d > lo && d < hi ? 'in' : ''}`}
            disabled=${d < min || d > max} tabindex=${d === fd ? 0 : -1} data-d=${d} aria-pressed=${d === lo || d === hi} aria-label=${dayLabel(d)} onClick=${() => click(d)}>${Number(d.slice(8))}</button>`))}
        </div>
        <p class="col-dr-hint">${pick ? `From ${dayLabel(pick)}: now pick the last day.` : 'Pick the first day, then the last. Arrow keys move between days.'}</p>
      </div>
    </div>`}
  </div>`;
}


// ---------- Pedidos de uma loja (linha aberta) ----------
const MAX_ORDERS = 1000; // o Supabase devolve no máximo 1.000 linhas por consulta
const FIRST_ORDERS = 20; // mostra os 20 mais recentes; o resto sob "Show all"
const NOT_TIMEOUT = 'code.is.null,code.not.in.(5042,5046)';
// A categoria é filtrada no banco (antes do limite de linhas), com a mesma regra da função col_refresh_day
function ordersQuery(store, range, cat, reason) {
  let qy = sb.from('col_orders').select('order_id, dt, order_ts, cancel_ts, code, initiator, paid', { count: 'exact' })
    .eq('shop_id', store.id).gte('dt', range.from).lte('dt', range.to);
  // Motivo escolhido: mesmo código e, em Other, quem cancelou
  if (reason) {
    qy = reason.code === -1 ? qy.is('code', null) : qy.eq('code', reason.code);
    if (reason.cat === 'other') qy = reason.grp === 0 ? qy.is('initiator', null) : qy.eq('initiator', reason.grp);
  }
  if (cat === 'nopay') qy = qy.eq('paid', false);
  if (cat === 'timeout') qy = qy.eq('paid', true).in('code', TIMEOUT_CODES);
  if (cat === 'merchant') qy = qy.eq('paid', true).eq('initiator', 2).or(NOT_TIMEOUT);
  if (cat === 'other') qy = qy.eq('paid', true).or('and(initiator.is.null,code.is.null),and(initiator.is.null,code.not.in.(5042,5046)),and(initiator.neq.2,code.is.null),and(initiator.neq.2,code.not.in.(5042,5046))');
  return qy.order('order_ts', { ascending: false }).limit(MAX_ORDERS);
}
const median = (xs) => { const v = xs.filter((x) => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) / 2)] : null; };

function Orders({ store, range, cat, reason }) {
  const [state, setState] = useState(null); // { rows, total } | { err }
  const [tick, setTick] = useState(0);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let live = true;
    setState(null); setAll(false);
    db(() => ordersQuery(store, range, cat, reason)).then(({ data, error, count }) => {
      if (!live) return;
      setState(error ? { err: error.message } : { rows: data || [], total: count ?? (data || []).length });
    });
    return () => { live = false; };
  }, [store.id, range.from, range.to, cat, reason && reason.key, tick]);
  if (!state) return html`<div class="col-orders" aria-busy="true">${[0, 1, 2].map(() => html`<div class="col-skel" />`)}</div>`;
  if (state.err) return html`<div class="col-orders"><${Problem} what="Could not load this merchant's orders." detail=${state.err} onRetry=${() => setTick(tick + 1)} /></div>`;
  const list = state.rows.map((o) => ({ ...o, cat: catOf(o), mins: minsBetween(o.order_ts, o.cancel_ts) }));
  const multiDay = range.from !== range.to;
  if (!list.length) return html`<div class="col-orders"><p class="col-note">No ${cat === 'all' ? '' : `${CAT_LABEL[cat]} `}cancellations for this merchant in the period.</p></div>`;
  // Com uma categoria escolhida, o que é igual em todas as linhas vira uma frase de resumo
  const reasons = new Set(list.map(reasonOf)); const bys = new Set(list.map((o) => o.initiator));
  const showReason = cat === 'all' || reasons.size > 1; const showBy = cat === 'all' || bys.size > 1;
  const times = list.map((o) => o.order_ts).filter(Boolean).sort();
  const fmtTs = (ts) => `${dayLabel(ts.slice(0, 10), false)} ${hhmm(ts)}`;
  const hb = list.filter((o) => Number(o.code) === HEARTBEAT).length;
  const med = median(list.map((o) => o.mins));
  const shownList = all ? list : list.slice(0, FIRST_ORDERS);
  return html`<div class="col-orders">
    ${cat !== 'all' && html`<p class="col-osum">
      <b>${n0(state.total)} ${CAT_LABEL[cat]} ${state.total === 1 ? 'cancellation' : 'cancellations'}</b>
      ${times.length > 1 && html` · ${fmtTs(times[0])} to ${fmtTs(times[times.length - 1])}`}
      ${med != null && html` · ${med < 1 ? 'usually within a minute of the order' : `usually ${med} min after the order`}`}
      ${!showReason && html` · ${reasonOf(list[0])}`}
      ${!showBy && BY[list[0].initiator] && html` · by ${BY[list[0].initiator].toLowerCase()}`}
      ${cat === 'timeout' && hb > 0 && html` · ${n0(hb)} with no heartbeat`}
    </p>`}
    <table class="col-otable">
      <thead><tr><th class="col-oid">Order ID</th><th>${multiDay ? 'Ordered' : 'Ordered at'}</th><th class="num">Cancelled after</th>${showReason && html`<th>Reason</th>`}${showBy && html`<th class="col-oby">Cancelled by</th>`}</tr></thead>
      <tbody>${shownList.map((o) => html`<tr>
        <td class="mono col-oid">${o.order_id}</td>
        <td class="mono">${multiDay && html`<span class="muted">${dayLabel(o.dt, false)} · </span>`}${hhmm(o.order_ts)}</td>
        <td class="num mono" title=${o.cancel_ts ? `Cancelled at ${hhmm(o.cancel_ts)}` : ''}>${o.mins == null ? '–' : o.mins < 1 ? '<1 min' : `${o.mins} min`}</td>
        ${showReason && html`<td>${cat === 'all' && html`<span class="col-tag" data-c=${o.cat}>${CAT_LABEL[o.cat]}</span> `}${reasonOf(o)}</td>`}
        ${showBy && html`<td class="muted col-oby">${BY[o.initiator] || '–'}</td>`}
      </tr>`)}</tbody>
    </table>
    ${list.length > FIRST_ORDERS && html`<button type="button" class="btn btn-ghost btn-sm col-more" onClick=${() => setAll(!all)}>${all ? `Show the latest ${FIRST_ORDERS} only` : `Show all ${n0(list.length)} orders`}</button>`}
    ${all && state.total > list.length && html`<p class="col-note">Showing the latest ${n0(list.length)} of ${n0(state.total)}. Narrow the date range to see the rest.</p>`}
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

// ---------- Métricas por categoria (a mesma regra nas caixas, nas lojas e nos vendors) ----------
// Em All, a contagem principal é "Paid cancelled" (tudo que foi pago e cancelado); No payment fica à parte
const CNT = { timeout: (x) => x.timeout, merchant: (x) => x.merchant, nopay: (x) => x.nopay, other: (x) => x.other, all: (x) => x.all - x.nopay };
const baseOf = (cat, x) => (cat === 'nopay' ? x.paid + x.nopay : x.paid); // No payment: pedidos feitos (pagos + nunca pagos)
const RATE_LABEL = { timeout: 'Timeout rate', merchant: 'Merchant rate', nopay: 'No payment rate', other: 'Other rate', all: 'Paid cancellation rate' };
const CNT_LABEL = { timeout: 'Timeout API', merchant: 'Merchant', nopay: 'No payment', other: 'Other', all: 'Paid cancelled' };
const VENDOR_TITLE = { timeout: 'Timeout API by POS vendor', merchant: 'Merchant cancellations by POS vendor', nopay: 'No payment by POS vendor', other: 'Other cancellations by POS vendor', all: 'Paid cancellations by POS vendor' };
const MIN_STORE = 20; const MIN_VENDOR = 200; // volume mínimo para a taxa não enganar
// Detratores: a contagem fica tão acima do que a taxa geral daria para aquele volume que não parece acaso
// (cauda de Poisson; com volume alto, aproximação normal). 'crit' = chance < 0,1% e taxa ≥ 2× a geral;
// 'warn' = chance < 1% e taxa ≥ 1,5× a geral.
const erfc = (x) => {
  const t = 1 / (1 + 0.5 * Math.abs(x));
  const r = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851973 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
};
const poissonTail = (k, lam) => { // P(X ≥ k)
  if (k <= 0) return 1;
  if (lam <= 0) return 0;
  if (lam > 50) return 0.5 * erfc((k - 0.5 - lam) / Math.sqrt(lam) / Math.SQRT2);
  let term = Math.exp(-lam); let cdf = term;
  for (let i = 1; i < k; i++) { term *= lam / i; cdf += term; }
  return Math.max(0, 1 - cdf);
};
const sevOf = (cnt, base, rate, ref) => {
  if (!ref || !base || rate == null || rate < 1.5 * ref) return null;
  const p = poissonTail(cnt, (base * ref) / 100);
  return p < 0.001 && rate >= 2 * ref ? 'crit' : p < 0.01 ? 'warn' : null;
};
const SevKey = ({ v, label }) => (v == null ? null : html`<span class="col-sevkey" title="Highlighted when the count is too far above what the overall rate predicts for that volume to be chance">vs overall ${label.toLowerCase()} ${r2(v)}: <span class="col-sev col-sev-crit">far above</span><span class="col-sev col-sev-warn">above</span></span>`);
// Taxas: na tabela de lojas, uma casa; nas caixas e na tabela de vendors (valores pequenos), duas
const r1 = (v) => (v == null ? '–' : v > 0 && v < 0.1 ? '<0.1%' : `${v.toFixed(1)}%`);
const r2 = (v) => (v == null ? '–' : `${v.toFixed(2)}%`);
const normName = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

// ---------- Motivos (segundo nível das categorias) ----------
// Em Other, os motivos ficam agrupados por quem cancelou
const GRP_LABEL = { 0: 'Not recorded', 1: 'Customer', 3: 'Customer service', 4: 'System' };
const reasonText = (code) => REASON[code] || (code === -1 ? 'No cancel code' : `Cancel code ${code}`);
const toReason = (a) => ({ cat: a[0], grp: Number(a[1]) || 0, code: Number(a[2]), cnt: a[3] || 0, shops: a[4] || 0, key: `${a[0]}:${Number(a[1]) || 0}:${Number(a[2])}`, label: reasonText(Number(a[2])) });
const parseReason = (k) => { const m = /^(timeout|merchant|nopay|other):(\d+):(-?\d+)$/.exec(k || ''); return m ? { cat: m[1], grp: Number(m[2]), code: Number(m[3]), key: k, label: reasonText(Number(m[3])) } : null; };
const TOP_REASONS = 6; const TOP_PER_GROUP = 3;

// ---------- Painel ----------
const COL_ORDER = ['paid', 'cnt', 'timeout', 'merchant', 'other', 'nopay', 'rate'];
const COL_TIP = {
  paid: 'Orders paid through the API in the period', timeout: 'Not accepted before timeout, or no heartbeat from the order device',
  merchant: 'Cancelled by the merchant', other: 'Paid orders cancelled for other reasons', nopay: 'Order was never paid',
};
const VCOLS = [{ key: 'withCnt' }, { key: 'cnt' }, { key: 'base' }, { key: 'rate' }];
const PAGE = 100;
const BY_LABEL = { merchant: 'Merchant ID or name', brand: 'Brand ID or name', vendor: 'POS vendor app ID or name' };
const BY_HINT = { merchant: 'Merchant ID or part of the name', brand: 'Brand ID or part of the name', vendor: 'Integration app ID or vendor name' };
const BY_NOUN = { merchant: 'merchant', brand: 'brand', vendor: 'POS vendor app' };
const BY_MODES = { merchant: 'Merchant', brand: 'Brand', vendor: 'POS vendor' };
const defaultSort = (cat) => (cat === 'all' ? { key: 'cnt', dir: -1 } : { key: 'rate', dir: -1 });
const plural = (n, one, many) => `${n0(n)} ${n === 1 ? one : many}`;

// A visão fica no endereço (#/cancel?cat=…&from=…), para reabrir ou mandar o link
const readHash = () => Object.fromEntries(new URLSearchParams((location.hash.split('?')[1] || '')));
const writeHash = (p) => {
  const qs = new URLSearchParams(Object.entries(p).filter(([, v]) => v)).toString();
  const next = `#/cancel${qs ? `?${qs}` : ''}`;
  if (/^#\/cancel/.test(location.hash) && location.hash !== next) history.replaceState(null, '', next);
};

// Cabeçalho ordenável (mesmo comportamento nas duas tabelas)
const SortTh = ({ col, sort, onSort, label, tip }) => html`<th class="num" data-k=${col.key} aria-sort=${sort.key === col.key ? (sort.dir < 0 ? 'descending' : 'ascending') : 'none'}>
  <button type="button" class="col-sort" title=${tip || ''} onClick=${() => onSort(col.key)}>${label}${sort.key === col.key && html`<${Icon} n="down" s=${13} cls=${sort.dir > 0 ? 'up' : ''} />`}</button></th>`;
// Ordenação: pela taxa, os de pouco volume (sem taxa) vêm depois, em bloco próprio, pela contagem
const sortRows = (list, sort, tie) => list.sort((a, b) => {
  if (sort.key === 'rate' && a.low !== b.low) return a.low ? 1 : -1;
  if (sort.key === 'rate' && a.low && b.low) return b.cnt - a.cnt || tie(a, b);
  return ((a[sort.key] ?? -1) - (b[sort.key] ?? -1)) * sort.dir || tie(a, b);
});
// Métricas de um conjunto de lojas (para as caixas e para comparar com o período anterior)
const metrics = (stores, paid, shops) => {
  const sum = (f) => stores.reduce((a, x) => a + f(x), 0);
  const m = { paid, shops, timeout: sum(CNT.timeout), merchant: sum(CNT.merchant), nopay: sum(CNT.nopay), other: sum(CNT.other) };
  m.all = m.timeout + m.merchant + m.other + m.nopay;
  m.stores = Object.fromEntries(['timeout', 'merchant', 'nopay', 'other'].map((c) => [c, stores.filter((x) => CNT[c](x) > 0).length]));
  m.rate = { timeout: pct(m.timeout, paid), merchant: pct(m.merchant, paid), other: pct(m.other, paid), nopay: pct(m.nopay, paid + m.nopay) };
  return m;
};

// Tabela "Cancellations by reason": na categoria, os motivos mais comuns; em Other, agrupados por quem cancelou;
// em All, agrupados por categoria. Clicar num motivo filtra caixas, vendors e lojas.
function ReasonTable({ reasons, cat, reason, onPick, all, onToggleAll }) {
  const loading = reasons == null;
  const list0 = loading ? [] : reasons;
  const total = list0.reduce((a, r) => a + r.cnt, 0);
  const groupBy = cat === 'all' ? (r) => r.cat : cat === 'other' ? (r) => r.grp : null;
  const groupName = (g) => (cat === 'all' ? CAT_LABEL[g] : GRP_LABEL[g] || 'Not recorded');
  const groups = [];
  if (groupBy) {
    const m = new Map();
    for (const r of list0) { const g = groupBy(r); if (!m.has(g)) m.set(g, []); m.get(g).push(r); }
    const order = cat === 'all' ? CAT_KEYS.filter((k) => m.has(k)) : [...m.keys()].sort((x, y) => m.get(y).reduce((t, r) => t + r.cnt, 0) - m.get(x).reduce((t, r) => t + r.cnt, 0));
    for (const g of order) groups.push({ g, list: m.get(g), sum: m.get(g).reduce((t, r) => t + r.cnt, 0) });
  }
  // Mostra os principais; o motivo escolhido continua à vista mesmo fora deles
  const cut = (list, n) => (all ? list : list.filter((r, i) => i < n || (reason && reason.key === r.key)));
  const hidden = groupBy ? groups.reduce((a, x) => a + Math.max(0, x.list.length - TOP_PER_GROUP), 0) : Math.max(0, list0.length - TOP_REASONS);
  const shareHead = cat === 'all' ? 'Share of category' : cat === 'other' ? 'Share of group' : `Share of ${CAT_LABEL[cat]}`;
  const share = (n, base, on, suffix) => { const v = pct(n, base); return html`<td class="col-share"><span class="col-sbar" aria-hidden="true"><i class=${on ? 'on' : ''} style=${`width:${Math.max(0, Math.min(100, v || 0))}%`} /></span><span class="col-spct">${r1(v)}</span>${suffix && html`<span class="col-sof">${suffix}</span>`}</td>`; };
  const row = (r, base) => {
    const on = !!(reason && reason.key === r.key);
    // A linha inteira escolhe o motivo; o botão do nome continua para quem usa teclado
    return html`<tr class=${`col-rrow ${on ? 'on' : ''}`} onClick=${(e) => { if (!e.target.closest('button')) onPick(r); }}>
      <th scope="row"><button type="button" class="col-rbtn" aria-pressed=${on} onClick=${() => onPick(r)}>${r.label}</button></th>
      ${share(r.cnt, base, on)}
      <td class="num">${n0(r.cnt)}</td>
      <td class="num col-rshops">${n0(r.shops)}</td>
    </tr>`;
  };
  const skel = [0, 1, 2, 3].map(() => html`<tr class="col-rskel"><th scope="row"><span class="col-skel" /></th><td><span class="col-skel" /></td><td><span class="col-skel" /></td><td class="col-rshops"><span class="col-skel" /></td></tr>`);
  return html`<section class="col-card col-rcard" aria-busy=${loading}>
    <div class="col-card-h"><h3>${cat === 'all' ? 'Cancellations by reason' : `${CAT_LABEL[cat]} cancellations by reason`}</h3>
      <p class="small muted">${cat === 'other' ? 'Grouped by who cancelled. ' : cat === 'all' ? 'Grouped by category. ' : ''}Click a reason to filter the boxes, vendors and merchants below by it.</p></div>
    <div class="col-tablewrap"><table class=${`col-table col-rtable ${groupBy ? 'col-rgrouped' : ''}`}>
      <thead><tr><th>Reason</th><th class="col-share">${shareHead}</th><th class="num">Cancellations</th><th class="num col-rshops">Merchants affected</th></tr></thead>
      <tbody>${loading ? skel : groupBy
        ? groups.map((x) => html`<tr class="col-grprow"><th scope="rowgroup">${groupName(x.g)}</th>${share(x.sum, total, false, cat === 'all' ? 'of all' : 'of Other')}<td class="num">${n0(x.sum)}</td><td class="col-rshops" /></tr>
          ${cut(x.list, TOP_PER_GROUP).map((r) => row(r, x.sum))}`)
        : cut(list0, TOP_REASONS).map((r) => row(r, total))}</tbody>
    </table></div>
    ${!loading && hidden > 0 && html`<button type="button" class="btn btn-ghost btn-sm col-more" onClick=${onToggleAll}>${all ? 'Show fewer reasons' : `Show all reasons (${n0(hidden)} more)`}</button>`}
  </section>`;
}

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
  const [prev, setPrev] = useState(null); // mesmo filtro no período anterior de mesmo tamanho
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [sort, setSort] = useState(defaultSort(CAT_KEYS.includes(h0.cat) ? h0.cat : 'timeout'));
  const [vsort, setVsort] = useState({ key: 'rate', dir: -1 });
  const [openId, setOpenId] = useState(null);
  const [vendor, setVendor] = useState(null);
  const [allVendors, setAllVendors] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [hb, setHb] = useState(null); // timeouts por falta de sinal (5046) no escopo
  const [reason, setReason] = useState(() => parseReason(h0.reason)); // motivo escolhido (segundo nível)
  const [reasons, setReasons] = useState(null); // motivos da categoria no período | 'off' se o banco ainda não tem a função
  const [reasonStores, setReasonStores] = useState(null); // Map loja → cancelamentos do motivo
  const [allReasons, setAllReasons] = useState(false);
  const pendingVendor = useRef(h0.vendor || null);
  const seq = useRef(0);
  const qRef = useRef(null);

  const max = meta?.to || yesterday();
  const min = meta?.from || isoAdd(max, -30);
  const defRange = (m) => ({ from: isoAdd(m.to, -6) < m.from ? m.from : isoAdd(m.to, -6), to: m.to });
  const prevRange = (p) => { const n = daysIn(p); const to = isoAdd(p.from, -1); return { from: isoAdd(to, -(n - 1)), to }; };
  const toRes = (data) => ({ shops: data?.shops || 0, paid: data?.paid || 0, stores: (data?.stores || []).map(toStore), vendors: (data?.vendors || []).map(toVendor) });

  const rpc = async (p) => {
    const call = () => db(() => sb.rpc('col_stores', { p_from: p.from, p_to: p.to, p_by: p.by, p_q: p.q || null }));
    let r = await call();
    // Banco "frio" (primeira consulta depois de um tempo parado) pode passar do limite de tempo: tenta mais uma vez
    if (r.error && /statement timeout/i.test(r.error.message || '')) r = await call();
    return r;
  };
  const run = async (p) => {
    const my = ++seq.current; // só a busca mais recente vale
    setBusy(true); setErr(null); setShown(PAGE);
    const { data, error } = await rpc(p);
    if (my !== seq.current) return;
    setBusy(false);
    if (error) {
      // Volta o período e o modo ao que está na tela, para os números e os filtros não divergirem
      if (applied) { setRange({ from: applied.from, to: applied.to }); setBy(applied.by); }
      setErr({ msg: setupMsg(error), retry: p });
      return;
    }
    const r = toRes(data);
    setApplied(p); setRes(r); setPrev(null);
    const pv = pendingVendor.current; pendingVendor.current = null;
    setVendor(pv && r.vendors.some((v) => v.vendor === pv) ? pv : null);
    setOpenId((id) => (r.stores.some((x) => x.id === id) ? id : null));
    // Período anterior de mesmo tamanho, se ainda estiver na janela de dados
    const pr = prevRange(p);
    if (meta && pr.from >= meta.from) {
      const { data: d2, error: e2 } = await rpc({ ...p, ...pr });
      if (my === seq.current && !e2) setPrev({ ...toRes(d2), range: pr });
    }
  };

  // Primeira carga: situação da sincronização
  useEffect(() => {
    if (u.cloud !== 'in' && u.cloud !== 'syncing') return;
    if (meta !== undefined) return;
    (async () => {
      const { data, error } = await db(() => sb.from('col_sync').select('data, updated_at').maybeSingle());
      if (error) { setMeta(null); setErr({ msg: setupMsg(error) }); return; }
      setMeta(data ? { ...data.data, syncedAt: data.data?.syncedAt || data.updated_at } : null); // a hora da carga de dados, não a da lista de vendors
    })();
  }, [u.cloud]);
  // Com a sincronização em mãos, a primeira busca: a visão do endereço ou os últimos 7 dias
  useEffect(() => {
    if (!meta || applied) return;
    const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && d >= meta.from && d <= meta.to;
    const r = ok(h0.from) && ok(h0.to) && h0.from <= h0.to ? { from: h0.from, to: h0.to } : defRange(meta);
    setRange(r);
    run({ by, q: q.trim(), ...r });
  }, [meta]);

  // Período, modo de busca e texto se aplicam sozinhos (o texto espera a pessoa parar de digitar)
  const changeRange = (r) => { setRange(r); run({ by, q: q.trim(), ...r }); };
  const changeBy = (b) => { setBy(b); if (q.trim() && range.from) run({ by: b, q: q.trim(), ...range }); };
  useEffect(() => {
    if (!applied || (applied.q || '') === q.trim()) return undefined;
    const t = setTimeout(() => run({ by, q: q.trim(), ...range }), 450);
    return () => clearTimeout(t);
  }, [q]);
  const search = (e) => { e && e.preventDefault(); if (range.from) run({ by, q: q.trim(), ...range }); };
  // Trocar de categoria mantém a loja aberta (o detalhe se refaz para a nova categoria)
  const changeCat = (c, keepReason) => {
    setCat(c); setSort(defaultSort(c)); if (!openId) setShown(PAGE);
    if (!keepReason) setReason(null);
    setAllReasons(false);
  };
  // Escolher um motivo leva para a categoria dele (em All, por exemplo) e filtra o resto da aba
  const pickReason = (r) => {
    if (reason && reason.key === r.key) { setReason(null); return; }
    if (cat !== r.cat) changeCat(r.cat, true);
    setReason({ cat: r.cat, grp: r.grp, code: r.code, key: r.key, label: r.label });
    setShown(PAGE);
  };
  const reset = () => {
    if (!meta) return;
    const r = defRange(meta);
    setBy('merchant'); setQ(''); setRange(r); changeCat('timeout'); setVendor(null);
    setVsort({ key: 'rate', dir: -1 }); setAllVendors(false); setOpenId(null); setReason(null);
    run({ by: 'merchant', q: '', ...r });
    setTimeout(() => qRef.current?.focus(), 0);
  };

  useEffect(() => { if (applied) writeHash({ cat: cat === 'timeout' ? '' : cat, reason: reason?.key, from: applied.from, to: applied.to, by: applied.q ? applied.by : '', q: applied.q, vendor }); }, [applied, cat, vendor, reason]);

  // Motivos da categoria no período (tabela "Cancellations by reason")
  useEffect(() => {
    if (!applied) return undefined;
    let live = true; setReasons((r) => (r === 'off' ? r : null));
    db(() => sb.rpc('col_reasons_summary', { p_from: applied.from, p_to: applied.to, p_by: applied.by, p_q: applied.q || null, p_cat: cat }))
      .then(({ data, error }) => {
        if (!live) return;
        if (error) { setReasons(/PGRST202|does not exist|schema cache/i.test(`${error.code} ${error.message}`) ? 'off' : []); return; }
        setReasons((data || []).map(toReason));
      });
    return () => { live = false; };
  }, [applied, cat]);
  // Lojas do motivo escolhido
  useEffect(() => {
    if (!applied || !reason) { setReasonStores(null); return undefined; }
    let live = true; setReasonStores(null);
    db(() => sb.rpc('col_reason_stores', { p_from: applied.from, p_to: applied.to, p_by: applied.by, p_q: applied.q || null, p_cat: reason.cat, p_grp: reason.grp, p_code: reason.code }))
      .then(({ data, error }) => { if (live) setReasonStores(error ? new Map() : new Map((data || []).map(([id, n]) => [id, n]))); });
    return () => { live = false; };
  }, [applied, reason && reason.key]);
  // Contagem de uma loja: a do motivo escolhido ou a da categoria
  const cntOf = (x) => (reason ? (reasonStores ? reasonStores.get(x.id) || 0 : 0) : CNT[cat](x));

  const pool = useMemo(() => (res ? res.stores.filter((x) => !vendor || x.vendor === vendor) : []), [res, vendor]);
  // POS vendors com integração de pedido + menu (lista do KM, guardada na sincronização): por app ID ou, sem ele, pelo nome
  const menuOf = useMemo(() => {
    const list = Array.isArray(meta?.menuVendors) ? meta.menuVendors : [];
    const ids = new Set(list.filter((v) => v.a).map((v) => String(v.a)));
    const names = new Set(list.map((v) => normName(v.n)).filter(Boolean));
    return (x) => (x.appId && ids.has(String(x.appId))) || names.has(normName(x.vendor));
  }, [meta]);

  const rows = useMemo(() => {
    const list = pool.filter((x) => (cat === 'all' && !reason ? x.all > 0 : cntOf(x) > 0)).map((x) => {
      const cnt = cntOf(x); const base = baseOf(cat, x);
      return {
        ...x, cnt, base,
        gap: cat !== 'nopay' && x.paid === 0 && cnt > 0, // cancelado pago sem pedido pago na tabela da API
        low: base < MIN_STORE,
        rate: base >= MIN_STORE ? pct(cnt, base) : null,
        trate: x.paid >= MIN_STORE ? pct(x.timeout, x.paid) : null,
      };
    });
    return sortRows(list, sort, (a, b) => b.cnt - a.cnt || a.id - b.id);
  }, [pool, cat, sort, reason, reasonStores]);
  // Ao trocar de categoria, a loja aberta continua aberta e à vista; se ela não tem pedidos na categoria, fecha
  useEffect(() => {
    if (!openId) return;
    const i = rows.findIndex((x) => x.id === openId);
    if (i < 0) { setOpenId(null); return; }
    if (i >= shown) setShown(Math.ceil((i + 1) / PAGE) * PAGE);
    setTimeout(() => document.querySelector(`.col-srow[data-id="${openId}"]`)?.scrollIntoView({ block: 'center' }), 50);
  }, [cat]);
  useEffect(() => { if (openId && !rows.some((x) => x.id === openId)) setOpenId(null); }, [rows]);

  const kpi = useMemo(() => {
    if (!res) return null;
    const v = vendor && res.vendors.find((x) => x.vendor === vendor);
    return metrics(pool, v ? v.paid : res.paid, v ? v.shops : res.shops);
  }, [res, pool, vendor]);
  // Taxa geral de referência para marcar detratores: nas lojas, a mesma das caixas; nos vendors, a de todo o escopo
  const benchOf = (stores, paid) => {
    if (reason && !reasonStores) return null;
    let n = 0; let np = 0;
    for (const x of stores) { n += cntOf(x); np += x.nopay; }
    const base = cat === 'nopay' ? paid + np : paid;
    return base ? pct(n, base) : null;
  };
  const bench = useMemo(() => (kpi ? benchOf(pool, kpi.paid) : null), [kpi, pool, cat, reason, reasonStores]);
  const vbench = useMemo(() => (res ? benchOf(res.stores, res.paid) : null), [res, cat, reason, reasonStores]);
  const pkpi = useMemo(() => {
    if (!prev) return null;
    const pp = prev.stores.filter((x) => !vendor || x.vendor === vendor);
    const v = vendor && prev.vendors.find((x) => x.vendor === vendor);
    return { ...metrics(pp, v ? v.paid : prev.paid, v ? v.shops : prev.shops), range: prev.range };
  }, [prev, vendor]);

  // Quantos timeouts foram por falta de sinal do aparelho de pedidos (5046), no mesmo escopo das caixas
  useEffect(() => {
    if (!res || !applied) return undefined;
    let live = true; setHb(null);
    const ids = pool.filter((x) => x.timeout > 0).map((x) => x.id);
    const scoped = !!(applied.q || vendor);
    if (scoped && !ids.length) { setHb(0); return undefined; }
    const count = (chunk) => {
      let qy = sb.from('col_orders').select('order_id', { count: 'exact', head: true })
        .eq('code', HEARTBEAT).eq('paid', true).gte('dt', applied.from).lte('dt', applied.to);
      if (chunk) qy = qy.in('shop_id', chunk);
      return db(() => qy).then(({ count: c, error }) => (error ? null : c || 0));
    };
    // Em lotes de 300 lojas, para o endereço da consulta não ficar grande demais
    const chunks = scoped ? Array.from({ length: Math.ceil(ids.length / 300) }, (_, i) => ids.slice(i * 300, (i + 1) * 300)) : [null];
    Promise.all(chunks.map(count)).then((cs) => { if (live && cs.every((c) => c != null)) setHb(cs.reduce((a, c) => a + c, 0)); });
    return () => { live = false; };
  }, [res, vendor]);

  // Tabela de vendors da categoria escolhida: contagens das lojas, total de lojas e pedidos pagos de cada vendor
  const vendors = useMemo(() => {
    if (!res) return [];
    const agg = new Map();
    for (const x of res.stores) {
      const c = cntOf(x); if (!c) continue;
      const g = agg.get(x.vendor) || { cnt: 0, withCnt: 0, nopay: 0 };
      g.cnt += c; g.withCnt += 1; g.nopay += x.nopay; agg.set(x.vendor, g);
    }
    return sortRows(res.vendors.filter((v) => agg.has(v.vendor)).map((v) => {
      const g = agg.get(v.vendor); const base = cat === 'nopay' ? v.paid + g.nopay : v.paid;
      return { ...v, cnt: g.cnt, withCnt: g.withCnt, base, gap: cat !== 'nopay' && v.paid === 0, low: base < MIN_VENDOR, rate: base >= MIN_VENDOR ? pct(g.cnt, base) : null };
    }), vsort, (a, b) => b.cnt - a.cnt || String(a.vendor).localeCompare(String(b.vendor)));
  }, [res, vsort, cat, reason, reasonStores]);

  const toggleSort = (setter) => (key) => setter((s) => (s.key === key ? { key, dir: -s.dir } : { key, dir: -1 }));
  // Colunas: a da categoria escolhida vira a contagem principal; Other aparece em todas; a taxa é a da categoria
  const cols = COL_ORDER.filter((k) => k !== cat).map((k) => ({
    key: k,
    label: k === 'paid' ? 'Paid API orders' : k === 'cnt' ? (reason ? 'This reason' : CNT_LABEL[cat]) : k === 'rate' ? (reason ? 'Reason rate' : RATE_LABEL[cat]) : CNT_LABEL[k],
    tip: k === 'rate' ? `${RATE_LABEL[cat]}: see How it's counted` : COL_TIP[k] || '',
  }));
  const timeoutCell = (x, n) => {
    if (!n) return html`<span class="col-zero">0</span>`;
    return html`<span class="col-red">${n0(n)}</span>`;
  };
  const rateCell = (x, base, minN, ref) => {
    if (x.gap) return html`<span class="col-gap" title="Paid cancellations found, but no paid API orders in the API table for this period">data gap</span>`;
    if (x.low) return html`<span class="col-zero" title=${`Fewer than ${minN} orders in the base: not ranked by rate`}>${n0(x.cnt)} of ${n0(base)}</span>`;
    const txt = minN === MIN_VENDOR ? r2(x.rate) : r1(x.rate);
    const sv = sevOf(x.cnt, base, x.rate, ref);
    if (!sv) return txt;
    const exp = (base * ref) / 100;
    const tip = `${n0(x.cnt)} cancellations where ${exp < 0.1 ? 'less than 0.1' : `about ${exp < 10 ? exp.toFixed(1) : n0(Math.round(exp))}`} would be expected at the overall rate (${r2(ref)}): ${sv === 'crit' ? 'far above it' : 'above it'}`;
    return html`<span class=${`col-sev col-sev-${sv}`} title=${tip}>${txt}<span class="sr-only">, ${sv === 'crit' ? 'far above' : 'above'} the overall rate</span></span>`;
  };
  const cell = (x, k) => {
    if (k === 'rate') return rateCell(x, x.base, MIN_STORE, bench);
    if (k === 'paid') return n0(x.paid);
    if (k === 'cnt') return cat === 'timeout' ? timeoutCell(x, x.cnt) : n0(x.cnt);
    if (k === 'timeout') return timeoutCell(x, x.timeout);
    return x[k] ? n0(x[k]) : html`<span class="col-zero">0</span>`;
  };
  const vlabel = (k) => (k === 'withCnt' ? 'Merchants with it' : k === 'cnt' ? (reason ? 'This reason' : CNT_LABEL[cat]) : k === 'rate' ? (reason ? 'Reason rate' : RATE_LABEL[cat]) : cat === 'nopay' ? 'Orders placed' : 'Paid API orders');
  const noMatch = !!(applied?.q && res && !res.shops);
  const scopeLabel = applied && (applied.q ? `${BY_NOUN[applied.by]} “${applied.q}”` : 'all API merchants');
  const filtersChanged = applied && (applied.by !== 'merchant' || applied.q || cat !== 'timeout' || vendor || (meta && (applied.from !== defRange(meta).from || applied.to !== defRange(meta).to)));
  const firstLow = sort.key === 'rate' && sort.dir < 0 ? rows.findIndex((x) => x.low) : -1;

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

  // Variação contra o período anterior de mesmo tamanho
  const delta = (now, before, isRate, upIsGood) => {
    if (!pkpi || now == null || before == null) return null;
    const lbl = `vs ${rangeLabel(pkpi.range)}`;
    const rel = before ? (now - before) / before : now ? 1 : 0;
    const tone = Math.abs(rel) < 0.05 ? null : (rel > 0) === !!upIsGood ? 'better' : 'worse';
    if (isRate) { const d = now - before; return { tone, text: `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(2)} pp ${lbl}` }; }
    if (!before) return now ? { tone, text: `new ${lbl}` } : null;
    const d = rel * 100;
    return { tone, text: `${d >= 0 ? '+' : '−'}${Math.abs(d) < 10 ? Math.abs(d).toFixed(1) : Math.round(Math.abs(d))}% ${lbl}` };
  };
  // Caixas de números: cada categoria mostra só as suas; All mostra todas (contagens numa linha, taxas embaixo)
  const kpiBoxes = () => {
    const k = kpi; const p = pkpi || {};
    const stores = (n) => `In ${plural(n, 'merchant', 'merchants')}`;
    const B = {
      api: { label: 'API Orders', value: n0(k.paid), note: `Paid orders received by API in ${plural(k.shops, 'merchant', 'merchants')}`, delta: delta(k.paid, p.paid, false, true) },
      timeout: { label: 'Timeout Cancelled Orders', value: n0(k.timeout), red: k.timeout > 0, note: `${stores(k.stores.timeout)}${hb == null ? ' · counting no heartbeat…' : hb ? ` · ${n0(hb)} with no heartbeat` : ''}`, delta: delta(k.timeout, p.timeout) },
      merchant: { label: 'Merchant Cancelled Orders', value: n0(k.merchant), note: stores(k.stores.merchant), delta: delta(k.merchant, p.merchant) },
      nopay: { label: 'No Payment Cancelled Orders', value: n0(k.nopay), note: `${stores(k.stores.nopay)} · never paid, so the merchant never got them`, delta: delta(k.nopay, p.nopay) },
      other: { label: 'Other Cancelled Orders', value: n0(k.other), note: stores(k.stores.other), delta: delta(k.other, p.other) },
      timeoutRate: { label: 'Timeout Cancellation Rate', value: r2(k.rate.timeout), note: 'Paid orders cancelled by timeout ÷ paid API orders', delta: delta(k.rate.timeout, p.rate?.timeout, true) },
      merchantRate: { label: 'Merchant Cancellation Rate', value: r2(k.rate.merchant), note: 'Paid orders cancelled by the merchant ÷ paid API orders', delta: delta(k.rate.merchant, p.rate?.merchant, true) },
      nopayRate: { label: 'No Payment Cancellation Rate', value: r2(k.rate.nopay), note: 'Never-paid orders ÷ orders placed (paid + never paid)', delta: delta(k.rate.nopay, p.rate?.nopay, true) },
      otherRate: { label: 'Other Cancellation Rate', value: r2(k.rate.other), note: 'Paid orders cancelled for other reasons ÷ paid API orders', delta: delta(k.rate.other, p.rate?.other, true) },
    };
    if (reason) {
      const n = reasonStores ? pool.reduce((a, x) => a + (reasonStores.get(x.id) || 0), 0) : null;
      const base = cat === 'nopay' ? k.paid + k.nopay : k.paid;
      const hit = reasonStores ? pool.filter((x) => reasonStores.get(x.id)).length : 0;
      const of = cat === 'nopay' ? 'orders placed (paid + never paid)' : 'paid API orders';
      return [
        { ...B.api, id: 'api' },
        { id: 'reason', label: `${CAT_LABEL[cat]} · ${reason.label}`, value: n == null ? '…' : n0(n), red: cat === 'timeout' && n > 0, note: `${stores(hit)} · ${p1(pct(n || 0, k[cat]))} of ${CAT_LABEL[cat]} cancellations` },
        { id: 'reasonRate', label: 'Reason Cancellation Rate', value: n == null ? '…' : r2(pct(n, base)), note: `Cancellations with this reason ÷ ${of}` },
      ];
    }
    const pick = {
      timeout: ['api', 'timeout', 'timeoutRate'], merchant: ['api', 'merchant', 'merchantRate'],
      nopay: ['api', 'nopay', 'nopayRate'], other: ['api', 'other', 'otherRate'],
      all: ['api', 'timeout', 'merchant', 'nopay', 'other', 'timeoutRate', 'merchantRate', 'nopayRate', 'otherRate'],
    }[cat];
    return pick.map((id) => ({ ...B[id], id }));
  };

  const emptyMsg = () => {
    if (reason && !reasonStores) return 'Loading the merchants for this reason…';
    const what = `No ${cat === 'all' ? '' : `${CAT_LABEL[cat]} `}cancellations`;
    const where = [vendor && `at ${vendor} merchants`, applied.q && `for “${applied.q}”`].filter(Boolean).join(' ');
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

  const totalShown = cat === 'all'
    ? `${plural(kpi ? kpi.all - kpi.nopay : 0, 'paid cancellation', 'paid cancellations')} + ${n0(kpi ? kpi.nopay : 0)} never paid`
    : plural(rows.reduce((a, x) => a + x.cnt, 0), 'cancellation', 'cancellations');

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
          <input class="col-input" ref=${qRef} value=${q} onInput=${(e) => setQ(e.target.value)} placeholder=${BY_HINT[by]} />
          ${q && html`<button type="button" class="col-q-x" aria-label="Clear search" onClick=${() => setQ('')}><${Icon} n="x" s=${14} /></button>`}
        </div>
      </label>
      <div class="col-f"><span>Date range</span><${DateRange} value=${range} onChange=${changeRange} min=${min} max=${max} /></div>
      <button class="btn col-go" type="submit" disabled=${busy || !range.from}><${Icon} n="search" s=${15} />${busy ? 'Updating…' : 'Search'}</button>
      <div class="col-f col-f-cat"><span>Cancellation category</span>
        <div class="col-cat-row">
          <div class="seg col-seg" role="radiogroup" aria-label="Cancellation category" onKeyDown=${segKey}>
            ${CATS.map((c) => html`<button type="button" role="radio" aria-checked=${cat === c.value} tabindex=${cat === c.value ? 0 : -1} class=${cat === c.value ? 'on' : ''} data-c=${c.value} onClick=${() => changeCat(c.value)}>${c.label}</button>`)}
          </div>
          ${reason && html`<span class="chip col-rchip">${reason.label}<button type="button" class="chip-x" aria-label=${`Remove the reason filter ${reason.label}`} onClick=${() => setReason(null)}><${Icon} n="x" s=${12} /></button></span>`}
          <details class="col-defs">
            <summary>How it's counted</summary>
            <dl>${DEFS.map(([t, d]) => html`<dt>${t}</dt><dd>${d}</dd>`)}</dl>
          </details>
        </div>
      </div>
      <p class="col-fresh">
        ${meta && html`${n0(meta.shops)} API merchants (Cooperating or Paused) · data through ${dayLabel(meta.to)} · synced ${ago(meta.syncedAt)}`}
        ${filtersChanged && html` · <button type="button" class="col-link col-reset" onClick=${reset}>Reset filters</button>`}
      </p>
    </form>

    ${err && html`<${Problem} what=${applied ? `Could not update the cancellations. Still showing ${rangeLabel(applied)}.` : 'Could not load the cancellations.'} detail=${err.msg} onRetry=${err.retry ? () => run(err.retry) : null} />`}

    ${!res ? html`<div class="col-kpis col-kpis-cat" aria-busy="true">${[0, 1, 2].map(() => html`<div class="col-kpi col-skel-kpi" />`)}</div>`
    : noMatch ? html`<section class="col-card col-nomatch">
        <p><b>No ${BY_NOUN[applied.by]} matches “${applied.q}”.</b> Check the ID or name, or search it another way:</p>
        <div class="col-nomatch-actions">${Object.keys(BY_MODES).filter((k) => k !== applied.by).map((k) => html`<button type="button" class="btn btn-sm" onClick=${() => { setBy(k); run({ ...applied, by: k }); }}>Search “${applied.q}” as ${BY_MODES[k]}</button>`)}</div>
      </section>`
    : html`
    <div class="col-summary">
    <p class="col-scope" aria-live="polite">Showing <b>${rangeLabel(applied)}</b> · ${scopeLabel}${busy ? ' · updating…' : ''}</p>
    <div class=${`col-kpis ${cat === 'all' ? 'col-kpis-all' : 'col-kpis-cat'} ${busy ? 'is-busy' : ''}`}>
      ${kpiBoxes().map((b) => { const worse = b.id !== 'api' && b.delta?.tone === 'worse'; return html`<div class=${`col-kpi ${worse ? 'is-worse' : ''}`} data-id=${b.id} data-c=${b.red ? 'timeout' : null}><span>${b.label}</span><b>${b.value}</b><small>${b.note}</small>${b.delta && html`<small class=${`col-delta ${b.delta.tone ? `is-${b.delta.tone}` : ''}`}>${b.delta.text}${b.delta.tone && html`<span class="sr-only">, ${b.delta.tone}</span>`}</small>`}</div>`; })}
    </div>
    </div>

    <div class="col-drivers">
    ${reasons !== 'off' && !(Array.isArray(reasons) && !reasons.length) && html`<${ReasonTable} reasons=${reasons} cat=${cat} reason=${reason} onPick=${pickReason} all=${allReasons} onToggleAll=${() => setAllReasons(!allReasons)} />`}

    ${vendors.length > 0 && html`<section class="col-card">
      <div class="col-card-h"><h3>${reason ? `“${reason.label}” by POS vendor` : VENDOR_TITLE[cat]}</h3><p class="small muted col-subrow"><span>Click a vendor to see only its merchants.</span><${SevKey} v=${vbench} label=${reason ? 'reason rate' : RATE_LABEL[cat]} /></p></div>
      <div class="col-tablewrap"><table class="col-table col-vtable">
        <thead><tr><th>POS vendor</th>${VCOLS.map((c) => html`<${SortTh} col=${c} sort=${vsort} onSort=${toggleSort(setVsort)} label=${vlabel(c.key)} />`)}</tr></thead>
        <tbody>${(allVendors ? vendors : vendors.slice(0, 6)).map((v) => html`<tr class=${vendor === v.vendor ? 'on' : ''}>
          <th scope="row"><button type="button" class="col-link" aria-pressed=${vendor === v.vendor} onClick=${() => { setVendor(vendor === v.vendor ? null : v.vendor); setShown(PAGE); }}>${v.vendor}</button></th>
          <td class="num" data-k="withCnt">${n0(v.withCnt)} <span class="muted">of ${n0(v.shops)}</span></td>
          <td class="num" data-k="cnt">${cat === 'timeout' ? html`<span class="col-red">${n0(v.cnt)}</span>` : n0(v.cnt)}</td>
          <td class="num" data-k="base">${n0(v.base)}</td>
          <td class="num" data-k="rate">${rateCell(v, v.base, MIN_VENDOR, vbench)}</td>
        </tr>`)}</tbody>
      </table></div>
      ${vendors.length > 6 && html`<button type="button" class="btn btn-ghost btn-sm col-more" onClick=${() => setAllVendors(!allVendors)}>${allVendors ? 'Show fewer vendors' : `Show all ${vendors.length} vendors`}</button>`}
    </section>`}
    </div>

    <section class="col-card col-scard">
      <div class="col-card-h col-card-row">
        <h3>${reason ? `“${reason.label}” cancellations by merchant` : `${cat === 'all' ? 'Cancelled orders' : `${CAT_LABEL[cat]} cancellations`} by merchant`}</h3>
        ${vendor && html`<span class="chip">${vendor}<button type="button" class="chip-x" aria-label=${`Remove the ${vendor} filter`} onClick=${() => setVendor(null)}><${Icon} n="x" s=${12} /></button></span>`}
        <span class="grow" />
        <${SevKey} v=${bench} label=${reason ? 'reason rate' : RATE_LABEL[cat]} />
        <span class="small muted" aria-live="polite">${rangeLabel(applied)} · ${totalShown} · ${plural(rows.length, 'merchant', 'merchants')}</span>
      </div>
      ${!rows.length ? html`<p class="col-note">${emptyMsg()}</p>` : html`
      <div class="col-tablewrap col-stablewrap"><table class=${`col-table col-stable ${busy ? 'is-busy' : ''}`}>
        <thead><tr>
          <th class="col-x"><span class="sr-only">Orders</span></th>
          <th data-k="id">Merchant ID</th><th>Merchant</th>
          ${cols.map((c) => html`<${SortTh} col=${c} sort=${sort} onSort=${toggleSort(setSort)} label=${c.label} tip=${c.tip} />`)}
        </tr></thead>
        <tbody>${rows.slice(0, shown).map((x, i) => { const open = openId === x.id; const toggle = () => setOpenId(open ? null : x.id); return html`
          ${i === firstLow && html`<tr class="col-divrow"><td colspan=${3 + cols.length}>Low volume: fewer than ${MIN_STORE} orders in the base, so no rate. Ordered by count.</td></tr>`}
          <tr class=${`col-srow ${open ? 'open' : ''}`} data-id=${x.id} onClick=${(e) => { if (!e.target.closest('button') && !window.getSelection()?.toString()) toggle(); }}>
            <td class="col-x"><button type="button" class="btn btn-icon btn-xs" aria-expanded=${open} aria-label=${`${open ? 'Hide' : 'Show'} the cancelled orders of ${x.name}`} onClick=${toggle}><${Icon} n=${open ? 'down' : 'right'} s=${15} /></button></td>
            <td class="mono" data-k="id">${x.id}</td>
            <td class="col-store"><b>${x.name}</b><small>${[x.brand && (x.brandId ? `${x.brand} (${x.brandId})` : x.brand), x.city, x.vendor].filter(Boolean).join(' · ')}${x.appId ? html` <span class="col-app">app ${x.appName && x.appName !== x.vendor ? `${x.appName} ` : ''}#${x.appId}</span>` : ''}${x.status === 'Paused' ? html` <span class="col-paused">Paused</span>` : ''}${cat === 'merchant' && menuOf(x) ? html` <span class="col-menu" title="This merchant's POS vendor integrates orders and menu with Keeta, so item availability can be kept in sync from the POS">Menu sync</span>` : ''}</small></td>
            ${cols.map((c) => html`<td class=${`num ${c.key === 'cnt' ? 'col-strong' : ''}`} data-k=${c.key}>${cell(x, c.key)}</td>`)}
          </tr>
          ${open && html`<tr class="col-orow"><td colspan=${3 + cols.length}><${Orders} store=${x} range=${applied} cat=${cat} reason=${reason} /></td></tr>`}`; })}
        </tbody>
      </table></div>
      ${rows.length > shown && html`<button type="button" class="btn btn-ghost btn-sm col-more" onClick=${() => setShown(shown + PAGE)}>Show ${n0(Math.min(PAGE, rows.length - shown))} more of ${n0(rows.length - shown)} merchants</button>`}`}
    </section>`}
  </div>`;
}
