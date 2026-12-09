-- Tracker · Cancelled Order Lens: motivos de cancelamento como segundo nível das categorias.
-- Rode depois do schema-9. Rode uma vez em: Supabase → SQL Editor → New query → cole tudo → Run. Seguro para rodar de novo.
--
-- O que muda:
--   1) col_reasons guarda, por loja e dia, quantos cancelamentos houve de cada motivo (cancel_code),
--      já com a categoria (timeout, merchant, nopay, other) e, em Other, quem cancelou.
--   2) col_refresh_day passa a preencher col_reasons junto com col_days (a função col-ingest já chama).
--   3) col_reasons_summary: motivos de uma categoria no período (quantidade e lojas afetadas).
--   4) col_reason_stores: quantos cancelamentos de um motivo cada loja teve no período.

create table if not exists public.col_reasons (
  user_id  uuid not null references auth.users on delete cascade,
  shop_id  bigint not null,
  dt       date not null,
  cat      text not null,              -- timeout · merchant · nopay · other
  grp      smallint not null default 0, -- em Other: quem cancelou (1 cliente · 3 atendimento · 4 sistema · 0 sem informação); nas outras, 0
  code     bigint not null default -1,  -- cancel_code (-1 = sem código)
  cnt      integer not null,
  primary key (user_id, shop_id, dt, cat, grp, code)
);
create index if not exists col_reasons_dt on public.col_reasons (user_id, dt, cat);
alter table public.col_reasons enable row level security;
drop policy if exists "col: ler o próprio" on public.col_reasons;
create policy "col: ler o próprio" on public.col_reasons for select using ((select auth.uid()) = user_id);

-- Mesma regra de categoria de sempre: nunca pago → timeout (5042, 5046) → cancelado pela loja → outro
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

  delete from col_reasons where user_id = p_uid and dt = p_dt;
  insert into col_reasons (user_id, shop_id, dt, cat, grp, code, cnt)
  select p_uid, x.shop_id, p_dt, x.cat, x.grp, x.code, count(*)
    from (
      select o.shop_id,
             case when not o.paid then 'nopay'
                  when o.code in (5042, 5046) then 'timeout'
                  when o.initiator = 2 then 'merchant'
                  else 'other' end as cat,
             case when o.paid and coalesce(o.code, 0) not in (5042, 5046) and coalesce(o.initiator, 0) <> 2
                  then coalesce(o.initiator, 0) else 0 end::smallint as grp,
             coalesce(o.code, -1) as code
        from col_orders o
       where o.user_id = p_uid and o.dt = p_dt
    ) x
   group by x.shop_id, x.cat, x.grp, x.code;
$$;
revoke all on function public.col_refresh_day(uuid, date) from public, anon, authenticated;
grant execute on function public.col_refresh_day(uuid, date) to service_role;

-- Preenche os motivos dos dias que já estão na base
do $$
declare r record;
begin
  for r in select distinct user_id, dt from public.col_orders loop
    perform public.col_refresh_day(r.user_id, r.dt);
  end loop;
end $$;

-- Lojas do recorte da busca (mesma regra de col_stores)
create or replace function public.col_scope(p_by text, p_q text)
returns table (shop_id bigint)
language sql stable security invoker set search_path = public
as $$
  with me as (select auth.uid() as id), q as (select nullif(trim(coalesce(p_q, '')), '') as q)
  select sh.shop_id from col_shops sh, me, q
   where sh.user_id = me.id
     and (q.q is null
       or (q.q ~ '^[0-9]{1,18}$' and case p_by
             when 'brand'  then sh.brand_id = q.q::bigint
             when 'vendor' then sh.app_id = q.q::bigint or sh.vendor_id = q.q::bigint
             else sh.shop_id = q.q::bigint end)
       or (q.q !~ '^[0-9]{1,18}$' and case p_by
             when 'brand'  then sh.brand_name ilike '%' || q.q || '%'
             when 'vendor' then sh.vendor ilike '%' || q.q || '%' or sh.app_name ilike '%' || q.q || '%'
             else sh.shop_name ilike '%' || q.q || '%' end));
$$;
grant execute on function public.col_scope(text, text) to authenticated;

-- Motivos de uma categoria no período ('all' = todas): [categoria, grupo, código, quantidade, lojas afetadas]
create or replace function public.col_reasons_summary(p_from date, p_to date, p_by text default 'merchant', p_q text default null, p_cat text default 'all')
returns jsonb
language sql stable security invoker set search_path = public
as $$
  with me as (select auth.uid() as id),
  s as (select shop_id from col_scope(p_by, p_q)),
  r as (
    select r.cat, r.grp, r.code, sum(r.cnt) as cnt, count(distinct r.shop_id) as shops
      from col_reasons r join s on s.shop_id = r.shop_id, me
     where r.user_id = me.id and r.dt between p_from and p_to and (p_cat = 'all' or r.cat = p_cat)
     group by r.cat, r.grp, r.code
  )
  select coalesce(jsonb_agg(jsonb_build_array(cat, grp, code, cnt, shops) order by cnt desc), '[]'::jsonb) from r;
$$;
grant execute on function public.col_reasons_summary(date, date, text, text, text) to authenticated;

-- Quantos cancelamentos de um motivo cada loja teve no período: [loja, quantidade]
create or replace function public.col_reason_stores(p_from date, p_to date, p_by text, p_q text, p_cat text, p_grp smallint, p_code bigint)
returns jsonb
language sql stable security invoker set search_path = public
as $$
  with me as (select auth.uid() as id),
  s as (select shop_id from col_scope(p_by, p_q))
  select coalesce(jsonb_agg(jsonb_build_array(shop_id, cnt)), '[]'::jsonb) from (
    select r.shop_id, sum(r.cnt) as cnt
      from col_reasons r join s on s.shop_id = r.shop_id, me
     where r.user_id = me.id and r.dt between p_from and p_to and r.cat = p_cat and r.grp = p_grp and r.code = p_code
     group by r.shop_id
  ) x;
$$;
grant execute on function public.col_reason_stores(date, date, text, text, text, smallint, bigint) to authenticated;
