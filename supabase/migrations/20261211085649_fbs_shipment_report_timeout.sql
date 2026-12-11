CREATE OR REPLACE FUNCTION public.get_fbs_shipments_stats(p_date_from date, p_date_to date, p_client_name text DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  staff_warehouse text;
  staff_permissions jsonb;
BEGIN
  IF NOT public.is_active_staff() THEN
    RAISE EXCEPTION 'Нет доступа к дашборду' USING ERRCODE = '42501';
  END IF;

  SELECT e.warehouse_id, r.permissions INTO staff_warehouse, staff_permissions
  FROM public.current_employee() e
  LEFT JOIN public.roles r ON r.id = e.role_id;

  IF staff_permissions->'dashboard' = 'false'::jsonb THEN
    RAISE EXCEPTION 'Нет доступа к дашборду' USING ERRCODE = '42501';
  END IF;

  RETURN (
    WITH params AS (
      SELECT p_date_from AS date_from, least(p_date_to, p_date_from + 365) AS date_to
    ), shipped AS (
      SELECT (s.closed_at AT TIME ZONE 'Europe/Moscow')::date AS day, o.order_id, o.client_id
      FROM public.wb_supplies s
      JOIN public.wb_orders o ON o.wb_supply_id = s.id AND o.client_id = s.client_id
      CROSS JOIN params p
      WHERE s.closed_at >= (p.date_from::timestamp AT TIME ZONE 'Europe/Moscow')
        AND s.closed_at < ((p.date_to + 1)::timestamp AT TIME ZONE 'Europe/Moscow')
        AND o.supplier_status = 'complete'
        AND (p_client_name IS NULL OR o.client_name = p_client_name)
    ), wb_by_day AS (
      SELECT day, count(*) AS total FROM shipped GROUP BY day
    )
    SELECT json_build_object(
      'wb', json_build_object('total', coalesce((SELECT sum(total) FROM wb_by_day), 0)),
      'byDay', (
        SELECT coalesce(json_agg(json_build_object('d', days.day::date, 'wb', coalesce(w.total, 0), 'ozon', 0)
          ORDER BY days.day), '[]'::json)
        FROM params p
        CROSS JOIN LATERAL generate_series(p.date_from::timestamp, p.date_to::timestamp, interval '1 day') AS days(day)
        LEFT JOIN wb_by_day w ON w.day = days.day::date
      ),
      'revenue', CASE WHEN staff_permissions->'dds' IS DISTINCT FROM 'false'::jsonb THEN (
        SELECT json_build_object('wb', coalesce(sum(round(d.amount * 100)), 0))
        FROM shipped o
        JOIN LATERAL (
          SELECT dds.amount FROM public.dds_entries dds
          WHERE dds.id = 'FBS-SHIP-' || o.order_id AND dds.client_id = o.client_id
            AND dds.type = 'income' AND dds.category = 'Отгрузка FBS'
            AND (nullif(staff_warehouse, '') IS NULL OR coalesce(dds.warehouse_id, 'MAIN') = staff_warehouse)
          -- Keep the lookup on the primary key when the planner underestimates shipped rows.
          OFFSET 0
        ) d ON true
      ) END
    )
  );
END;
$function$;
