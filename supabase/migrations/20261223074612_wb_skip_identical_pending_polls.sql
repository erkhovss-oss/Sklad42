do $guard$
declare fn text; act text; definition text; revised text;
begin
foreach act in array array['fetch_new','sync_order_statuses'] loop
  fn := 'public.trigger_wb_'||replace(act,'sync_order_statuses','sync_statuses')||'()';
  definition := pg_get_functiondef(fn::regprocedure);
  revised := replace(definition,'    PERFORM net.http_post(',format($insert$
    -- Do not enqueue an identical poll until the worker has handled its predecessor.
    IF EXISTS (SELECT 1 FROM net.http_request_queue AS q
      WHERE q.url = rtrim(project_url, '/') || '/functions/v1/wb-orders-ts'
        AND q.body = convert_to(jsonb_build_object('clientId', r.id, 'action', %L)::text,'UTF8'))
    THEN CONTINUE; END IF;
    PERFORM net.http_post($insert$,act));
  if revised=definition or position('identical poll' in definition)>0 then raise exception 'Unexpected poll function %',fn;end if;
  execute revised;
end loop;
end $guard$;