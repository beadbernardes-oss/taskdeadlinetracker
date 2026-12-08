-- Tracker · Cancelled Order Lens: busca por vendor de PDV (ID do app ou nome). Rode depois do schema-8.
-- Rode uma vez em: Supabase → SQL Editor → New query → cole tudo → Run. Seguro para rodar de novo.
--
-- O vendor de cada loja passa a vir do app de integração que entrega os pedidos (open API: app_id, app_name,
-- service provider). Sem app nos últimos 31 dias, fica o PDV do cadastro da loja.

alter table public.col_shops add column if not exists vendor_id bigint;  -- id do service provider
alter table public.col_shops add column if not exists app_id    bigint;  -- id do app de integração (open API)
alter table public.col_shops add column if not exists app_name  text;

-- p_by: 'merchant', 'brand' ou 'vendor'; p_q: ID (só números) ou parte do nome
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
         or (q.q ~ '^[0-9]{1,18}$' and case p_by
               when 'brand'  then sh.brand_id = q.q::bigint
               when 'vendor' then sh.app_id = q.q::bigint or sh.vendor_id = q.q::bigint
               else sh.shop_id = q.q::bigint end)
         or (q.q !~ '^[0-9]{1,18}$' and case p_by
               when 'brand'  then sh.brand_name ilike '%' || q.q || '%'
               when 'vendor' then sh.vendor ilike '%' || q.q || '%' or sh.app_name ilike '%' || q.q || '%'
               else sh.shop_name ilike '%' || q.q || '%' end))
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
           coalesce(sum(d.cancelled - d.nopay), 0) as paid_cancel,
           coalesce(sum(d.merchant), 0) as merchant, coalesce(sum(d.nopay), 0) as nopay
      from s left join d on d.shop_id = s.shop_id
     group by 1
  )
  select jsonb_build_object(
    'shops', (select count(*) from s),
    'paid', coalesce((select sum(paid) from d), 0),
    -- [vendor, lojas, pedidos pagos, timeouts, lojas com timeout, cancelados pagos, cancelados pela loja, sem pagamento]
    'vendors', coalesce((select jsonb_agg(jsonb_build_array(vendor, shops, paid, timeout, timeout_shops, paid_cancel, merchant, nopay)) from v), '[]'::jsonb),
    -- [loja, nome, marca, nome da marca, cidade, status, vendor, pagos, cancelados, timeout, loja, sem pagamento, outros, id do app, nome do app]
    'stores', coalesce((
      select jsonb_agg(jsonb_build_array(s.shop_id, s.shop_name, s.brand_id, s.brand_name, s.city, s.status, s.vendor,
                                         d.paid, d.cancelled, d.timeout, d.merchant, d.nopay,
                                         d.cancelled - d.timeout - d.merchant - d.nopay, s.app_id, s.app_name))
        from d join s on s.shop_id = d.shop_id
       where d.cancelled > 0), '[]'::jsonb)
  );
$$;
grant execute on function public.col_stores(date, date, text, text) to authenticated;
