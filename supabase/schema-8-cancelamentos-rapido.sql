-- Tracker · Cancelled Order Lens mais rápido. Rode depois do schema-7-cancelamentos.sql.
-- Rode uma vez em: Supabase → SQL Editor → New query → cole tudo → Run. Seguro para rodar de novo.
--
-- O que muda:
--   1) col_days passa a guardar, por loja e dia, os cancelados já somados por categoria.
--      O painel soma ~5 mil linhas por dia em vez de ler cada pedido cancelado.
--   2) As regras de leitura usam (select auth.uid()), que o banco calcula uma vez por consulta,
--      e não uma vez por linha.

alter table public.col_days add column if not exists cancelled integer not null default 0;
alter table public.col_days add column if not exists timeout   integer not null default 0;
alter table public.col_days add column if not exists merchant  integer not null default 0;
alter table public.col_days add column if not exists nopay     integer not null default 0;

drop policy if exists "col: ler o próprio" on public.col_shops;
drop policy if exists "col: ler o próprio" on public.col_orders;
drop policy if exists "col: ler o próprio" on public.col_days;
drop policy if exists "col: ler o próprio" on public.col_sync;
create policy "col: ler o próprio" on public.col_shops  for select using ((select auth.uid()) = user_id);
create policy "col: ler o próprio" on public.col_orders for select using ((select auth.uid()) = user_id);
create policy "col: ler o próprio" on public.col_days   for select using ((select auth.uid()) = user_id);
create policy "col: ler o próprio" on public.col_sync   for select using ((select auth.uid()) = user_id);

-- Soma os cancelados de um dia por loja e categoria (a função col-ingest chama depois de gravar o dia).
-- Categorias, cada pedido em uma só, nesta ordem:
--   nopay    = pedido nunca pago
--   timeout  = loja não aceitou a tempo (5042) ou ficou sem sinal da integração (5046)
--   merchant = cancelado pela loja
--   o resto  = outros (cliente, atendimento, entregador, sistema)
create or replace function public.col_refresh_day(p_uid uuid, p_dt date)
returns void
language sql security definer set search_path = public
as $$
  update col_days set cancelled = 0, timeout = 0, merchant = 0, nopay = 0
   where user_id = p_uid and dt = p_dt;
  insert into col_days (user_id, shop_id, dt, cancelled, timeout, merchant, nopay)
  select p_uid, o.shop_id, p_dt, count(*),
         count(*) filter (where o.paid and o.code in (5042, 5046)),
         count(*) filter (where o.paid and coalesce(o.code, 0) not in (5042, 5046) and o.initiator = 2),
         count(*) filter (where not o.paid)
    from col_orders o
   where o.user_id = p_uid and o.dt = p_dt
   group by o.shop_id
  on conflict (user_id, shop_id, dt) do update
    set cancelled = excluded.cancelled, timeout = excluded.timeout, merchant = excluded.merchant, nopay = excluded.nopay;
$$;
revoke all on function public.col_refresh_day(uuid, date) from public, anon, authenticated;
grant execute on function public.col_refresh_day(uuid, date) to service_role;

-- Soma os dias que já estão na base
do $$
declare r record;
begin
  for r in select distinct user_id, dt from public.col_orders loop
    perform public.col_refresh_day(r.user_id, r.dt);
  end loop;
end $$;

-- Resumo por loja para o painel, agora a partir de col_days
create or replace function public.col_stores(p_from date, p_to date, p_by text default 'merchant', p_q text default null)
returns jsonb
language sql stable security invoker set search_path = public
as $$
  with me as (select auth.uid() as id),
  q as (select nullif(trim(coalesce(p_q, '')), '') as q),
  s as (
    select sh.* from col_shops sh, me, q
     where sh.user_id = me.id
       and (q.q is null
         or (q.q ~ '^[0-9]+$' and case when p_by = 'brand' then sh.brand_id = q.q::bigint else sh.shop_id = q.q::bigint end)
         or (q.q !~ '^[0-9]+$' and case when p_by = 'brand' then sh.brand_name ilike '%' || q.q || '%' else sh.shop_name ilike '%' || q.q || '%' end))
  ),
  d as (
    select d.shop_id, sum(d.paid_orders) as paid, sum(d.cancelled) as cancelled, sum(d.timeout) as timeout,
           sum(d.merchant) as merchant, sum(d.nopay) as nopay
      from col_days d join s on s.shop_id = d.shop_id, me
     where d.user_id = me.id and d.dt between p_from and p_to
     group by d.shop_id
  ),
  v as (
    select coalesce(s.vendor, 'Unknown') as vendor, count(*) as shops, coalesce(sum(d.paid), 0) as paid,
           coalesce(sum(d.timeout), 0) as timeout, count(*) filter (where d.timeout > 0) as timeout_shops,
           coalesce(sum(d.cancelled - d.nopay), 0) as paid_cancel
      from s left join d on d.shop_id = s.shop_id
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
                                         d.paid, d.cancelled, d.timeout, d.merchant, d.nopay,
                                         d.cancelled - d.timeout - d.merchant - d.nopay))
        from d join s on s.shop_id = d.shop_id
       where d.cancelled > 0), '[]'::jsonb)
  );
$$;
grant execute on function public.col_stores(date, date, text, text) to authenticated;
