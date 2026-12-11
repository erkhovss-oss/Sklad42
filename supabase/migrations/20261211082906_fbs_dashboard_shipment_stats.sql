CREATE FUNCTION public.get_fbs_shipments_stats(p_date_from date, p_date_to date, p_client_name text DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  IF public.has_permission('dashboard') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Нет доступа к дашборду' USING ERRCODE = '42501';
  END IF;

  RETURN (
    WITH params AS (
      SELECT p_date_from AS date_from, least(p_date_to, p_date_from + 365) AS date_to
    ), wb_by_day AS (
      SELECT (s.closed_at AT TIME ZONE 'Europe/Moscow')::date AS day, count(*) AS total
      FROM public.wb_supplies s
      JOIN public.wb_orders o ON o.wb_supply_id = s.id AND o.client_id = s.client_id
      CROSS JOIN params p
      WHERE s.closed_at >= (p.date_from::timestamp AT TIME ZONE 'Europe/Moscow')
        AND s.closed_at < ((p.date_to + 1)::timestamp AT TIME ZONE 'Europe/Moscow')
        AND o.supplier_status = 'complete'
        AND (p_client_name IS NULL OR o.client_name = p_client_name)
      GROUP BY 1
    )
    SELECT json_build_object(
      'wb', json_build_object('total', coalesce((SELECT sum(total) FROM wb_by_day), 0)),
      'byDay', (
        SELECT coalesce(json_agg(json_build_object('d', days.day::date, 'wb', coalesce(w.total, 0), 'ozon', 0)
          ORDER BY days.day), '[]'::json)
        FROM params p
        CROSS JOIN LATERAL generate_series(p.date_from::timestamp, p.date_to::timestamp, interval '1 day') AS days(day)
        LEFT JOIN wb_by_day w ON w.day = days.day::date
      )
    )
  );
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.get_fbs_shipments_stats(date, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_fbs_shipments_stats(date, date, text) TO authenticated;
