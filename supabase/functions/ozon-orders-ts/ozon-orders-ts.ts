// ТелеПак — серверная функция работы с Ozon (FBS)
// Действия (action): list_warehouses, list_products, fetch_new, sync_order_statuses, ship, cancel_reasons, cancel, get_sticker, push_stocks, set_stock_transfer
//
// Проверено вживую (27.10.2026) на ключе клиента: /v4/posting/fbs/list (statuses+since/to, cursor), /v3/posting/fbs/get,
// /v4/posting/fbs/ship (старый /v2/.../ship — 404), /v2/posting/fbs/cancel, /v2/posting/fbs/cancel-reason/list, /v3/product/list, /v3/product/info/list,
// /v3/posting/fbs/package-label/create + /v2/.../package-label/get. /v3/posting/fbs/unfulfilled/list — 404 (убран), /v4/.../exemplar/set — obsolete → v6.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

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

const OZON = 'https://api-seller.ozon.ru';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function pickWarehouses(data: any): any[] {
  if (!data) return [];
  if (Array.isArray(data.warehouses)) return data.warehouses;
  if (Array.isArray(data.result)) return data.result;
  if (data.result && Array.isArray(data.result.warehouses)) return data.result.warehouses;
  return [];
}

function findFileContent(o: any): string | null {
  if (!o || typeof o !== 'object') return null;
  for (const k of ['file_content', 'content', 'file', 'pdf']) {
    if (typeof o[k] === 'string' && o[k].length > 100) return o[k];
  }
  for (const v of Object.values(o)) {
    const r = findFileContent(v);
    if (r) return r;
  }
  return null;
}

async function triggerImmediateStockPush(sb: any, clientId: string) {
  const base = Deno.env.get('SUPABASE_URL');
  const auth = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`,
    apikey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  };
  const { data: freshClient } = await sb
    .from('clients')
    .select('wb_connected, wb_auto_sync, wb_warehouse_id, ozon_connected, ozon_auto_sync, ozon_warehouse_id')
    .eq('id', clientId)
    .single();
  if (!freshClient) return;

  const tasks: Promise<any>[] = [];
  if (freshClient.ozon_connected && freshClient.ozon_warehouse_id && freshClient.ozon_auto_sync === true) {
    tasks.push(
      fetch(`${base}/functions/v1/ozon-orders-ts`, {
        method: 'POST', headers: auth, body: JSON.stringify({ clientId, action: 'push_stocks' }),
      }).catch(() => {})
    );
  }
  if (freshClient.wb_connected && freshClient.wb_warehouse_id && freshClient.wb_auto_sync !== false) {
    tasks.push(
      fetch(`${base}/functions/v1/wb-sync-stocks-ts`, {
        method: 'POST', headers: auth, body: JSON.stringify({ clientId, action: 'push_stocks' }),
      }).catch(() => {})
    );
  }
  await Promise.all(tasks);
}

export default {
  async fetch(req: Request): Promise<Response> {
    if (req.method === 'OPTIONS') {
      return new Response('ok', { headers: corsHeaders });
    }

    let releaseStockLease: (() => Promise<void>) | undefined;
    try {
      const { clientId, action, postingNumber, postingNumbers, cancelReasonId, cancelReasonMessage, kizCodes, enabled, key, sellerId } = await req.json();
      if (!clientId) return json({ error: 'clientId обязателен' }, 400);

      const url = Deno.env.get('SUPABASE_URL')!;
      const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
      const sb = createClient(url, serviceKey);
      if (action === 'push_stocks' || action === 'set_stock_transfer' || action === 'save_credentials') {
        if (typeof clientId !== 'string') return json({ error: 'Некорректный ID клиента' }, 400);
        const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
        if (!token) return json({ error: 'Требуется авторизация' }, 401);
        if (action !== 'push_stocks' || token !== serviceKey) {
          const user = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
            global: { headers: { Authorization: 'Bearer ' + token } },
          });
          const { data: canManageClients } = await user.rpc('has_permission', { permission_name: 'clients' });
          const canSend = action === 'push_stocks' && canManageClients !== true
            ? (await user.rpc('has_permission', { permission_name: 'inventory' })).data : false;
          if (canManageClients !== true && canSend !== true) return json({ error: 'Нет доступа к настройкам остатков Ozon' }, 403);
        }
        if (action === 'set_stock_transfer' && typeof enabled !== 'boolean') {
          return json({ error: 'Укажите новое состояние передачи остатков' }, 400);
        }
        // The separate Ozon key serializes switching and sending without blocking WB.
        const leaseKey = 'ozon:' + clientId;
        const lease = crypto.randomUUID();
        const { data: claimed, error } = await sb.rpc('claim_wb_stock_sync', { p_client_id: leaseKey, p_lease: lease });
        if (error) return json({ error: 'Не удалось проверить состояние передачи остатков Ozon' }, 500);
        if (!claimed) return json({ error: 'Остатки Ozon сейчас отправляются или настройки меняются. Повторите через несколько секунд' }, 409);
        releaseStockLease = async () => {
          const { error } = await sb.from('wb_stock_sync_leases').delete().eq('client_id', leaseKey).eq('lease', lease);
          if (error) console.error('Could not release Ozon stock lease', error.code);
        };
      }

      const { data: client, error: clientErr } = await sb.from('clients').select('*').eq('id', clientId).single();
      if (clientErr || !client) return json({ error: 'Клиент не найден' }, 404);
      if (action === 'save_credentials') {
        if (typeof key !== 'string' || typeof sellerId !== 'string' || Boolean(key.trim()) !== Boolean(sellerId.trim())) {
          return json({ error: 'Укажите Client-Id и API-ключ Ozon' }, 400);
        }
        const { error } = await sb.from('clients').update({
          ozon_client_id: sellerId.trim(), ozon_key: key.trim(), ozon_connected: Boolean(key.trim()), ozon_auto_sync: false,
        }).eq('id', clientId);
        if (error) return json({ error: 'Не удалось сохранить подключение Ozon' }, 500);
        return json({ ok: true, enabled: false });
      }
      if (action === 'set_stock_transfer') {
        if (enabled && (!client.ozon_connected || !client.ozon_warehouse_id || !client.ozon_client_id || !client.ozon_key)) {
          return json({ error: 'Подключите Ozon и выберите склад' }, 400);
        }
        const { error } = await sb.from('clients').update({ ozon_auto_sync: enabled }).eq('id', clientId);
        if (error) return json({ error: 'Не удалось сохранить настройку передачи остатков Ozon' }, 500);
        return json({ ok: true, enabled });
      }
      if (action === 'push_stocks' && (client.ozon_auto_sync !== true || !client.ozon_connected)) {
        return json({ error: 'Передача остатков на Ozon выключена' }, 409);
      }
      if (!client.ozon_client_id || !client.ozon_key) {
        return json({ error: 'У клиента не сохранены Client-Id и/или API-ключ Ozon' }, 400);
      }

      const headers = {
        'Client-Id': String(client.ozon_client_id),
        'Api-Key': client.ozon_key,
        'Content-Type': 'application/json',
      };

      // ---------- список складов клиента у Ozon (v2, постранично по cursor) ----------
      if (action === 'list_warehouses') {
        const all: any[] = [];
        let cursor = '';
        for (let page = 0; page < 20; page++) {
          const body: Record<string, unknown> = { limit: 100, cursor };
          const resp = await fetch(`${OZON}/v2/warehouse/list`, { method: 'POST', headers, body: JSON.stringify(body) });
          const text = await resp.text();
          if (!resp.ok) return json({ error: `Ozon (список складов): ${resp.status} ${text.slice(0, 400)}` }, 502);
          let data: any = {};
          try { data = JSON.parse(text); } catch (_e) { return json({ error: 'Ozon (список складов): неожиданный ответ ' + text.slice(0, 200) }, 502); }
          const part = pickWarehouses(data);
          all.push(...part);
          const next = data.cursor ?? data.result?.cursor ?? '';
          const hasNext = data.has_next ?? data.result?.has_next ?? !!next;
          if (!part.length || !hasNext || !next || next === cursor) break;
          cursor = String(next);
        }
        const warehouses = all.map((w: any) => ({
          ...w,
          warehouse_id: w.warehouse_id ?? w.id ?? w.warehouseId,
          name: w.name ?? w.title ?? String(w.warehouse_id ?? w.id ?? ''),
        })).filter((w: any) => w.warehouse_id != null);
        return json({ warehouses });
      }

      // ---------- карточки товаров продавца ----------
      if (action === 'list_products') {
        const offerIds: string[] = [];
        let lastId = '';
        for (let page = 0; page < 30; page++) {
          const resp = await fetch(`${OZON}/v3/product/list`, {
            method: 'POST', headers,
            body: JSON.stringify({ filter: { visibility: 'ALL' }, last_id: lastId, limit: 1000 }),
          });
          const text = await resp.text();
          if (!resp.ok) return json({ error: `Ozon (список товаров): ${resp.status} ${text.slice(0, 400)}` }, 502);
          const data = JSON.parse(text);
          const items: any[] = data.result?.items || data.items || [];
          items.forEach((it) => { if (it.offer_id) offerIds.push(String(it.offer_id)); });
          const nextId = data.result?.last_id ?? data.last_id ?? '';
          if (!items.length || !nextId || nextId === lastId) break;
          lastId = String(nextId);
          await sleep(300);
        }
        const products: any[] = [];
        for (let i = 0; i < offerIds.length; i += 500) {
          const chunk = offerIds.slice(i, i + 500);
          const resp = await fetch(`${OZON}/v3/product/info/list`, {
            method: 'POST', headers, body: JSON.stringify({ offer_id: chunk }),
          });
          const text = await resp.text();
          if (!resp.ok) return json({ error: `Ozon (данные товаров): ${resp.status} ${text.slice(0, 400)}`, loadedOffers: offerIds.length }, 502);
          const data = JSON.parse(text);
          const items: any[] = data.items || data.result?.items || [];
          for (const it of items) {
            const codes = new Set<string>();
            if (Array.isArray(it.barcodes)) it.barcodes.forEach((b: any) => b && codes.add(String(b)));
            if (it.barcode) codes.add(String(it.barcode));
            const sku = it.sku ?? (Array.isArray(it.sources) && it.sources[0] ? it.sources[0].sku : null);
            products.push({
              offer_id: String(it.offer_id),
              product_id: it.id ?? it.product_id ?? null,
              sku: sku ?? null,
              name: it.name ?? '',
              barcodes: Array.from(codes),
            });
          }
          await sleep(300);
        }
        return json({ products, total: offerIds.length });
      }

      // ---------- новые отправления (awaiting_packaging): /v4/posting/fbs/list, постранично по cursor ----------
      if (action === 'fetch_new') {
        const now = Date.now();
        const since = new Date(now - 30 * 86400000).toISOString();
        const to = new Date(now + 3 * 86400000).toISOString();
        const whId = client.ozon_warehouse_id ? String(client.ozon_warehouse_id) : '';

        let fetched = 0;
        let newlyInserted = 0;
        let cursor = '';
        for (let page = 0; page < 30; page++) {
          const body: Record<string, unknown> = {
            dir: 'ASC',
            filter: { statuses: ['awaiting_packaging'], since, to },
            limit: 100,
          };
          if (cursor) body.cursor = cursor;
          const resp = await fetch(`${OZON}/v4/posting/fbs/list`, { method: 'POST', headers, body: JSON.stringify(body) });
          const text = await resp.text();
          if (!resp.ok) return json({ error: `Ozon ответил ошибкой (${resp.status}): ${text.slice(0, 400)}` }, 502);
          const data = JSON.parse(text);
          const postings: any[] = data.postings || data.result?.postings || [];
          if (!postings.length) break;

          for (const p of postings) {
            if ((p.status || '') !== 'awaiting_packaging') continue;
            const pwh = p.delivery_method?.warehouse_id != null ? String(p.delivery_method.warehouse_id) : '';
            if (whId && pwh && pwh !== whId) continue;
            const product = (p.products && p.products[0]) || {};
            const priceRaw = product.price && typeof product.price === 'object' ? product.price.amount : product.price;
            const needMark = Array.isArray(p.requirements?.products_requiring_mandatory_mark) && p.requirements.products_requiring_mandatory_mark.length > 0;
            const { error: upErr, count } = await sb.from('ozon_orders').upsert(
              {
                posting_number: p.posting_number,
                client_id: clientId,
                client_name: client.name,
                sku: product.sku ?? null,
                article: product.offer_id ?? null,
                barcode: null,
                name: product.name ?? '',
                price: priceRaw ? Number(priceRaw) : null,
                qty: product.quantity ?? 1,
                status: p.status ?? 'awaiting_packaging',
                requires_kiz: needMark,
                warehouse_id: 'MAIN',
                ozon_warehouse_id: p.delivery_method?.warehouse_id ?? null,
                shipment_date: p.shipment_date ?? null,
                order_created_at: p.in_process_at ?? null,
              },
              { onConflict: 'posting_number', ignoreDuplicates: true, count: 'exact' }
            );
            if (upErr) return json({ error: 'Не удалось сохранить отправление: ' + upErr.message, fetched, newlyInserted }, 500);
            if (count) newlyInserted += count;
            fetched++;
          }

          const next = data.cursor ?? data.result?.cursor ?? '';
          const hasNext = data.has_next ?? data.result?.has_next ?? false;
          if (!hasNext || !next || next === cursor) break;
          cursor = String(next);
          await sleep(200);
        }
        if (newlyInserted > 0) {
          await triggerImmediateStockPush(sb, clientId);
        }
        return json({ fetched, newlyInserted });
      }

      // ---------- обновить статусы незавершённых локальных отправлений ----------
      if (action === 'sync_order_statuses') {
        const { data: localOrders, error: locErr } = await sb
          .from('ozon_orders')
          .select('posting_number, status')
          .eq('client_id', clientId)
          .not('status', 'in', '("delivered","cancelled")');
        if (locErr) return json({ error: 'Не удалось прочитать заказы из базы' }, 500);
        if (!localOrders || !localOrders.length) return json({ updated: 0, total: 0, changed: [] });

        let updated = 0;
        const changed: any[] = [];
        for (const local of localOrders) {
          const resp = await fetch(`${OZON}/v3/posting/fbs/get`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ posting_number: local.posting_number, with: { analytics_data: false, financial_data: false } }),
          });
          if (!resp.ok) continue;
          const data = JSON.parse(await resp.text());
          const newStatus = data.result?.status;
          if (!newStatus) continue;
          if (newStatus !== local.status) {
            changed.push({ postingNumber: local.posting_number, from: local.status, to: newStatus });
          }
          const { error: updErr } = await sb.from('ozon_orders').update({ status: newStatus }).eq('posting_number', local.posting_number);
          if (!updErr) updated++;
          await sleep(150);
        }
        return json({ updated, total: localOrders.length, changed });
      }

      // ---------- подтвердить сборку/отгрузку отправления (/v4/posting/fbs/ship) ----------
      if (action === 'ship') {
        if (!postingNumber) return json({ error: 'postingNumber обязателен' }, 400);

        // состав отправления берём у Ozon — для ship и для маркировки нужен sku каждой позиции
        const gr = await fetch(`${OZON}/v3/posting/fbs/get`, {
          method: 'POST', headers,
          body: JSON.stringify({ posting_number: postingNumber, with: { analytics_data: false, financial_data: false } }),
        });
        const gt = await gr.text();
        if (!gr.ok) return json({ error: `Ozon (данные отправления): ${gr.status} ${gt.slice(0, 300)}` }, 502);
        const posting = JSON.parse(gt).result || {};
        const prods: any[] = posting.products || [];
        if (!prods.length) return json({ error: 'Ozon не вернул состав отправления' }, 502);

        let kizWarning: string | undefined;
        if (kizCodes && kizCodes.length) {
          try {
            const exResp = await fetch(`${OZON}/v6/fbs/posting/product/exemplar/set`, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                posting_number: postingNumber,
                products: [{ product_id: prods[0].sku, exemplars: kizCodes.map((code: string) => ({ mandatory_mark: code })) }],
              }),
            });
            if (!exResp.ok) {
              kizWarning = `Маркировка не прикрепилась (${exResp.status}): ${(await exResp.text()).slice(0, 300)}`;
            }
          } catch (e) {
            kizWarning = 'Маркировка не прикрепилась: ' + String(e);
          }
        }

        const resp = await fetch(`${OZON}/v4/posting/fbs/ship`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            posting_number: postingNumber,
            packages: [{ products: prods.map((p: any) => ({ product_id: p.sku, quantity: p.quantity ?? 1 })) }],
          }),
        });
        const text = await resp.text();
        if (!resp.ok) return json({ error: `Ozon (подтверждение сборки): ${resp.status} ${text.slice(0, 400)}`, kizWarning }, 502);

        await sb.from('ozon_orders').update({ status: 'awaiting_deliver' }).eq('posting_number', postingNumber);
        return json({ ok: true, warning: kizWarning });
      }

      // ---------- список причин отмены ----------
      if (action === 'cancel_reasons') {
        if (!postingNumber) return json({ error: 'postingNumber обязателен' }, 400);
        const resp = await fetch(`${OZON}/v2/posting/fbs/cancel-reason/list`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ related_posting_numbers: [postingNumber] }),
        });
        const text = await resp.text();
        if (!resp.ok) return json({ error: `Ozon (причины отмены): ${resp.status} ${text}` }, 502);
        const data = JSON.parse(text);
        return json({ reasons: data.result || [] });
      }

      // ---------- отменить отправление ----------
      if (action === 'cancel') {
        if (!postingNumber || !cancelReasonId) return json({ error: 'postingNumber и cancelReasonId обязательны' }, 400);
        const resp = await fetch(`${OZON}/v2/posting/fbs/cancel`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            posting_number: postingNumber,
            cancel_reason_id: Number(cancelReasonId),
            cancel_reason_message: cancelReasonMessage || 'Отменено продавцом',
          }),
        });
        if (!resp.ok) {
          const t = await resp.text();
          return json({ error: `Ozon ответил ошибкой (${resp.status}): ${t}` }, 502);
        }
        await sb.from('ozon_orders').update({ status: 'cancelled' }).eq('posting_number', postingNumber);
        await triggerImmediateStockPush(sb, clientId);
        return json({ ok: true });
      }

      // ---------- этикетка(и) отправлений (PDF) ----------
      if (action === 'get_sticker') {
        const ids: string[] = postingNumbers && postingNumbers.length ? postingNumbers : (postingNumber ? [postingNumber] : []);
        if (!ids.length) return json({ error: 'postingNumber или postingNumbers обязательны' }, 400);

        let newFlowError = '';
        try {
          const cr = await fetch(`${OZON}/v3/posting/fbs/package-label/create`, {
            method: 'POST', headers, body: JSON.stringify({ posting_number: ids }),
          });
          const ct = await cr.text();
          if (!cr.ok) throw new Error(`create ${cr.status} ${ct.slice(0, 300)}`);
          const cd = JSON.parse(ct);
          const tasks: any[] = cd.result?.tasks || cd.tasks || (cd.result?.task_id ? [cd.result] : []);
          const taskIds = tasks.map((t: any) => t.task_id).filter((x: any) => x != null);
          if (!taskIds.length) throw new Error('Ozon не вернул номер задания: ' + ct.slice(0, 200));

          const files: string[] = [];
          for (const taskId of taskIds) {
            let got: string | null = null;
            let lastTxt = '';
            for (let attempt = 0; attempt < 8 && !got; attempt++) {
              if (attempt > 0) await sleep(1200);
              const gr = await fetch(`${OZON}/v2/posting/fbs/package-label/get`, {
                method: 'POST', headers, body: JSON.stringify({ task_id: taskId }),
              });
              const ctype = gr.headers.get('content-type') || '';
              if (gr.ok && /pdf|octet-stream/i.test(ctype)) {
                got = arrayBufferToBase64(await gr.arrayBuffer());
                break;
              }
              lastTxt = await gr.text();
              if (!gr.ok) throw new Error(`get ${gr.status} ${lastTxt.slice(0, 300)}`);
              try { got = findFileContent(JSON.parse(lastTxt)); } catch (_e) { /* ещё не готово */ }
            }
            if (!got) throw new Error('этикетка не готова: ' + lastTxt.slice(0, 200));
            files.push(got);
          }
          return json({ file: files[0], files, format: 'pdf' });
        } catch (e) {
          newFlowError = String((e as any)?.message || e);
        }

        const resp = await fetch(`${OZON}/v2/posting/fbs/package-label`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ posting_number: ids }),
        });
        if (!resp.ok) {
          const t = await resp.text();
          return json({ error: `Ozon (этикетка): новый метод — ${newFlowError}; старый метод — ${resp.status} ${t.slice(0, 300)}` }, 502);
        }
        const buf = await resp.arrayBuffer();
        return json({ file: arrayBufferToBase64(buf), format: 'pdf' });
      }

      // ---------- отправка остатков на Ozon ----------
      if (action === 'push_stocks') {
        if (!client.ozon_warehouse_id) {
          return json({ error: 'У клиента не указан ID склада Ozon' }, 400);
        }

        const { data: pushRows, error: availErr } = await sb.rpc('get_ozon_push_stock', { p_client_name: client.name });
        if (availErr) return json({ error: 'Не удалось рассчитать доступный остаток: ' + availErr.message }, 500);

        const rows = (pushRows || []).filter((r: any) => r.offer_id);
        if (!rows.length) {
          return json({ error: 'Нечего отправлять: нет связанных товаров Ozon. Загрузите карточки Ozon в карточке клиента и сопоставьте их с товарами в остатках' }, 400);
        }

        const results: any[] = [];
        let pushError: string | null = null;
        for (let i = 0; i < rows.length; i += 100) {
          const { data: current, error } = await sb.from('clients')
            .select('ozon_auto_sync,ozon_connected,ozon_warehouse_id').eq('id', clientId).single();
          if (error || !current) return json({ error: 'Не удалось проверить актуальные настройки остатков Ozon' }, 500);
          if (current.ozon_auto_sync !== true || !current.ozon_connected) {
            return json({ error: 'Передача остатков на Ozon выключена' }, 409);
          }
          if (String(current.ozon_warehouse_id) !== String(client.ozon_warehouse_id)) {
            return json({ error: 'Склад Ozon изменился. Повторите отправку' }, 409);
          }
          const chunk = rows.slice(i, i + 100).map((r: any) => ({
            offer_id: r.offer_id,
            stock: r.ozon_available,
            warehouse_id: Number(client.ozon_warehouse_id),
          }));
          const resp = await fetch(`${OZON}/v2/products/stocks`, {
            method: 'POST',
            signal: AbortSignal.timeout(6000),
            headers,
            body: JSON.stringify({ stocks: chunk }),
          });
          const text = await resp.text();
          if (!resp.ok) {
            pushError = `Ozon (отправка остатков): ${resp.status} ${text}`;
            break;
          }
          const data = JSON.parse(text);
          results.push(...(data.result || []));
        }

        if (pushError) {
          await sb.from('clients').update({ ozon_last_sync_error: pushError.slice(0, 500) }).eq('id', clientId);
          return json({ error: pushError }, 502);
        }
        await sb.from('clients').update({ ozon_last_synced_at: new Date().toISOString(), ozon_last_sync_error: null }).eq('id', clientId);

        const failed = results.filter((r: any) => r.updated === false);
        return json({ ok: true, sent: rows.length, failed: failed.length, failedDetails: failed.slice(0, 10) });
      }

      return json({ error: 'Неизвестное действие: ' + action }, 400);
    } catch (e) {
      return json({ error: String(e) }, 500);
    } finally {
      if (releaseStockLease) {
        try { await releaseStockLease(); } catch { console.error('Could not release Ozon stock lease'); }
      }
    }
  },
};
