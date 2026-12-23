create table public.wb_stock_send_log(
 id uuid primary key, created_at timestamptz not null default now(), client_id text not null,
 warehouse_id text not null, source text not null, items jsonb not null, status text not null,
 http_status integer, request_id text, finished_at timestamptz
);
alter table public.wb_stock_send_log enable row level security;
revoke all on public.wb_stock_send_log from public,anon,authenticated;
grant select on public.wb_stock_send_log to authenticated;
grant select,insert,update on public.wb_stock_send_log to service_role;
create policy wb_send_log_staff on public.wb_stock_send_log for select to authenticated using ((select public.has_permission('clients')));
create index wb_send_log_client_time on public.wb_stock_send_log(client_id,created_at desc);
create or replace function public.wb_shortage_items(p_client_name text)
returns table(product text,variant text,physical numeric,wb_reserved numeric,oz_reserved numeric,missing numeric)
language sql stable security invoker set search_path=public,pg_temp as $body$
with
  cm as (
    select coalesce((select stock_allocation_mode from public.clients where name = p_client_name limit 1), 'shared') as mode
  ),
  items as (
    select i.sku, coalesce(i.size,'') as size,
      sum(i.qty)::numeric as qty,
      coalesce(sum(i.wb_allocated_qty),0)::numeric as wb_alloc,
      coalesce(sum(i.ozon_allocated_qty),0)::numeric as oz_alloc,
      coalesce(max(i.safety_buffer),0)::numeric as buffer,
      (array_agg(i.barcode order by i.barcode) filter (where i.barcode is not null and i.barcode <> ''))[1] as barcode,
      bool_or(coalesce(i.is_kit,false) and coalesce(i.kit_mode,'virtual') <> 'assembled') as is_virtual
    from public.inventory i
    where i.client_name = p_client_name and i.warehouse_id <> 'BRAK'
    group by i.sku, coalesce(i.size,'')
  ),
  kits as (
    select kc.kit_sku, coalesce(kc.kit_size,'') as kit_size, kc.component_sku, coalesce(kc.component_size,'') as comp_size, max(kc.qty_needed)::numeric as qty_needed
    from public.kit_components kc
    join items kit on kit.sku=kc.kit_sku and kit.size=coalesce(kc.kit_size,'') and kit.is_virtual
    where kc.kit_client_name = p_client_name and kc.kit_warehouse_id <> 'BRAK'
    group by 1,2,3,4
  ),
  code_map as (
    select distinct on (b.code) b.code, b.sku, b.size
    from (
      select case when barcode ~ '^[0-9]+$' then coalesce(nullif(ltrim(barcode,'0'),''),'0') else barcode end as code, sku, coalesce(size,'') as size, 0 as pr from public.inventory where client_name = p_client_name and warehouse_id <> 'BRAK' and barcode is not null and barcode <> ''
      union all
      select case when barcode ~ '^[0-9]+$' then coalesce(nullif(ltrim(barcode,'0'),''),'0') else barcode end as code, sku, coalesce(size,'') as size, 1 as pr from public.inventory_barcodes where client_name = p_client_name
    ) b
    order by b.code, b.pr, b.sku, b.size
  ),
  wb_direct as (
    select cmap.sku, cmap.size, count(*)::numeric as cnt
    from public.wb_orders o
    join code_map cmap on cmap.code = case when o.barcode ~ '^[0-9]+$' then coalesce(nullif(ltrim(o.barcode,'0'),''),'0') else o.barcode end
    where o.supplier_status = 'new' and o.client_name = p_client_name
      and coalesce(o.wb_status,'') not in ('canceled','canceled_by_client','declined_by_client')
      and not exists (select 1 from public.wb_fbs_stock_operations op where op.order_id=o.order_id and op.client_id=o.client_id and op.state='deducted')
    group by cmap.sku, cmap.size
  ),
  oz_orders as (
    select article as offer_id, sum(qty)::numeric as cnt
    from public.ozon_orders
    where status = 'awaiting_packaging' and client_name = p_client_name and article is not null
    group by article
  ),
  sku_first as (
    select distinct on (sku) sku, coalesce(size,'') as size
    from public.inventory where client_name = p_client_name and warehouse_id <> 'BRAK'
    order by sku, coalesce(size,'')
  ),
  oz_direct as (
    select coalesce(f.inv_sku, sf.sku) as sku, coalesce(f.inv_size, sf.size) as size, sum(o.cnt) as cnt
    from oz_orders o
    left join public.ozon_offers f on f.client_name = p_client_name and f.offer_id = o.offer_id and f.status = 'linked'
    left join sku_first sf on sf.sku = o.offer_id
    where coalesce(f.inv_sku, sf.sku) is not null
    group by 1, 2
  ),
  dem as (
    select x.sku, x.size,
      coalesce(wd.cnt,0) + coalesce((
        select sum(wd2.cnt * k.qty_needed) from kits k
        join wb_direct wd2 on wd2.sku = k.kit_sku and wd2.size = k.kit_size
        where k.component_sku = x.sku and k.comp_size = x.size), 0) as wb_dem,
      coalesce(od.cnt,0) + coalesce((
        select sum(od2.cnt * k.qty_needed) from kits k
        join oz_direct od2 on od2.sku = k.kit_sku and od2.size = k.kit_size
        where k.component_sku = x.sku and k.comp_size = x.size), 0) as oz_dem
    from items x
    left join wb_direct wd on wd.sku = x.sku and wd.size = x.size
    left join oz_direct od on od.sku = x.sku and od.size = x.size
  )
select it.sku::text,it.size::text,it.qty,d.wb_dem,d.oz_dem,d.wb_dem+d.oz_dem-it.qty
from items it join dem d using(sku,size)
where not it.is_virtual and d.wb_dem>0 and d.wb_dem+d.oz_dem>it.qty and (select public.has_permission('fbs'));
$body$;
revoke all on function public.wb_shortage_items(text) from public,anon;
grant execute on function public.wb_shortage_items(text) to authenticated;
create or replace function public.wb_shortage_report()
returns table(client_id text,client_name text,product text,variant text,physical numeric,wb_reserved numeric,oz_reserved numeric,missing numeric)
language sql stable security invoker set search_path=public,pg_temp as $body$
select c.id::text,c.name::text,s.* from public.clients c cross join lateral public.wb_shortage_items(c.name) s
where c.wb_connected and (select public.has_permission('fbs')) and exists(select 1 from public.wb_orders w where w.client_id=c.id and w.supplier_status='new');
$body$;
revoke all on function public.wb_shortage_report() from public,anon;
grant execute on function public.wb_shortage_report() to authenticated;