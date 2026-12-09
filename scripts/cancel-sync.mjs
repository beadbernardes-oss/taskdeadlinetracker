// Cancelled Order Lens: busca no Hive os pedidos cancelados das lojas integradas por API e envia ao Tracker.
// Recorte: lojas do Brasil com order_receiving_method = tag_api_order e status Cooperating ou Paused.
// Fontes (Hive, via skill keeta-data-query, só leitura):
//   lojas     mart_sailor_global.topic_supply_lead_wide_d (nome, marca, cidade, status) + aggr_shop_info_extend_d (modo de receber, PDV)
//   pedidos   mart_sailor_global.topic_ord_info_d_view (is_cancel = 1; o acesso é só a biz_type_id = 1 e region = BR)
//   pagos     mart_sailor_transaction.open_api_shop_detail_info (api_pay_order_volume, por loja e dia)
// O Hive tem um dia de atraso (D-1). Janela: últimos 31 dias. Dias recentes são buscados de novo até ficarem estáveis.
// Uso: node scripts/cancel-sync.mjs [--dry] [--days 3] [--shops]   (--dry não envia; --days limita a janela; --shops atualiza a lista de lojas mesmo sem dia novo)
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, appendFileSync, statSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir, tmpdir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SECRETS = join(ROOT, '.secrets');
const LOG = join(SECRETS, 'cancel-sync.log');
const STATE = join(SECRETS, 'col-state.json');
const ENDPOINT = 'https://bskbumrpbbyujlutlipa.supabase.co/functions/v1/col-ingest';
const WINDOW = 31;
const LIMIT = 20000; // máximo de linhas por consulta
const DRY = process.argv.includes('--dry');
const argDays = process.argv.includes('--days') ? Number(process.argv[process.argv.indexOf('--days') + 1]) : 0;
const PY = existsSync('C:\\Python313\\python.exe') ? 'C:\\Python313\\python.exe' : 'python';
const KDATA = join(homedir(), '.claude', 'tools', 'kdata_win.py');
const TMP = join(tmpdir(), 'tracker-col');
// O mtcli foi instalado de dentro do app do Claude, então mora na pasta virtual do app
// (AppData\Local\Packages\Claude_*\LocalCache\Roaming). A tarefa agendada roda fora do app e não vê essa pasta
// no lugar de sempre: aponta o APPDATA para lá quando o mtcli não está no APPDATA normal.
const MTCLI = (dir) => existsSync(join(dir || '', 'npm', 'node_modules', '@dp', 'mtcli', 'run-mtcli.js'));
function appData() {
  if (MTCLI(process.env.APPDATA)) return process.env.APPDATA;
  const base = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Packages');
  try {
    for (const d of readdirSync(base)) {
      const r = join(base, d, 'LocalCache', 'Roaming');
      if (/^Claude_/i.test(d) && MTCLI(r)) return r;
    }
  } catch { /* ok */ }
  return process.env.APPDATA;
}
const APPDATA = appData();
// As bibliotecas do Python (ex.: sqlglot) ficam no APPDATA normal: mantém o Python apontando para lá
const ENV = { ...process.env, APPDATA, ...(APPDATA !== process.env.APPDATA && !process.env.PYTHONUSERBASE ? { PYTHONUSERBASE: join(process.env.APPDATA || '', 'Python') } : {}) };
mkdirSync(TMP, { recursive: true });

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}\n`;
  process.stdout.write(line);
  try {
    if (existsSync(LOG) && statSync(LOG).size > 300_000) writeFileSync(LOG, '');
    appendFileSync(LOG, line);
  } catch { /* ok */ }
}

// ---------- Datas (Brasília) ----------
const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
const todayBR = () => fmt.format(new Date());
const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const key = (iso) => iso.replace(/-/g, ''); // 2026-12-07 -> 20261207

// ---------- Hive ----------
let seq = 0;
function kdata(args, timeout = 900_000) {
  return new Promise((resolve, reject) => {
    execFile(PY, [KDATA, '--json', ...args], { env: ENV, encoding: 'utf8', timeout, maxBuffer: 200 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      const out = stdout || '';
      const i = out.indexOf('{');
      if (i < 0) return reject(new Error(err ? err.message : 'kdata: sem resposta'));
      try { resolve(JSON.parse(out.slice(i))); } catch (e) { reject(new Error(`kdata: resposta inválida (${e.message})`)); }
    });
  });
}
const rowsOf = (j) => (Array.isArray(j?.data) ? j.data : Array.isArray(j?.data?.data) ? j.data.data : null);
const totalOf = (j) => Number(j?.total_num ?? j?.data?.totalNum ?? NaN);
async function hive(name, sql) {
  const file = join(TMP, `${name}-${process.pid}-${++seq}.sql`);
  writeFileSync(file, sql);
  for (let tryN = 1; ; tryN++) {
    try {
      let j = await kdata(['hive', 'run', file, '--limit', String(LIMIT)]);
      let rows = rowsOf(j);
      // A consulta pode terminar no servidor e só a leitura do resultado falhar: busca de novo pelo id
      if (!rows && j?.query_id && j?.error === 'query_failed') { j = await kdata(['hive', 'result', String(j.query_id), '--limit', String(LIMIT)]); rows = rowsOf(j); }
      if (!rows) {
        const why = j?.detail?.data?.tableAuthResult?.solution || j?.message || j?.error || 'erro';
        throw new Error(`${name}: ${String(why).replace(/<[^>]+>/g, '').slice(0, 300)}`);
      }
      const total = totalOf(j);
      if (rows.length >= LIMIT || (Number.isFinite(total) && total > rows.length)) throw new Error(`${name}: resultado cortado (${rows.length} de ${total}); divida a consulta`);
      return rows;
    } catch (e) {
      if (tryN >= 3 || /permiss|PERMISSION|cortado|权限|行级别/.test(e.message)) throw e;
      log(`aviso: ${e.message} — tentando de novo`);
      await new Promise((r) => setTimeout(r, 15_000 * tryN));
    }
  }
}
// Roda várias consultas ao mesmo tempo, sem passar de n
async function pool(tasks, n) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, async () => { while (i < tasks.length) { const k = i++; out[k] = await tasks[k](); } }));
  return out;
}

// Recorte de lojas, na foto mais recente das duas tabelas (o filtro de dt evita varrer todas as partições)
const universeCTE = (since) => `
lw_max AS (SELECT MAX(dt) AS mdt FROM mart_sailor_global.topic_supply_lead_wide_d WHERE region = 'BR' AND dt >= '${since}'),
lw AS (
  SELECT l.shop_id, MAX(l.shop_status_id) AS sid, MAX(NULLIF(TRIM(l.shop_name), '')) AS shop_name, MAX(l.brand_id) AS brand_id,
         MAX(NULLIF(TRIM(l.brand_name), '')) AS brand_name, MAX(NULLIF(TRIM(l.operation_city_name_en), '')) AS city
  FROM mart_sailor_global.topic_supply_lead_wide_d l JOIN lw_max m ON l.dt = m.mdt
  WHERE l.region = 'BR' AND l.dt >= '${since}' AND l.shop_id IS NOT NULL GROUP BY l.shop_id
),
ex_max AS (SELECT MAX(dt) AS mdt FROM mart_sailor_global.aggr_shop_info_extend_d WHERE region = 'BR' AND dt >= '${since}'),
ex AS (
  SELECT e.shop_id, MAX(e.order_receiving_method) AS orm, MAX(NULLIF(TRIM(e.api_service_provider), '')) AS vendor,
         MAX(e.api_service_provider_id) AS vendor_id
  FROM mart_sailor_global.aggr_shop_info_extend_d e JOIN ex_max m ON e.dt = m.mdt
  WHERE e.region = 'BR' AND e.dt >= '${since}' GROUP BY e.shop_id
),
u AS (
  SELECT ex.shop_id, lw.shop_name, COALESCE(lw.brand_id, 0) AS brand_id, lw.brand_name, lw.city,
         CASE lw.sid WHEN 3 THEN 'Cooperating' ELSE 'Paused' END AS status, ex.vendor, ex.vendor_id
  FROM ex JOIN lw ON ex.shop_id = lw.shop_id
  WHERE ex.orm = 'tag_api_order' AND lw.sid IN (3, 4)
)`;

// Vendor = app de integração que entregou pedidos por último (open API, últimos 31 dias); sem app, o PDV do cadastro
const shopsSQL = (since, since31) => `WITH ${universeCTE(since)},
oa AS (
  SELECT shop_id, app_id, app_name, sp_id, sp_name FROM (
    SELECT shop_id, app_id, NULLIF(TRIM(app_name), '') AS app_name, service_provider_id AS sp_id, NULLIF(TRIM(service_provider_name), '') AS sp_name,
           ROW_NUMBER() OVER (PARTITION BY shop_id ORDER BY dt DESC) AS rn
    FROM mart_sailor_transaction.open_api_shop_detail_info
    WHERE region = 'BR' AND dt >= '${since31}' AND app_id IS NOT NULL
  ) x WHERE rn = 1
)
SELECT u.shop_id, u.shop_name, u.brand_id, u.brand_name, u.city, u.status,
       COALESCE(oa.sp_name, u.vendor) AS vendor, COALESCE(oa.sp_id, u.vendor_id) AS vendor_id, oa.app_id, oa.app_name
FROM u LEFT JOIN oa ON oa.shop_id = u.shop_id`;

// Horários: o motor devolve em UTC+8; Brasília = UTC-3 (11 horas a menos)
const ordersSQL = (since, dt, paid) => `WITH ${universeCTE(since)}
SELECT CAST(o.order_view_id AS varchar) AS oid, o.shop_id,
       SUBSTR(CAST(FROM_UNIXTIME(CAST(o.ctime / 1000 AS BIGINT) - 11 * 3600) AS varchar), 1, 19) AS order_ts,
       SUBSTR(CAST(FROM_UNIXTIME(CAST(o.canceled_time / 1000 AS BIGINT) - 11 * 3600) AS varchar), 1, 19) AS cancel_ts,
       o.cancel_code, o.cancel_reason_type, o.is_pay
FROM mart_sailor_global.topic_ord_info_d_view o JOIN u ON o.shop_id = u.shop_id
WHERE o.region = 'BR' AND o.biz_type_id = 1 AND o.dt = '${dt}' AND o.is_cancel = 1${paid == null ? '' : ` AND o.is_pay = ${paid}`}`;

const daysSQL = (dts) => `SELECT dt, shop_id, SUM(api_pay_order_volume) AS paid
FROM mart_sailor_transaction.open_api_shop_detail_info
WHERE region = 'BR' AND dt IN (${dts.map((d) => `'${d}'`).join(', ')}) AND api_pay_order_volume > 0
GROUP BY dt, shop_id`;

const readyCountSQL = (dt) => `SELECT COUNT(*) AS n FROM mart_sailor_global.topic_ord_info_d_view WHERE region = 'BR' AND biz_type_id = 1 AND dt = '${dt}' AND is_cancel = 1`;

// ---------- Envio ----------
function token() {
  const f = join(SECRETS, 'col.txt');
  if (!existsSync(f)) throw new Error('falta .secrets/col.txt (token do Cancelled Order Lens)');
  const m = readFileSync(f, 'utf8').match(/^TOKEN[^\n]*\n([A-Za-z0-9_-]{32,})\s*$/m);
  if (!m) throw new Error('token não encontrado em .secrets/col.txt');
  return m[1];
}
let TOKEN = null;
async function send(body) {
  if (DRY) return { ok: true };
  for (let tryN = 1; ; tryN++) {
    try {
      const r = await fetch(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ingest-token': TOKEN }, body: JSON.stringify(body) });
      const t = await r.text();
      if (!r.ok) throw new Error(`col-ingest ${r.status}: ${t.slice(0, 200)}`);
      return JSON.parse(t);
    } catch (e) {
      if (tryN >= 4 || /40[13]/.test(e.message)) throw e;
      await new Promise((r) => setTimeout(r, 5000 * tryN));
    }
  }
}
async function sendChunks(op, extra, rows, size = 5000) {
  const parts = Math.max(1, Math.ceil(rows.length / size));
  for (let p = 0; p < parts; p++) await send({ op, ...extra, part: p, parts, rows: rows.slice(p * size, (p + 1) * size) });
}

// ---------- Principal ----------
async function main() {
  if (!DRY) TOKEN = token();
  const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : { days: {} };
  const today = todayBR();
  let last = addDays(today, -1);
  // Ontem ainda não chegou no Hive? Então a janela termina anteontem.
  const ready = await hive('ready', readyCountSQL(key(last)));
  if (!Number(ready?.[0]?.[0])) { log(`dados de ${last} ainda não chegaram no Hive`); last = addDays(last, -1); }
  const first = addDays(last, -(WINDOW - 1));
  const window = Array.from({ length: WINDOW }, (_, i) => addDays(first, i));
  // Dia sincronizado de vez = buscado 2 ou mais dias depois dele; os outros são buscados de novo
  const stale = (d) => !state.days[d] || state.days[d].slice(0, 10) < addDays(d, 2);
  let todo = window.filter(stale).reverse(); // mais recentes primeiro
  if (argDays) todo = todo.slice(0, argDays);
  const forceShops = process.argv.includes('--shops'); // atualiza só a lista de lojas, mesmo sem dias novos
  if (!todo.length && !forceShops) { log('nada a atualizar'); return; }
  const since = key(addDays(last, -6));
  log(`janela ${first}..${last} · ${todo.length} dia(s) para buscar`);

  // 1) Lojas do recorte
  const shops = await hive('shops', shopsSQL(since, key(first)));
  const ids = new Set(shops.map((r) => String(r[0])));
  log(`lojas no recorte: ${shops.length}`);
  const run = new Date().toISOString();
  await sendChunks('shops', { run }, shops, 3000);
  await send({ op: 'shops_done', run });
  if (!todo.length) { log('lista de lojas atualizada'); return; }

  // 2) Pedidos pagos via API por loja (2 dias por consulta: ~5 mil lojas por dia, limite de 20 mil linhas)
  const groups = []; for (let i = 0; i < todo.length; i += 2) groups.push(todo.slice(i, i + 2));
  const paidRows = (await pool(groups.map((g) => () => hive('days', daysSQL(g.map(key)))), 3)).flat();
  for (const d of todo) {
    const k = key(d);
    const rows = paidRows.filter((r) => String(r[0]) === k && ids.has(String(r[1]))).map((r) => [r[1], Number(r[2]) || 0]);
    await send({ op: 'days', dt: d, rows });
  }

  // 3) Pedidos cancelados, um dia por vez (pagos e não pagos separados, para caber no limite de linhas)
  await pool(todo.map((d) => async () => {
    const [paid, unpaid] = await Promise.all([hive('orders', ordersSQL(since, key(d), 1)), hive('orders', ordersSQL(since, key(d), 0))]);
    const rows = [...paid, ...unpaid].map((r) => [r[0], r[1], r[2], r[3], r[4], r[5], Number(r[6]) ? 1 : 0]);
    await sendChunks('orders', { dt: d }, rows);
    state.days[d] = new Date().toISOString();
    if (!DRY) writeFileSync(STATE, JSON.stringify(state, null, 1));
    log(`${d}: ${rows.length} cancelados (${paid.length} pagos)`);
  }), 2);

  // 4) Limpa o que saiu da janela e registra a situação
  await send({ op: 'prune', before: first });
  for (const d of Object.keys(state.days)) if (d < first) delete state.days[d];
  if (!DRY) writeFileSync(STATE, JSON.stringify(state, null, 1));
  const covered = window.filter((d) => state.days[d]);
  await send({ op: 'meta', data: { syncedAt: new Date().toISOString(), from: covered[0] || first, to: last, days: covered.length, shops: shops.length, window: WINDOW } });
  log(`ok · ${covered.length}/${WINDOW} dias na base`);
  await syncMenuVendors();
}

// ---------- POS vendors com integração de pedido + menu (tabela de providers no KM) ----------
// Lê a visão "ProvidersDone" com o CLI do学城 (oa-skills) e guarda nome + app ID na situação da sincronização.
// Se o CLI ou o login falhar, mantém a lista anterior (não derruba a sincronização).
const MENU_TABLE = '2748383400'; const MENU_VIEW = '365292209575';
const COL_INTEGRATIONS = 59735027569; const COL_NAME = 2; const COL_APP = 96580078203419;
function oaSkills(args) {
  return new Promise((resolve, reject) => {
    execFile('cmd.exe', ['/d', '/c', 'oa-skills', ...args], { encoding: 'utf8', timeout: 180_000, maxBuffer: 20 * 1024 * 1024, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}
async function syncMenuVendors() {
  try {
    const out = await oaSkills(['citadel-database', 'queryTableData', '--tableId', MENU_TABLE, '--viewId', MENU_VIEW, '--pageSize', '500']);
    const f = (out.match(/([A-Za-z]:\\[^\r\n]*?rows\.ndjson)/) || [])[1];
    if (!f || !existsSync(f)) throw new Error('resposta sem arquivo de linhas');
    const text = (c) => (c.textCellValue || []).map((t) => t.value || '').join('').replace(/\u200b/g, '').trim();
    const list = [];
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const cells = Object.fromEntries(JSON.parse(line).cellData.map((c) => [c.colId, c]));
      const kinds = cells[COL_INTEGRATIONS]?.multipleSelectCellValue || [];
      if (!kinds.includes('Order') || !kinds.includes('Menu')) continue;
      const n = cells[COL_NAME] ? text(cells[COL_NAME]) : '';
      const a = cells[COL_APP]?.numberCellValue || null;
      if (n || a) list.push({ n, a });
    }
    if (!list.length) throw new Error('nenhum vendor com Order + Menu');
    await send({ op: 'meta', data: { menuVendors: list, menuVendorsAt: new Date().toISOString() } });
    log(`vendors com menu: ${list.length}`);
  } catch (e) {
    log(`vendors com menu: não atualizou (${e.message.split('\n')[0]}), mantém a lista anterior`);
  }
}

const ONLY_MENU = process.argv.includes('--menu'); // só atualiza a lista de vendors com menu
if (ONLY_MENU) { if (!DRY) TOKEN = token(); syncMenuVendors(); } else main().catch((e) => { log(`ERRO: ${e.message}`); process.exitCode = 1; });
