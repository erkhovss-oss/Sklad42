// СКЛАД/42 — серверная функция синхронизации остатков с Wildberries
// Разворачивается в Supabase → Edge Functions под именем "wb-sync-stocks-ts"
//
// Что делает:
//  - action: "list_warehouses"  → запрашивает у WB список складов продавца
//  - action: "list_cards"       → карточки товаров (Content API)
//  - action: "push_stocks"      → берёт доступный остаток клиента (физический минус занятое
//                                  необработанными заказами на WB и Ozon) и отправляет в WB
//                                  Товары типа СГТ/ODC, которые WB не принимает на этот склад (409
//                                  CargoWarehouseRestrictionSGT), пропускаются, остальные отправляются.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const liveProject = () => new URL(Deno.env.get('SUPABASE_URL')!).hostname === 'mixsvqjlrifkcoeuuydc.supabase.co';
const marketplace = () => liveProject()
  ? 'https://marketplace-api.wildberries.ru'
  : 'https://marketplace-api-sandbox.wildberries.ru';
const sellerToken = (stored: string | null) => liveProject()
  ? stored : Deno.env.get('WMS_WB_TEST_TOKEN');

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

async function loadCards(key: string) {
  const contentApi = liveProject() ? 'https://content-api.wildberries.ru' : 'https://content-api-sandbox.wildberries.ru';
  const LIMIT = 100;
  const byNmId = new Map<string, any>();
  let cursor: Record<string, unknown> = { limit: LIMIT };
  let pages = 0;
  while (pages < 40) {
    pages++;
    let resp = await fetch(contentApi + '/content/v2/get/cards/list', {
      method: 'POST',
      headers: { Authorization: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { cursor, filter: { withPhoto: -1 } } }),
    });
    if (resp.status === 429) {
      await new Promise((r) => setTimeout(r, 3000));
      resp = await fetch(contentApi + '/content/v2/get/cards/list', {
        method: 'POST',
        headers: { Authorization: key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: { cursor, filter: { withPhoto: -1 } } }),
      });
    }
    const text = await resp.text();
    if (!resp.ok) throw new Error(`Ошибка загрузки карточек WB (${resp.status}) после ${byNmId.size} карточек`);
    const data = JSON.parse(text);
    const batch: any[] = data.cards || [];
    batch.forEach((card) => byNmId.set(String(card.nmID), card));
    const cur = data.cursor || {};
    if (batch.length < LIMIT || !cur.updatedAt || cur.nmID == null) break;
    cursor = { limit: LIMIT, updatedAt: cur.updatedAt, nmID: cur.nmID };
    await new Promise((r) => setTimeout(r, 700));
  }
  return { cards: Array.from(byNmId.values()), pages };
}

function barcodeSizeIds(cards: any[]): Record<string, number> {
  const byBarcode = new Map<string, number>();
  const ambiguous = new Set<string>();
  for (const card of cards) {
    for (const size of card.sizes || []) {
      if (!Number.isSafeInteger(size.chrtID) || size.chrtID <= 0) continue;
      for (const raw of size.skus || []) {
        const barcode = String(raw);
        if (byBarcode.has(barcode) && byBarcode.get(barcode) !== size.chrtID) ambiguous.add(barcode);
        byBarcode.set(barcode, size.chrtID);
      }
    }
  }
  for (const barcode of ambiguous) byBarcode.delete(barcode);
  return Object.fromEntries(byBarcode);
}

function warehouseSettings(client: any) {
  const ids = Array.isArray(client.wb_warehouse_ids) && client.wb_warehouse_ids.length
    ? client.wb_warehouse_ids : [client.wb_warehouse_id];
  const warehouseIds = [...new Set<string>(ids.filter(Boolean).map(String))];
  return {
    warehouseIds,
    primaryWarehouseId: String(client.wb_warehouse_id || warehouseIds[0] || ''),
    lowStockThreshold: Math.max(0, Number(client.wb_stock_switch_threshold ?? 3)),
  };
}

export default {
  async fetch(req: Request): Promise<Response> {
    if (req.method === 'OPTIONS') {
      return new Response('ok', { headers: corsHeaders });
    }

    if (req.method !== 'POST') return json({ error: 'POST required' }, 405);
    let releaseLease: (() => Promise<void>) | undefined;
    let recordStockFailure: ((message: string) => Promise<void>) | undefined;
    try {
      const { clientId, action, changedBarcodes, replenishBarcode, enabled, primary, ids, threshold, key } = await req.json();
      if (typeof clientId !== 'string' || !clientId) return json({ error: 'clientId обязателен' }, 400);

      const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
      const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
      const sb = createClient(supabaseUrl, serviceKey);
      const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      const cronHeader = req.headers.get('x-wms-cron-token');
      const cronToken = Deno.env.get('WMS_WB_CRON_TOKEN');
      const internal = Boolean(serviceKey && token === serviceKey || cronHeader && (
        cronToken ? cronHeader === cronToken :
        (await sb.rpc('check_wb_cron_token', { p_token: cronHeader })).data === true
      ));
      const manual = action === 'push_stocks_manual';
      const replenish = manual && typeof replenishBarcode === 'string' && replenishBarcode.trim() !== '' ? replenishBarcode.trim() : null;
      const stockAction = !action || action === 'push_stocks' || manual;
      const settingsAction = action === 'set_stock_transfer' || action === 'save_warehouses' || action === 'save_credentials';
      if (manual && internal) return json({ error: 'Ручная отправка доступна сотруднику с правом «Клиенты»' }, 403);
      if (settingsAction && internal) return json({ error: 'Настройки WB доступны сотруднику с правом «Клиенты»' }, 403);
      if (!stockAction || !internal) {
        if (!token) return json({ error: 'Требуется авторизация' }, 401);
        const user = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY')!, {
          global: { headers: { Authorization: 'Bearer ' + token } },
        });
        const { data: canManageClients } = await user.rpc('has_permission', { permission_name: 'clients' });
        const canSyncInventory = stockAction && !manual && canManageClients !== true
          ? (await user.rpc('has_permission', { permission_name: 'inventory' })).data : false;
        if (canManageClients !== true && canSyncInventory !== true) return json({ error: 'Нет доступа к настройкам клиентов' }, 403);
      }
      if (!stockAction && !settingsAction && !['list_warehouses', 'list_cards'].includes(action)) {
        return json({ error: 'Неизвестное действие' }, 400);
      }

      if (stockAction || settingsAction) {
        const lease = crypto.randomUUID();
        const { data: claimed, error } = await sb.rpc('claim_wb_stock_sync', { p_client_id: clientId, p_lease: lease });
        if (error) throw error;
        if (!claimed) return json({ error: 'Остатки WB сейчас отправляются или настройки меняются. Повторите через несколько секунд' }, 409);
        releaseLease = async () => {
          const { error } = await sb.from('wb_stock_sync_leases').delete().eq('client_id', clientId).eq('lease', lease);
          if (error) console.error('WB stock lease release:', error.code);
        };
      }

      const { data: client, error: clientErr } = await sb
        .from('clients')
        .select('*')
        .eq('id', clientId)
        .single();

      if (clientErr || !client) return json({ error: 'Клиент не найден' }, 404);
      if (settingsAction) {
        let patch;
        if (action === 'set_stock_transfer') {
          if (typeof enabled !== 'boolean') return json({ error: 'Укажите новое состояние передачи остатков' }, 400);
          const settings = warehouseSettings(client);
          if (enabled && (!client.wb_connected || !client.wb_key || !client.wb_warehouse_id ||
              !settings.warehouseIds.includes(settings.primaryWarehouseId))) {
            return json({ error: 'Подключите WB и выберите основной склад' }, 400);
          }
          patch = { wb_auto_sync: enabled };
        } else if (action === 'save_credentials') {
          if (typeof key !== 'string') return json({ error: 'Укажите ключ WB' }, 400);
          const value = key.trim();
          patch = { wb_key: value, wb_connected: Boolean(value), wb_auto_sync: false };
        } else {
          if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && /^\d+$/.test(id)) ||
              (ids.length ? typeof primary !== 'string' || !ids.includes(primary) : primary !== '') ||
              !Number.isSafeInteger(threshold) || threshold < 0) {
            return json({ error: 'Проверьте выбранные склады WB и порог остатков' }, 400);
          }
          patch = { wb_warehouse_id: primary || null, wb_warehouse_ids: [...new Set(ids)],
            wb_stock_switch_threshold: threshold, wb_auto_sync: false };
        }
        const { error } = await sb.from('clients').update(patch).eq('id', clientId);
        if (error) return json({ error: 'Не удалось сохранить настройки WB' }, 500);
        return json({ ok: true, enabled: patch.wb_auto_sync });
      }
      if (stockAction && (client.wb_auto_sync !== true || client.wb_connected !== true)) {
        return manual ? json({ error: 'Передача остатков на WB выключена' }, 409)
          : json({ ok: true, sent: 0, skippedReason: 'auto_sync_disabled' });
      }
      const wbKey = sellerToken(client.wb_key);
      if (!wbKey) return json({ error: 'У клиента не сохранён API-ключ Wildberries' }, 400);

      // ---------- список складов продавца ----------
      if (action === 'list_warehouses') {
        const resp = await fetch(marketplace() + '/api/v3/warehouses', {
          headers: { Authorization: wbKey },
        });
        const text = await resp.text();
        if (!resp.ok) return json({ error: `WB ответил ошибкой (${resp.status}): ${text}` }, 502);
        return json({ warehouses: JSON.parse(text) });
      }

      // ---------- список карточек товаров (Content API) ----------
      if (action === 'list_cards') {
        return json(await loadCards(wbKey));
      }

      // ---------- отправка остатков (действие по умолчанию) ----------
      const settings = warehouseSettings(client);
      const { warehouseIds, primaryWarehouseId, lowStockThreshold } = settings;
      if (!warehouseIds.length || !primaryWarehouseId || !warehouseIds.includes(primaryWarehouseId)) {
        return json({ error: 'Выберите основной склад WB и хотя бы один склад для FBS' }, 400);
      }

      recordStockFailure = async (message) => {
        const { error } = await sb.from('clients').update({ wb_last_sync_error: message.slice(0, 500) }).eq('id', clientId);
        if (error) console.error('WB stock sync status could not be saved:', error.code);
      };

      // Snapshot eligible events before reading availability under the client lease.
      const {data: additions,error: additionsError}=await sb.from('wb_stock_additions')
        .select('id,sku,barcode').eq('client_id',clientId).eq('warehouse_id',primaryWarehouseId)
        .is('claimed_at',null).gt('created_at',new Date(Date.now()-1800000).toISOString())
        .order('created_at').limit(1000);
      if(additionsError) throw additionsError;
      const { data: availableRows, error: availErr } = await sb.rpc('get_available_stock', {
        p_client_name: client.name,
      });
      if (availErr) throw new Error('Не удалось рассчитать доступный остаток: ' + availErr.message);

      if (!availableRows || availableRows.length === 0) {
        const error = 'Ни у одного товара клиента не указан штрихкод — нечего отправлять';
        await recordStockFailure(error);
        return json({ error }, 400);
      }

      const filter = replenish ? new Set([replenish]) : Array.isArray(changedBarcodes) ? new Set(changedBarcodes.map(String)) : null;
      const requested = availableRows.filter((row: any) => !filter || filter.has(String(row.barcode)));
      if (replenish && !requested.length) return json({error: 'Штрихкод не найден среди остатков клиента'},400);
      if (!requested.length) return json({ ok: true, sent: 0, warehouses: [] });
      const { data: cached, error: cacheError } = await sb.from('wb_stock_size_cache')
        .select('size_ids,updated_at').eq('client_id', clientId).maybeSingle();
      if (cacheError) throw cacheError;
      let sizeIds: Record<string, number> = cached?.size_ids || {};
      const age = Date.now() - Date.parse(cached?.updated_at || '');
      const hasMissing = requested.some((row: any) => !Object.hasOwn(sizeIds, row.barcode));
      if (!cached || age >= 24*60*60*1000 || (hasMissing && age >= 5*60*1000)) {
        sizeIds = barcodeSizeIds((await loadCards(wbKey)).cards);
        const { error } = await sb.from('wb_stock_size_cache').upsert({
          client_id: clientId, size_ids: sizeIds, updated_at: new Date().toISOString(),
        });
        if (error) throw error;
      }
      const missingBarcodes: string[] = [];
      const bySize = new Map<number, number>();
      for (const row of requested) {
        const chrtId = Object.hasOwn(sizeIds, row.barcode) ? sizeIds[row.barcode] : 0;
        if (!Number.isSafeInteger(chrtId) || chrtId <= 0) {
          missingBarcodes.push(String(row.barcode));
          continue;
        }
        const amount = Math.max(0, Number(row.wb_available) || 0);
        bySize.set(chrtId, Math.min(bySize.get(chrtId) ?? amount, amount));
      }
      const baseStocks = Array.from(bySize, ([chrtId, amount]) => ({ chrtId, amount }));
      if (!baseStocks.length) {
        const error = 'Штрихкоды остатков не сопоставлены с размерами карточек WB';
        await recordStockFailure(error);
        return json({ error, missingBarcodes }, 409);
      }
      let blocked = 0;
      const codes = new Map<number,string>();
      for (const r of requested) codes.set(sizeIds[r.barcode], String(r.barcode));
      const results: any[] = [];
      const skippedAll = new Set<string>();
      for (const warehouseId of warehouseIds) {
        try {
          const isPrimary = warehouseId === primaryWarehouseId;
          const current = new Map<number, number>();
          // WB уменьшает остаток склада-источника заказа до нашей синхронизации.
          // Считываем фактические значения, чтобы не отправлять прежний остаток
          // и закрыть продажи на дополнительных складах при низком остатке.
          for (let i = 0; i < baseStocks.length; i += 1000) {
            const chrtIds = baseStocks.slice(i, i + 1000).map(row => row.chrtId);
            const response = await fetch(`${marketplace()}/api/v3/stocks/${warehouseId}`, {
              method: 'POST',
              signal: AbortSignal.timeout(6000),
              headers: { Authorization: wbKey, 'Content-Type': 'application/json' },
              body: JSON.stringify({ chrtIds }),
            });
            if (!response.ok) {
              const payload = await response.json().catch(() => null);
              const rawRequestId = payload?.requestId ?? response.headers.get('x-request-id');
              const requestId = typeof rawRequestId === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(rawRequestId)
                && !rawRequestId.includes(wbKey) ? rawRequestId : undefined;
              const safeField = (value: unknown) => typeof value === 'string'
                ? value.replaceAll(wbKey, '[скрыто]')
                  .replace(/\bBearer\s+\S+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_=-]+/gi, '[скрыто]')
                  .replace(/[\r\n\t]/g, ' ').slice(0, 300) : undefined;
              console.warn('WB: отказ чтения остатков', {
                warehouseId, status: response.status, requestedSizes: chrtIds.length,
                requestId, code: safeField(payload?.code),
                detail: safeField(payload?.detail ?? payload?.message ?? payload?.title),
              });
              const reference = requestId ? `, запрос ${requestId}` : '';
              throw new Error(`не удалось прочитать остатки (WB ${response.status}${reference})`);
            }
            const snapshot = await response.json();
            if (!Array.isArray(snapshot.stocks)) throw new Error('WB вернул неверный формат остатков');
            for (const row of snapshot.stocks) {
              if (Number.isSafeInteger(row.chrtId) && Number.isInteger(row.amount) && row.amount >= 0) {
                current.set(row.chrtId, row.amount);
              }
            }
          }
          const credits = new Map<number, number>();
          if(isPrimary && additions?.length){
            const valid = new Set(requested.map((r:any)=>JSON.stringify([r.sku,String(r.barcode)])));
            const ids = additions.filter(a=>valid.has(JSON.stringify([a.sku,a.barcode])) &&
              bySize.has(sizeIds[a.barcode])).map(a=>a.id);
            if(ids.length){
              // Consume before PUT. An ambiguous timeout must never replay a credit.
              const {data: claimed,error}=await sb.rpc('tp_claim_wb_additions',
                {p_client:clientId,p_wh:warehouseId,p_ids:ids});
              if(error) throw error;
              for(const event of claimed){
                const id=sizeIds[event.barcode];
                if(event.reason.startsWith('backfill:') && (current.get(id)??0)>0) continue;
                credits.set(id,(credits.get(id)??0)+event.units);
              }
            }
          }
          const stocks = baseStocks.flatMap((row) => {
            const previous = current.get(row.chrtId);
            const lowStockSecondary = !isPrimary && row.amount <= lowStockThreshold;
            if (lowStockSecondary && previous === undefined) return [];
            let amount = lowStockSecondary ? 0 : row.amount;
            if (!replenish && amount > (previous ?? 0)) {
              const credit = credits.get(row.chrtId) ?? 0;
              if(!credit){ blocked++; return []; }
              amount = Math.min(amount,(previous ?? 0)+credit);
            }
            return amount === previous ? [] : [{ chrtId: row.chrtId, amount }];
          });
          if (!stocks.length) {
            results.push({ warehouseId, ok: true, sent: 0, skipped: 0 });
            continue;
          }
          for (let i = 0; i < stocks.length; i += 1000) {
            let batch = stocks.slice(i, i + 1000);
            const skippedSgt = new Set<string>();
            let resp: Response | null = null;
            let errText = '';
            for (let attempt = 0; attempt < 3; attempt++) {
              if (!batch.length) break;
              const { data: latest, error: settingsError } = await sb.from('clients')
                .select('wb_connected,wb_auto_sync,wb_warehouse_id,wb_warehouse_ids,wb_stock_switch_threshold')
                .eq('id', clientId).single();
              if (settingsError || !latest) throw new Error('Не удалось проверить актуальные настройки складов WB');
              const sent = results.reduce((sum, row) => sum + row.sent, 0);
              if (latest.wb_auto_sync !== true || latest.wb_connected !== true) {
                return manual ? json({ error: 'Передача остатков на WB выключена', sent }, 409)
                  : json({ ok: true, sent, skippedReason: 'auto_sync_disabled' });
              }
              if (JSON.stringify(warehouseSettings(latest)) !== JSON.stringify(settings)) {
                return json({ error: 'Настройки складов WB изменились. Обновите страницу и повторите отправку', sent }, 409);
              }
              const auditId = crypto.randomUUID();
              const { error: logError } = await sb.from('wb_stock_send_log').insert({
                id:auditId, client_id:clientId, warehouse_id:String(warehouseId),
                source:replenish?'replenish':manual?'manual':filter?'changed':'automatic',
                items:batch.map(x=>({...x,barcode:codes.get(x.chrtId),previous:current.get(x.chrtId)??null})),status:'pending'
              });
              if (logError) throw new Error('Не удалось записать отправку WB в журнал');
              resp = null;
              try {
              resp = await fetch(`${marketplace()}/api/v3/stocks/${warehouseId}`, {
                method: 'PUT',
                signal: AbortSignal.timeout(6000),
                headers: { Authorization: wbKey, 'Content-Type': 'application/json' },
                body: JSON.stringify({ stocks: batch }),
              });
              } finally {
                const {error: auditError}=await sb.from('wb_stock_send_log').update({
                  status:resp ? ([200,204].includes(resp.status)?'accepted':'rejected'):'unknown',
                  http_status:resp?.status??null,request_id:resp?.headers.get('x-request-id')?.slice(0,120)??null,
                  finished_at:new Date().toISOString()
                }).eq('id',auditId);
                if(auditError) console.error('WB audit incomplete',auditId);
              }
              if (resp.status === 200 || resp.status === 204) break;
              errText = await resp.text();
              if (resp.status === 409) {
                // Диагностика конфликта WB: сохраняем безопасную часть ответа без токенов.
                const safeWbError = errText.replace(/Bearer\\s+\\S+|eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_=-]+/gi, '[скрыто]').slice(0, 1200);
                console.warn('WB stock PUT conflict', { warehouseId, requestId: resp.headers.get('x-request-id'), body: safeWbError });
              }
              if (resp.status !== 409) break;
              let bad: string[] = [];
              try {
                const parsed = JSON.parse(errText);
                for (const e of (Array.isArray(parsed) ? parsed : [parsed])) {
                  if (e && e.code === 'CargoWarehouseRestrictionSGT' && Array.isArray(e.data)) {
                    bad = bad.concat(e.data.map((d: any) => String(d.chrtId)));
                  }
                }
              } catch (_e) {}
              if (!bad.length) break;
              bad.forEach((b) => skippedSgt.add(b));
              batch = batch.filter((s: any) => !skippedSgt.has(String(s.chrtId)));
            }
            const ok = !!resp && (resp.status === 200 || resp.status === 204);
            if (ok || (!batch.length && skippedSgt.size)) {
              skippedSgt.forEach(s => skippedAll.add(s));
              results.push({ warehouseId, ok: true, sent: batch.length, skipped: skippedSgt.size, lowStockMode: !isPrimary && baseStocks.some((s: any) => s.amount <= lowStockThreshold) });
            } else {
              results.push({ warehouseId, ok: false, status: resp?.status || null, error: errText.slice(0, 500) });
            }
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          results.push({ warehouseId, ok: false, error: message.slice(0, 250) });
        }
      }
      const failed = results.filter(r => !r.ok);
      if (failed.length) {
        const summary = failed.map(r => `склад ${r.warehouseId}: ${r.status ? 'WB '+r.status+' ' : ''}${r.error}`).join('; ');
        const error = `Не удалось обновить остатки на всех выбранных складах: ${summary}`;
        await recordStockFailure(error);
        return json({ ok: false, warehouses: results, error }, 502);
      }
      const mappingWarning = missingBarcodes.length ? `Штрихкоды без размера WB: ${missingBarcodes.length}` : null;
      // A filtered push cannot confirm that a previous error on another product is resolved.
      if (!filter) {
        await sb.from('clients').update({ wb_last_synced_at: new Date().toISOString(), wb_last_sync_error: mappingWarning }).eq('id', clientId);
      } else if (mappingWarning && !client.wb_last_sync_error) {
        await sb.from('clients').update({ wb_last_sync_error: mappingWarning }).eq('id', clientId);
      }
      return json({ ok: true, blocked, sent: results.reduce((sum, row) => sum + row.sent, 0), skipped: skippedAll.size, skippedSgtSizeIds: Array.from(skippedAll), missingBarcodes, warehouses: results, primaryWarehouseId, lowStockThreshold });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      if (recordStockFailure) await recordStockFailure(error);
      return json({ error }, 500);
    } finally {
      if (releaseLease) {
        try { await releaseLease(); } catch (e) { console.error('WB stock lease release:', e); }
      }
    }
  },
};
