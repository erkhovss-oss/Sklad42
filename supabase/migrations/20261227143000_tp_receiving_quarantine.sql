alter table public.inventory add column held_qty integer not null default 0 check(held_qty>=0);
alter table public.supplies add column hold_for_client boolean not null default false;
create schema tp_hold;
revoke all on schema tp_hold from public,anon,authenticated;
create table tp_hold.lots(
 id uuid primary key default gen_random_uuid(), client_id text not null, client_name text not null,
 supply_id text, line_id bigint unique, sku text not null, sz text not null, wh text not null,
 title text not null, remaining integer not null check(remaining>=0), created_at timestamptz not null default now()
);
create index on tp_hold.lots(client_id,supply_id) where remaining>0;
create table tp_hold.events(
 id uuid primary key default gen_random_uuid(),lot uuid not null references tp_hold.lots(id),
 kind text not null, units integer not null, actor text not null, staff_id text,
 at_time timestamptz not null default now()
);
create index on tp_hold.events(lot,at_time desc);
revoke all on all tables in schema tp_hold from public,anon,authenticated;
create function tp_hold.guard_inventory() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='DELETE' then
   if old.held_qty>0 then raise exception 'Товар в карантине'; end if;
   return old;
 end if;
 if tg_op='UPDATE' and old.held_qty>0 and (old.sku,old.client_name,old.size,old.warehouse_id) is distinct from (new.sku,new.client_name,new.size,new.warehouse_id) then raise exception 'Нельзя перемещать карточку с карантином'; end if;
 if (tg_op='INSERT' and new.held_qty<>0) or (tg_op='UPDATE' and old.held_qty<>new.held_qty) then
   if current_user <> pg_get_userbyid((select relowner from pg_class where oid='tp_hold.lots'::regclass)) then raise exception 'Используйте раздел карантина'; end if;
 end if;
 return new;
end $$;
create trigger guard_held before insert or delete or update of held_qty,sku,client_name,size,warehouse_id on public.inventory for each row execute function tp_hold.guard_inventory();
create function tp_hold.guard_supply() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' then
   if exists(select from tp_hold.lots where supply_id=old.id and remaining>0) then raise exception 'Поставка в карантине'; end if;
   return old;
 end if;
 if old.hold_for_client<>new.hold_for_client then
   if public.has_permission('supplies') is not true or old.status<>'planned' or exists(select from public.supply_items where supply_id=old.id and received_qty>0) then raise exception 'Выберите режим до начала приёмки'; end if;
 end if;
 if old.hold_for_client and (old.id,old.client_id,old.client_name,old.warehouse_id) is distinct from (new.id,new.client_id,new.client_name,new.warehouse_id) then raise exception 'Нельзя изменить склад или клиента карантина'; end if;
 return new;
end $$;
create trigger guard_hold_supply before delete or update on public.supplies for each row execute function tp_hold.guard_supply();
create function public.tp_receive_hold(p_request uuid,p_delta int,p_supply text default null,p_sku text default null,p_size text default '',p_kiz text default null,p_client text default null,p_wh text default 'MAIN') returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 e public.employees; c public.clients; s public.supplies; a public.supply_items; i public.inventory; h tp_hold.lots;
 w text; sz text:=coalesce(p_size,''); v_sku text; v_title text; v_bar text; v_price numeric;
begin
 select * into e from public.current_employee();
 if e.id is null or not public.is_active_staff() or public.has_permission('supplies') is not true then raise exception 'Нет доступа к приёмке'; end if;
 if p_delta is null or p_delta=0 or p_delta not between -100000 and 100000 or p_request is null then raise exception 'Проверьте количество'; end if;
 if p_supply is not null then
  select * into strict s from public.supplies where id=p_supply for update;
  if not s.hold_for_client or s.status is distinct from 'planned' then raise exception 'Проверьте режим и статус поставки'; end if;
  select * into strict a from public.supply_items where supply_id=s.id and sku=p_sku and coalesce(size,'')=sz for update;
  select * into strict c from public.clients where id=s.client_id and name=s.client_name;
  w:=coalesce(s.warehouse_id,'MAIN'); v_bar:=nullif(a.barcode,''); v_title:=a.name;
  if p_delta+coalesce(a.received_qty,0)<coalesce(a.defect_qty,0) then raise exception 'В карантине меньше единиц'; end if;
  if p_kiz is not null and (p_delta not in (-1,1) or length(p_kiz)<20) then raise exception 'Проверьте КИЗ'; end if;
  if p_delta<0 and p_kiz is null and exists(select from public.kiz_scans where supply_id=s.id and sku=a.sku and coalesce(size,'')=sz and not coalesce(is_defect,false)) then raise exception 'Удалите соответствующий КИЗ в списке сканов'; end if;
 else
  if p_delta<0 or p_kiz is not null then raise exception 'Проверьте приёмку'; end if;
  select * into strict c from public.clients where name=p_client;
  w:=p_wh;
 end if;
 if w is null or w='BRAK' or (e.warehouse_id is not null and e.warehouse_id<>w) then raise exception 'Склад недоступен';end if;
 select * into i from public.inventory where client_name=c.name and warehouse_id=w and ((sku=p_sku and size=sz) or barcode=v_bar)
 order by (sku=p_sku and size=sz) desc limit 1 for update;
 if not found then
  if p_supply is null or p_delta<0 then raise exception 'Нужна карточка товара или плановая поставка'; end if;
  insert into public.inventory(sku,name,client_name,size,warehouse_id,barcode,qty,requires_kiz)
  values(p_sku,coalesce(v_title,p_sku),c.name,sz,w,v_bar,0,coalesce(s.requires_kiz,false)) returning * into i;
 end if;
 if i.is_kit and i.kit_mode is distinct from 'assembled' then raise exception 'Принимайте компоненты виртуального набора'; end if;
 select * into h from tp_hold.lots where line_id=a.id for update;
 if not found then
  if p_delta<0 then raise exception 'Нет единиц в карантине'; end if;
  insert into tp_hold.lots(client_id,client_name,supply_id,line_id,sku,sz,wh,title,remaining)
  values(c.id,c.name,s.id,a.id,i.sku,i.size,w,i.name,0) returning * into h;
 end if;
 if (h.sku,h.sz,h.wh,h.client_id) is distinct from (i.sku,i.size,w,c.id) or h.remaining+p_delta<0 then raise exception 'Проверьте остаток партии'; end if;
 insert into tp_hold.events(id,lot,kind,units,actor,staff_id) values(p_request,h.id,'receive',p_delta,e.name,e.id);
 update tp_hold.lots set remaining=remaining+p_delta where id=h.id;
 update public.inventory set held_qty=held_qty+p_delta,cell=case when cell is null and nullif(barcode,'') is not null then public.next_cell_number() else cell end
 where sku=i.sku and size=i.size and warehouse_id=w and client_name=c.name returning * into strict i;
 if p_supply is not null then
  update public.supply_items set received_qty=coalesce(received_qty,0)+p_delta where id=a.id returning * into a;
  if p_kiz is not null then
   if p_delta>0 then
    if exists(select from public.kiz_scans where kiz_code=p_kiz) then raise exception 'КИЗ уже принят'; end if;
    insert into public.kiz_scans(kiz_code,supply_id,sku,name,size,client_name,is_defect,employee_id,employee_name) values(p_kiz,s.id,a.sku,a.name,nullif(sz,''),c.name,false,e.id,e.name);
   else
    delete from public.kiz_scans where kiz_code=p_kiz and supply_id=s.id and sku=a.sku and coalesce(size,'')=sz and not coalesce(is_defect,false);
    if not found then raise exception 'КИЗ не найден';end if;
   end if;
  end if;
 end if;
 insert into public.movement_log(sku,name,delta,type,client_name,size,employee_id,employee_name) values(i.sku,i.name,p_delta,'Приёмка в карантин',c.name,i.size,e.id,e.name);
 insert into public.receiving_log(sku,name,qty,employee_id,employee_name) values(i.sku,i.name,p_delta,e.id,e.name);
 v_price:=c.receiving_price_per_unit*p_delta;
 if v_price<>0 then
  insert into public.dds_entries(id,type,category,amount,description,client_id,client_name,date,warehouse_id,employee_id,employee_name)
  values('RECV-'||p_request,'income','Приёмка',v_price,'Приёмка в карантин · '||i.name||' × '||p_delta,c.id,c.name,current_date,w,e.id,e.name);
 end if;
 return jsonb_build_object('received',a.received_qty,'held',i.held_qty,'sku',i.sku,'size',i.size,'cell',i.cell,'wh',w,'qty',i.qty,'name',i.name,'barcode',i.barcode);
end $$;
revoke all on function public.tp_receive_hold from public,anon;
grant execute on function public.tp_receive_hold to authenticated;

create function public.tp_hold_list(p_token uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare cid text; e public.employees;
begin
 if p_token is not null then
  select id into strict cid from public.clients where portal_token=p_token;
 else
  select * into e from public.current_employee();
  if e.id is null or not public.is_active_staff() or not (coalesce(public.has_permission('inventory'),false) or coalesce(public.has_permission('supplies'),false) or e.role_id in ('ROLE-ADMIN','ROLE-DIRECTOR')) then raise exception 'Нет доступа'; end if;
 end if;
 return (with visible as (
 select l.id,l.client_name as client,l.supply_id as supply,l.sku,l.sz,l.wh,l.title,l.remaining as qty,l.created_at,
 (l.supply_id is null or s.status='received') as ready
 from tp_hold.lots l left join public.supplies s on s.id=l.supply_id
 where (cid is not null and l.client_id=cid) or (cid is null and e.id is not null and (e.warehouse_id is null or e.warehouse_id=l.wh)))
 select jsonb_build_object('lots',coalesce((select jsonb_agg(v order by created_at,sku) from visible v where qty>0),'[]'),
 'history',coalesce((select jsonb_agg(t order by at_time desc) from (
 select v.client,v.supply,v.sku,v.sz,v.title,v.wh,x.units,x.at_time,case when cid is not null and x.staff_id is not null then 'Склад' else x.actor end actor
 from visible v join tp_hold.events x on v.id=x.lot where x.kind='release' order by x.at_time desc limit 200)t),'[]')));
end $$;
create function public.tp_release_hold(p_rows jsonb,p_token uuid default null) returns int
language plpgsql security definer set search_path='' as $$
declare cid text; e public.employees; who text; r record; h tp_hold.lots; total int:=0; origin uuid;
begin
 if p_token is not null then
  select id,'ЛК · '||name into strict cid,who from public.clients where portal_token=p_token for share;
 else
  select * into e from public.current_employee();
  if e.id is null or e.role_id is null or e.role_id not in ('ROLE-DIRECTOR','ROLE-ADMIN') or public.is_active_staff() is not true then raise exception 'Подтверждение доступно клиенту, руководителю и администратору'; end if;
  who:=e.name;
 end if;
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)=0 or jsonb_array_length(p_rows)<>(select count(distinct value->>'id') from jsonb_array_elements(p_rows)) then raise exception 'Проверьте выбранные позиции'; end if;
 for r in select * from jsonb_to_recordset(p_rows) as t(id uuid,qty int,expected int) order by id loop
  select * into h from tp_hold.lots where id=r.id and (cid is null or client_id=cid) and (e.warehouse_id is null or wh=e.warehouse_id) for update;
  if not found or r.qty is null or r.qty<1 or h.remaining<r.qty or r.expected is distinct from h.remaining then raise exception 'Партия недоступна или количество изменилось. Обновите список'; end if;
  if h.supply_id is not null and not exists(select from public.supplies where id=h.supply_id and client_id=h.client_id and status='received') then raise exception 'Приёмка ещё не завершена'; end if;
  update public.inventory set qty=qty+r.qty,held_qty=held_qty-r.qty where sku=h.sku and client_name=h.client_name and size=h.sz and warehouse_id=h.wh and held_qty>=r.qty;
  if not found then raise exception 'Проверьте карточку товара'; end if;
  update tp_hold.lots set remaining=remaining-r.qty where id=h.id;
  insert into tp_hold.events(lot,kind,units,staff_id,actor) values(h.id,'release',r.qty,e.id,who);
  insert into public.movement_log(sku,name,delta,type,client_name,size,employee_id,employee_name) values(h.sku,h.title,0,'Разрешена продажа · '||r.qty||' шт · '||coalesce(h.supply_id,'без поставки'),h.client_name,h.sz,e.id,who);
  total:=total+r.qty;
 end loop;
 return total;
end $$;
revoke all on function public.tp_hold_list,public.tp_release_hold from public;
grant execute on function public.tp_hold_list,public.tp_release_hold to anon,authenticated;
CREATE OR REPLACE FUNCTION public.client_portal_snapshot(p_token uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_client_id text;
  v_client_name text;
  v_price_per_liter numeric;
  v_result json;
BEGIN
  SELECT id, name, price_per_liter INTO v_client_id, v_client_name, v_price_per_liter
  FROM public.clients WHERE portal_token = p_token;

  IF v_client_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT json_build_object(
    'client', json_build_object('id', v_client_id, 'name', v_client_name, 'pricePerLiter', COALESCE(v_price_per_liter, 0)),
    'inventory', COALESCE((
      SELECT json_agg(json_build_object(
        'sku', i.sku, 'name', i.name, 'qty', i.qty, 'heldQty', i.held_qty, 'size', i.size,
        'warehouseId', i.warehouse_id, 'vendorCode', i.vendor_code,
        'barcode', i.barcode, 'dims', i.dims, 'cell', i.cell,
        'requiresKiz', i.requires_kiz, 'color', i.color,
        'isKit', i.is_kit, 'kitMode', i.kit_mode
      ))
      FROM public.inventory i WHERE i.client_name = v_client_name
    ), '[]'::json)
  ) INTO v_result;

  RETURN v_result;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.accrue_daily_storage()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_today date := current_date;
  r RECORD;
  v_liters numeric;
  v_cost numeric;
  v_id text;
  v_existing_amount numeric;
BEGIN
  FOR r IN
    SELECT c.id AS client_id, c.name AS client_name, c.price_per_liter
    FROM public.clients c
    WHERE c.price_per_liter > 0
  LOOP
    SELECT COALESCE(SUM(
      (((i.dims->>'l')::numeric * (i.dims->>'w')::numeric * (i.dims->>'h')::numeric) / 1000.0) * (i.qty+i.held_qty)
    ), 0)
    INTO v_liters
    FROM public.inventory i
    WHERE i.client_name = r.client_name
      AND i.dims IS NOT NULL
      AND (i.dims->>'l')::numeric > 0
      AND (i.dims->>'w')::numeric > 0
      AND (i.dims->>'h')::numeric > 0;

    v_cost := round(v_liters * r.price_per_liter, 2);
    v_id := 'STORAGE-' || r.client_id || '-' || v_today::text;

    INSERT INTO public.storage_history (client_id, day, liters, cost)
    VALUES (r.client_id, v_today, v_liters, v_cost)
    ON CONFLICT (client_id, day) DO UPDATE SET liters = EXCLUDED.liters, cost = EXCLUDED.cost;

    IF v_cost > 0 THEN
      SELECT amount INTO v_existing_amount FROM public.dds_entries WHERE id = v_id;
      IF FOUND THEN
        IF abs(v_existing_amount - v_cost) > 0.01 THEN
          UPDATE public.dds_entries SET amount = v_cost WHERE id = v_id;
        END IF;
      ELSE
        INSERT INTO public.dds_entries (id, type, category, amount, description, client_id, client_name, date)
        VALUES (v_id, 'income', 'Хранение', v_cost, 'Автоматически из «Хранения» за ' || to_char(v_today,'DD.MM.YYYY'), r.client_id, r.client_name, v_today);
      END IF;
    END IF;
  END LOOP;
END;
$function$
;

alter table public.supplies add column hold_mode_locked boolean not null default false;
create function tp_hold.lock_mode() returns trigger language plpgsql set search_path='' as $$
begin
 if old.hold_mode_locked and (new.hold_for_client<>old.hold_for_client or not new.hold_mode_locked) then raise exception 'Режим приёмки уже выбран'; end if;
 return new;
end $$;
create trigger enforce_hold_mode before update on public.supplies for each row execute function tp_hold.lock_mode();
create function tp_hold.snapshot() returns trigger language plpgsql security definer set search_path='' as $$
declare v_l numeric; c public.clients;
begin
 if new.held_qty=old.held_qty or new.qty+new.held_qty=old.qty+old.held_qty then return new; end if;
 select * into strict c from public.clients where name=new.client_name for update;
 select coalesce(sum((dims->>'l')::numeric*(dims->>'w')::numeric*(dims->>'h')::numeric*(qty+held_qty)/1000),0) into v_l
 from public.inventory where client_name=c.name and (dims->>'l')::numeric>0 and (dims->>'w')::numeric>0 and (dims->>'h')::numeric>0;
 insert into public.storage_history(client_id,day,liters,cost) values(c.id,current_date,v_l,v_l*c.price_per_liter)
 on conflict(client_id,day) do update set liters=excluded.liters,cost=excluded.cost;
 return new;
end $$;
create trigger hold_storage after update of held_qty on public.inventory for each row execute function tp_hold.snapshot();
