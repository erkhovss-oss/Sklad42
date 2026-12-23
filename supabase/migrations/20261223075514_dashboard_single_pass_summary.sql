CREATE OR REPLACE FUNCTION public.get_dashboard_stats(p_date_from date, p_date_to date)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_result json;
BEGIN
  IF NOT coalesce(public.is_active_staff(),false) THEN RAISE EXCEPTION 'Нет доступа' USING ERRCODE='42501'; END IF;
  WITH daily AS MATERIALIZED (
    SELECT date AS d,coalesce(sum(amount) filter(where type='income'),0) income,
      coalesce(sum(amount) filter(where type='expense'),0) expense
    FROM public.dds_entries WHERE date BETWEEN p_date_from AND p_date_to GROUP BY date
  ), wb AS MATERIALIZED (
    SELECT supplier_status AS status,count(*) filter(where order_created_at>=p_date_from AND order_created_at<p_date_to+1) cnt,count(*) n
    FROM public.wb_orders GROUP BY supplier_status
  ), oz AS MATERIALIZED (
    SELECT status,count(*) filter(where order_created_at>=p_date_from AND order_created_at<p_date_to+1) cnt,count(*) n
    FROM public.ozon_orders GROUP BY status
  )
  SELECT json_build_object(
    'income',coalesce((select sum(income) from daily),0),
    'expense',coalesce((select sum(expense) from daily),0),
    'byDay',coalesce((select json_agg(row_to_json(t) order by d) from daily t),'[]'::json),
    'topClients', (SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json) FROM (
      SELECT client_name, sum(amount) AS income
      FROM public.dds_entries
      WHERE type='income' AND date BETWEEN p_date_from AND p_date_to AND client_name IS NOT NULL AND client_name <> ''
      GROUP BY client_name ORDER BY income DESC LIMIT 5
    ) t),

    'wbOrdersByStatus',coalesce((select json_agg(json_build_object('status',status,'cnt',cnt)) from wb where cnt>0),'[]'::json),
    'ozonOrdersByStatus',coalesce((select json_agg(json_build_object('status',status,'cnt',cnt)) from oz where cnt>0),'[]'::json),
    'employeeActivity', (SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json) FROM (
      SELECT employee_name, count(*) AS ops
      FROM public.movement_log
      WHERE created_at >= p_date_from AND created_at < p_date_to + 1 AND employee_name IS NOT NULL AND employee_name <> ''
      GROUP BY employee_name ORDER BY ops DESC LIMIT 10
    ) t),

    'lowStock', (SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json) FROM (
      SELECT sku, name, client_name, size, qty
      FROM public.inventory
      WHERE qty > 0
      ORDER BY qty ASC LIMIT 10
    ) t),

    'totalClients', (SELECT count(*) FROM public.clients),
    'activeClients', (SELECT count(DISTINCT client_name) FROM public.inventory WHERE qty > 0),
    'totalSkus', (SELECT count(*) FROM public.inventory WHERE qty > 0),
    'totalLiters', (SELECT COALESCE(sum(
        CASE WHEN dims->>'l' IS NOT NULL AND dims->>'w' IS NOT NULL AND dims->>'h' IS NOT NULL
          THEN (dims->>'l')::numeric * (dims->>'w')::numeric * (dims->>'h')::numeric / 1000 * qty
          ELSE 0 END
      ), 0) FROM public.inventory),
    'activeWbOrders', (SELECT coalesce(sum(n),0) FROM wb WHERE status NOT IN ('complete','cancel')),
    'activeOzonOrders', (SELECT coalesce(sum(n),0) FROM oz WHERE status NOT IN ('delivered','cancelled','cancelled_by_client','arbitration'))
  ) INTO v_result;

  RETURN v_result;
END;
$function$
;