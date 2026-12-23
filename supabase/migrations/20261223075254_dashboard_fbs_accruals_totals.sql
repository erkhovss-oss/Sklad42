create or replace function public.dashboard_fbs_accruals(p_date_from date,p_date_to date,p_client_name text default null)
returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
 with staff as (select (public.current_employee()).warehouse_id as wh where public.has_permission('dds') and public.is_active_staff()),
 line as (select d.id,round(d.amount*100) as cents from public.dds_entries d cross join staff s
 where d.type='income' and d.category='Отгрузка FBS' and d.date between p_date_from and p_date_to
 and (p_client_name is null or d.client_name=p_client_name)
 and (s.wh is null or coalesce(d.warehouse_id,'MAIN')=s.wh))
 select case when exists(select 1 from staff) then jsonb_build_object(
 'total',coalesce(sum(cents),0),
 'wb',coalesce(sum(cents) filter(where id like 'FBS-SHIP-%' or id like 'FILE-SHIP-wb-%'),0),
 'ozon',coalesce(sum(cents) filter(where id like 'OZON-SHIP-%' or id like 'FILE-SHIP-ozon-%'),0)) end from line
$$;
revoke all on function public.dashboard_fbs_accruals(date,date,text) from public,anon;
grant execute on function public.dashboard_fbs_accruals(date,date,text) to authenticated;