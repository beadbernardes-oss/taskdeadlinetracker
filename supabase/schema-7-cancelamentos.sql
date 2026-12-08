-- Tracker · Cancelled Order Lens: cancelamentos das lojas integradas por API.
-- O script scripts/cancel-sync.mjs (no computador) busca os dados no Hive e envia para a função col-ingest,
-- que guarda nas tabelas abaixo. O app só lê, e só os dados da própria dona (RLS).
-- Rode uma vez em: Supabase → SQL Editor → New query → cole tudo → Run. Seguro para rodar de novo.
-- Depois rode também o bloco "SQL do token" do arquivo .secrets/col.txt.

-- Lojas do recorte: order_receiving_method = tag_api_order e status Cooperating ou Paused (foto do dia mais recente)
create table if not exists public.col_shops (
  user_id    uuid not null references auth.users on delete cascade,
  shop_id    bigint not null,
  shop_name  text,
  brand_id   bigint not null default 0,
  brand_name text,
  city       text,
  status     text,
  vendor     text,
  run_id     text,
  primary key (user_id, shop_id)
);

-- Um pedido cancelado por linha (janela de ~31 dias)
create table if not exists public.col_orders (
  user_id   uuid not null references auth.users on delete cascade,
  order_id  text not null,
  shop_id   bigint not null,
  dt        date not null,          -- dia do pedido (horário de Brasília)
  order_ts  timestamp,              -- hora do pedido (Brasília)
  cancel_ts timestamp,              -- hora do cancelamento (Brasília)
  code      bigint,                 -- cancel_code do pedido
  initiator smallint,               -- 1 cliente · 2 loja · 3 atendimento · 4 sistema
  paid      boolean not null default false,
  primary key (user_id, order_id)
);
create index if not exists col_orders_shop_dt on public.col_orders (user_id, shop_id, dt);
create index if not exists col_orders_dt on public.col_orders (user_id, dt);

-- Pedidos pagos via API por loja e dia (denominador das taxas)
create table if not exists public.col_days (
  user_id     uuid not null references auth.users on delete cascade,
  shop_id     bigint not null,
  dt          date not null,
  paid_orders integer not null default 0,
  primary key (user_id, shop_id, dt)
);
create index if not exists col_days_dt on public.col_days (user_id, dt);

-- Situação da última sincronização (dias cobertos, horário)
create table if not exists public.col_sync (
  user_id    uuid primary key references auth.users on delete cascade,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.col_shops  enable row level security;
alter table public.col_orders enable row level security;
alter table public.col_days   enable row level security;
alter table public.col_sync   enable row level security;

drop policy if exists "col: ler o próprio" on public.col_shops;
drop policy if exists "col: ler o próprio" on public.col_orders;
drop policy if exists "col: ler o próprio" on public.col_days;
drop policy if exists "col: ler o próprio" on public.col_sync;
create policy "col: ler o próprio" on public.col_shops  for select using (auth.uid() = user_id);
create policy "col: ler o próprio" on public.col_orders for select using (auth.uid() = user_id);
create policy "col: ler o próprio" on public.col_days   for select using (auth.uid() = user_id);
create policy "col: ler o próprio" on public.col_sync   for select using (auth.uid() = user_id);

-- Resumo por loja para o painel. Categorias (cada pedido cai em uma só, nesta ordem):
--   nopay    = pedido nunca pago (falha, timeout ou desistência no pagamento)
--   timeout  = loja não aceitou a tempo (5042) ou ficou sem sinal da integração (5046)
--   merchant = cancelado pela loja
--   other    = o resto (cliente, atendimento, entregador, sistema)
-- p_by: 'brand' ou 'merchant'; p_q: ID (só números) ou parte do nome. Roda com as permissões de quem chama (RLS).
create or replace function public.col_stores(p_from date, p_to date, p_by text default 'merchant', p_q text default null)
returns jsonb
language sql stable security invoker set search_path = public
as $$
  with q as (select nullif(trim(coalesce(p_q, '')), '') as q),
  s as (
    select sh.* from col_shops sh, q
     where sh.user_id = auth.uid()
       and (q.q is null
         or (q.q ~ '^[0-9]+$' and case when p_by = 'brand' then sh.brand_id = q.q::bigint else sh.shop_id = q.q::bigint end)
         or (q.q !~ '^[0-9]+$' and case when p_by = 'brand' then sh.brand_name ilike '%' || q.q || '%' else sh.shop_name ilike '%' || q.q || '%' end))
  ),
  o as (
    select o.shop_id,
           count(*) as cancelled,
           count(*) filter (where not o.paid) as nopay,
           count(*) filter (where o.paid and o.code in (5042, 5046)) as timeout,
           count(*) filter (where o.paid and coalesce(o.code, 0) not in (5042, 5046) and o.initiator = 2) as merchant
      from col_orders o join s on s.shop_id = o.shop_id
     where o.user_id = auth.uid() and o.dt between p_from and p_to
     group by o.shop_id
  ),
  d as (
    select d.shop_id, sum(d.paid_orders) as paid
      from col_days d join s on s.shop_id = d.shop_id
     where d.user_id = auth.uid() and d.dt between p_from and p_to
     group by d.shop_id
  ),
  v as (
    select coalesce(s.vendor, 'Unknown') as vendor, count(*) as shops, coalesce(sum(d.paid), 0) as paid,
           coalesce(sum(o.timeout), 0) as timeout, count(o.shop_id) filter (where o.timeout > 0) as timeout_shops,
           coalesce(sum(o.cancelled - o.nopay), 0) as paid_cancel
      from s left join d on d.shop_id = s.shop_id left join o on o.shop_id = s.shop_id
     group by 1
  )
  select jsonb_build_object(
    'shops', (select count(*) from s),
    'paid', coalesce((select sum(paid) from d), 0),
    -- [vendor, lojas, pedidos pagos, timeouts, lojas com timeout, cancelados pagos]
    'vendors', coalesce((select jsonb_agg(jsonb_build_array(vendor, shops, paid, timeout, timeout_shops, paid_cancel)) from v), '[]'::jsonb),
    -- [loja, nome, marca, nome da marca, cidade, status, vendor, pagos, cancelados, timeout, loja, sem pagamento, outros]
    'stores', coalesce((
      select jsonb_agg(jsonb_build_array(s.shop_id, s.shop_name, s.brand_id, s.brand_name, s.city, s.status, s.vendor,
                                         coalesce(d.paid, 0), o.cancelled, o.timeout, o.merchant, o.nopay,
                                         o.cancelled - o.timeout - o.merchant - o.nopay))
        from o join s on s.shop_id = o.shop_id left join d on d.shop_id = o.shop_id), '[]'::jsonb)
  );
$$;
grant execute on function public.col_stores(date, date, text, text) to authenticated;

-- O token do script só serve para a função col-ingest (escopo 'col')
alter table public.ingest_tokens add column if not exists scope text not null default 'dx';
