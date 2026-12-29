create table public.wb_stock_additions(
 id uuid primary key default gen_random_uuid(), client_id text not null, warehouse_id text not null,
 barcode text not null, sku text not null, units integer not null check(units>0),
 reason text not null, created_at timestamptz not null default clock_timestamp(), claimed_at timestamptz);
alter table public.wb_stock_additions enable row level security;
revoke all on public.wb_stock_additions from public,anon,authenticated;
grant select,update on public.wb_stock_additions to service_role;
create index wb_additions_open on public.wb_stock_additions(client_id,warehouse_id,created_at) where claimed_at is null;
create function public.tp_add_stock(p_sku text,p_client_name text,p_size text,p_warehouse_id text,p_delta integer,p_name text,p_barcode text,p_reason text)
returns integer language plpgsql security definer set search_path='' as $$
declare n integer;
begin
 if p_delta is null or p_delta<=0 or p_reason is null or p_reason not in ('Приёмка','Ручная корректировка','Изменение карточки','Корректировка приёмки поставки') then raise exception 'Invalid addition'; end if;
 n:=public.apply_inventory_delta(p_sku,p_client_name,p_size,p_warehouse_id,p_delta,p_name,p_barcode);
 if p_warehouse_id <> 'BRAK' then
 insert into public.wb_stock_additions(client_id,warehouse_id,barcode,sku,units,reason)
 select c.id,coalesce(nullif(c.wb_warehouse_id,''),c.wb_warehouse_ids[1]),coalesce(nullif(p_barcode,''),i.barcode),i.sku,least(n,p_delta),p_reason
 from public.inventory i join public.clients c on c.name=i.client_name
 where i.sku=p_sku and i.size=coalesce(p_size,'') and i.client_name=p_client_name and i.warehouse_id=p_warehouse_id
 and c.wb_auto_sync and c.wb_connected and coalesce(nullif(c.wb_warehouse_id,''),c.wb_warehouse_ids[1],'')<>''
 and coalesce(nullif(p_barcode,''),i.barcode,'')<>'' and (not coalesce(i.is_kit,false) or i.kit_mode='assembled');
 end if;
 return n;
end $$;
revoke all on function public.tp_add_stock(text,text,text,text,integer,text,text,text) from public,anon;
grant execute on function public.tp_add_stock(text,text,text,text,integer,text,text,text) to authenticated,service_role;
create function public.tp_claim_wb_additions(p_client text,p_wh text,p_ids uuid[]) returns jsonb language sql set search_path='' as $$
 with claimed as (update public.wb_stock_additions set claimed_at=clock_timestamp()
 where client_id=p_client and warehouse_id=p_wh and id=any(p_ids) and claimed_at is null and created_at>now()-interval '30 minutes'
 returning barcode,units,reason)
 select coalesce(jsonb_agg(claimed),'[]'::jsonb) from claimed
$$;
revoke all on function public.tp_claim_wb_additions(text,text,uuid[]) from public,anon,authenticated;
grant execute on function public.tp_claim_wb_additions(text,text,uuid[]) to service_role;
create function tp_hold.queue_released_stock() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.wb_stock_additions(client_id,warehouse_id,barcode,sku,units,reason)
 select c.id,coalesce(nullif(c.wb_warehouse_id,''),c.wb_warehouse_ids[1]),i.barcode,i.sku,new.units,'Разрешена продажа'
 from tp_hold.lots l join public.clients c on c.id=l.client_id and c.name=l.client_name
 join public.inventory i on i.client_name=c.name and i.sku=l.sku and i.size=l.sz and i.warehouse_id=l.wh
 where l.id=new.lot and l.wh<>'BRAK' and i.barcode<>'' and c.wb_auto_sync and c.wb_connected
 and coalesce(nullif(c.wb_warehouse_id,''),c.wb_warehouse_ids[1],'')<>'' and (not coalesce(i.is_kit,false) or i.kit_mode='assembled');
 return new;
end $$;
create trigger queue_released_stock after insert on tp_hold.events for each row when (new.kind='release') execute function tp_hold.queue_released_stock();