// ТелеПак — отгрузка поставок FBS Wildberries: грузоместа, пункт отгрузки, передача в доставку
// Разворачивается в Supabase → Edge Functions под именем "wb-supply-ts"
//
// Что нужно WB для передачи поставки в доставку (для продавцов из РФ):
//  1) если поставка едет в ПВЗ/ППТ/ПФЦ — создать грузоместа (POST /api/v3/supplies/{id}/trbx) и наклеить QR на каждый короб;
//  2) указать пункт отгрузки, способ доставки и дату (PATCH /api/marketplace/v3/fbs/supplies/shipping-method);
//  3) передать в доставку (PATCH /api/v3/supplies/{id}/deliver). Без п.1–2 WB отвечает 409
//     (FulfillmentSupplyBoxesRequired / SupplyShippingRequired).
//
// Действия (action):
//  - info            → открытая поставка клиента (проверенная у WB), её данные, грузоместа, число заказов
//  - boxes           → только список грузомест
//  - shipping_points → пункты отгрузки для выбранной поставки, города и даты
//  - create_boxes    → создать N грузомест
//  - delete_boxes    → удалить грузоместа
//  - box_stickers    → QR-стикеры грузомест (base64)
//  - ship            → задать параметры отгрузки и передать поставку в доставку
// Параметр supplyId — работать именно с этой поставкой (у клиента их может быть несколько: основная, «Юрлица»,
// «Отложенные», перенесённые вручную). Без supplyId — основная открытая поставка клиента.
//
// Вызывать может только вошедший сотрудник (проверяется токен и право доступа).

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

const liveProject = () => new URL(Deno.env.get('SUPABASE_URL')!).hostname === 'mixsvqjlrifkcoeuuydc.supabase.co';
const marketplace = () => liveProject() ? 'https://marketplace-api.wildberries.ru' : 'https://marketplace-api-sandbox.wildberries.ru';

// Статусы проверки маркировки из ответа WB — по-русски
const DECISION_RU: Record<string, string> = {
  required: 'маркировка не закреплена за заданием',
  pending: 'проверка маркировки ещё идёт',
  sgtinInvalidFormat: 'неверный формат кода',
  sgtinNoGS: 'в коде нет разделителя GS',
  sgtinHasInvalidSymbols: 'в коде лишние символы или пробелы',
  sgtinHasNonLatinSymbols: 'в коде нелатинские символы',
  sgtinInvalidPattern: 'неверная структура кода',
  sgtinNotFound: 'код не найден в «Честном знаке»',
  sgtinEmitted: 'код эмитирован, но не введён в оборот',
  sgtinApplied: 'не пройден «ввод в оборот»',
  sgtinWrittenOff: 'код списан',
  sgtinRetired: 'код выбыл',
  sgtinWithdrawn: 'код выбыл',
  sgtinDisaggregation: 'код расформирован',
  sgtinDisaggregated: 'код расформирован',
  sgtinAppliedNotPaid: 'код не оплачен',
  imeiInvalidFormat: 'неверный формат IMEI',
  imeiAlreadySold: 'товар с этим IMEI уже продан',
  uinInvalidFormat: 'неверный формат УИН',
  uinNotFound: 'УИН не найден в ГИИС',
};

// Ошибка 409 при передаче в доставку — понятным языком
function explainDeliverError(body: any) {
  const code = body && body.code;
  const orders = ((body && body.data && body.data.orders) || []).map((o: any) => ({
    id: o.id,
    problems: (o.metaDetails || []).map((m: any) => `${m.key}: ${DECISION_RU[m.decision] || m.decision}`),
  }));
  switch (code) {
    case 'SupplyHasZeroOrders':
      return { error: 'В поставке нет сборочных заданий — добавьте хотя бы одно.', code };
    case 'FulfillmentSupplyBoxesRequired':
      return { error: 'Для отгрузки в выбранный пункт нужно создать хотя бы одно грузоместо и наклеить его QR на короб.', code };
    case 'SupplyShippingRequired':
      return { error: 'Укажите пункт отгрузки, способ доставки и дату.', code };
    case 'MetaValidationFail':
      return { error: `Маркировка не прошла проверку у заданий: ${orders.length}. Исправьте её и повторите.`, code, orders };
    default:
      return { error: (body && body.message) || 'WB отказал в передаче поставки в доставку.', code, orders };
  }
}

// Результат установки параметров отгрузки по конкретной поставке
function explainShippingDetail(detail: string) {
  switch (detail) {
    case 'InvalidShippingDt': return 'Неверная дата отгрузки (нужна сегодняшняя или будущая).';
    case 'SupplyAlreadyScanned': return 'Поставка уже отсканирована в пункте отгрузки — параметры менять нельзя.';
    case 'FulfillmentRequired': return 'Выбранный пункт не подходит для этой поставки (требуется услуга «Фулфилмент в СЦ»).';
    case 'NotFound': return 'Поставка не найдена у WB.';
    case 'IncorrectRequestBody': return 'WB не принял параметры отгрузки (проверьте пункт, способ и дату).';
    default: return `WB не принял параметры отгрузки: ${detail}`;
  }
}

// Открытая поставка клиента. Запись в нашей базе могла устареть (поставку закрыли в кабинете WB или в другой
// программе), поэтому проверяем у WB; если закрыта — отмечаем у себя и ищем актуальную открытую.
// purpose='b2b' — ищем только отдельную поставку «Юрлица», без поиска по списку WB.
async function resolveOpenSupply(sb: any, client: any, headers: any, purpose = 'main') {
  const { data: row } = await sb
    .from('wb_supplies').select('*')
    .eq('client_id', client.id).eq('status', 'open').eq('purpose', purpose)
    .limit(1).maybeSingle();
  if (row) {
    const r = await fetch(`${marketplace()}/api/v3/supplies/${row.id}`, { headers });
    if (r.ok) {
      const info = await r.json();
      if (info && info.done === false) return { id: row.id, info };
      await sb.from('wb_supplies').update({ status: 'closed', closed_at: (info && info.closedAt) || new Date().toISOString() }).eq('id', row.id);
    } else if (r.status === 404) {
      await sb.from('wb_supplies').update({ status: 'closed' }).eq('id', row.id);
    } else {
      return { id: row.id, info: null }; // WB временно не ответил — работаем с тем, что есть
    }
  }
  if (purpose !== 'main') return null;
  // отложенные и «юрлицо» (B2B) поставки — отдельные, основной не считаются
  const { data: holding } = await sb
    .from('wb_supplies').select('id')
    .eq('client_id', client.id).eq('status', 'open').in('purpose', ['holding', 'b2b']);
  const holdingIds = new Set((holding || []).map((h: any) => h.id));
  let next = 0;
  let open: any = null;
  for (let page = 0; page < 10; page++) {
    const r = await fetch(`${marketplace()}/api/v3/supplies?limit=1000&next=${next}`, { headers });
    if (!r.ok) break;
    const d = await r.json();
    const list = d.supplies || [];
    for (const s of list) if (s.done === false && !holdingIds.has(s.id)) open = s; // берём самую новую открытую
    if (!d.next || list.length === 0) break;
    next = d.next;
  }
  if (!open) return null;
  await sb.from('wb_supplies').upsert(
    { id: open.id, client_id: client.id, client_name: client.name, status: 'open', purpose: 'main' },
    { onConflict: 'id' },
  );
  return { id: open.id, info: open };
}

async function readBoxes(supplyId: string, headers: any) {
  const r = await fetch(`${marketplace()}/api/v3/supplies/${supplyId}/trbx`, { headers });
  if (!r.ok) return [];
  const d = await r.json();
  return d.trbxes || [];
}

async function readOrderIds(supplyId: string, headers: any): Promise<number[]> {
  const r = await fetch(`${marketplace()}/api/marketplace/v3/supplies/${supplyId}/order-ids`, { headers });
  if (!r.ok) return [];
  const d = await r.json();
  return d.orders || d.orderIds || [];
}

export default {
  async fetch(req: Request): Promise<Response> {
    if (req.method === 'OPTIONS') {
      return new Response('ok', { headers: corsHeaders });
    }

    try {
      const body = await req.json();
      const { clientId, action } = body;
      if (!clientId) return json({ error: 'clientId обязателен' }, 400);

      const url = Deno.env.get('SUPABASE_URL')!;
      const sb = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

      // доступ только у вошедших сотрудников: анонимный ключ сайта сюда не пропускается
      const token = (req.headers.get('Authorization') || '').replace(/^Bearer /i, '');
      const { data: userData, error: userErr } = await sb.auth.getUser(token);
      if (userErr || !userData || !userData.user) return json({ error: 'Нужен вход в систему' }, 401);
      const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: `Bearer ${token}` } } });
      const { data: isStaff } = await userClient.rpc('is_active_staff');
      if (!isStaff) return json({ error: 'Нет доступа' }, 403);

      const { data: client, error: clientErr } = await sb.from('clients').select('*').eq('id', clientId).single();
      if (clientErr || !client) return json({ error: 'Клиент не найден' }, 404);
      const wbKey = liveProject() ? client.wb_key : Deno.env.get('WMS_WB_TEST_TOKEN');
      if (!wbKey) return json({ error: 'Не настроен API-ключ Wildberries' }, 400);
      const headers = { Authorization: wbKey, 'Content-Type': 'application/json' };

      // ---------- пункты отгрузки ----------
      if (action === 'shipping_points') {
        const city = String(body.city || '').trim();
        const supplyId = String(body.supplyId || '').trim();
        // Старый интерфейс мог не отправить дату до обновления страницы.
        const shippingDt = body.shippingDt ?? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format(new Date());
        if (!supplyId) return json({ error: 'Выберите поставку WB' });
        if (!city) return json({ error: 'Укажите город отгрузки' });
        if (typeof shippingDt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(shippingDt)) return json({ error: 'Укажите дату отгрузки' });
        const params = new URLSearchParams({ city, shippingDt, officeType: 'sc,sw,pp,pfc,gpp' });
        const r = await fetch(`${marketplace()}/api/marketplace/v3/fbs/supplies/${encodeURIComponent(supplyId)}/shipping-points?${params}`, { headers });
        const text = await r.text();
        if (!r.ok) return json({ error: `WB (пункты отгрузки): ${r.status} ${text.slice(0, 300)}` });
        const d = JSON.parse(text);
        if (!Array.isArray(d.shippingPoints)) return json({ error: 'WB вернул неверный формат списка пунктов отгрузки' });
        const points = d.shippingPoints.filter((p: any) => Number.isSafeInteger(p?.id) && p.id > 0).map((p: any) => ({
          id: p.id, name: p.name, address: p.address, officeType: p.officeType, fulfillment: !!p.fulfillment, available: p.available !== false,
        }));
        return json({ points });
      }

      // ---------- всё про открытую поставку ----------
      let open: any = null;
      if (body.supplyId) {
        // явно указанная поставка (кнопка в строке поставки) — проверяем у WB, что она ещё открыта
        const sid = String(body.supplyId);
        const r = await fetch(`${marketplace()}/api/v3/supplies/${encodeURIComponent(sid)}`, { headers });
        if (!r.ok) return json({ error: `WB: поставка ${sid} не найдена (${r.status})` });
        const info = await r.json();
        if (info && info.done !== false) {
          await sb.from('wb_supplies').update({ status: 'closed', closed_at: new Date().toISOString() }).eq('id', sid);
          return json({ error: `Поставка ${sid} уже закрыта у WB` });
        }
        open = { id: sid, info };
      } else {
        open = await resolveOpenSupply(sb, client, headers, body.purpose === 'b2b' ? 'b2b' : 'main');
      }

      if (action === 'info') {
        if (!open) return json({ supply: null, trbxes: [], orderIds: [] });
        const [trbxes, orderIds] = await Promise.all([readBoxes(open.id, headers), readOrderIds(open.id, headers)]);
        const i = open.info || {};
        return json({
          supply: {
            id: open.id, name: i.name || null, cargoType: i.cargoType || 1, createdAt: i.createdAt || null,
            isPickupPointShipmentAllowed: i.isPickupPointShipmentAllowed !== false,
            recommendedWhId: i.recommendedWhId || null,
            shippingType: i.shippingType || null, shippingPointId: i.shippingPointId || null, shippingDt: i.shippingDt || null,
          },
          trbxes, orderIds,
        });
      }

      if (!open) return json({ error: 'У клиента нет открытой поставки в WB' });

      if (action === 'boxes') {
        return json({ supplyId: open.id, trbxes: await readBoxes(open.id, headers) });
      }

      // ---------- создать грузоместа ----------
      if (action === 'create_boxes') {
        const amount = Math.max(1, Math.min(1000, Number(body.amount) || 1));
        const r = await fetch(`${marketplace()}/api/v3/supplies/${open.id}/trbx`, { method: 'POST', headers, body: JSON.stringify({ amount }) });
        const text = await r.text();
        if (!r.ok) return json({ error: `WB (создание грузомест): ${r.status} ${text.slice(0, 300)}` });
        const d = JSON.parse(text);
        return json({ trbxIds: d.trbxIds || [], supplyId: open.id });
      }

      // ---------- удалить грузоместа ----------
      if (action === 'delete_boxes') {
        const trbxIds = body.trbxIds || [];
        if (!trbxIds.length) return json({ error: 'Не указаны грузоместа' });
        const r = await fetch(`${marketplace()}/api/v3/supplies/${open.id}/trbx`, { method: 'DELETE', headers, body: JSON.stringify({ trbxIds }) });
        if (!r.ok) return json({ error: `WB (удаление грузомест): ${r.status} ${(await r.text()).slice(0, 300)}` });
        return json({ ok: true });
      }

      // ---------- QR-стикеры грузомест ----------
      if (action === 'box_stickers') {
        const trbxIds = body.trbxIds || [];
        if (!trbxIds.length) return json({ error: 'Не указаны грузоместа' });
        const type = ['svg', 'png', 'zplv', 'zplh'].includes(body.stickerType) ? body.stickerType : 'svg';
        const r = await fetch(`${marketplace()}/api/v3/supplies/${open.id}/trbx/stickers?type=${type}`, { method: 'POST', headers, body: JSON.stringify({ trbxIds }) });
        const text = await r.text();
        if (!r.ok) return json({ error: `WB (стикеры грузомест): ${r.status} ${text.slice(0, 300)}` });
        const d = JSON.parse(text);
        return json({ stickers: d.stickers || [], type });
      }

      // ---------- параметры отгрузки + передача в доставку ----------
      if (action === 'ship') {
        const { shippingType, shippingDt, shippingPointId } = body;
        if (!['selfShipping', 'transportCompany'].includes(shippingType)) return json({ error: 'Выберите способ доставки до пункта отгрузки' });
        if (!shippingDt || !shippingPointId) return json({ error: 'Укажите дату и пункт отгрузки' });

        const setResp = await fetch(`${marketplace()}/api/marketplace/v3/fbs/supplies/shipping-method`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ data: [{ supplyId: open.id, shippingType, shippingDt, shippingPointId: Number(shippingPointId) }] }),
        });
        const setText = await setResp.text();
        if (!setResp.ok) {
          let msg = `WB (параметры отгрузки): ${setResp.status}`;
          try { const eb = JSON.parse(setText); msg = eb.code === 'WaybillUUIDConflict' ? 'Накладная уже используется в другой поставке.' : (eb.message || eb.detail || msg); } catch (_e) { msg += ' ' + setText.slice(0, 200); }
          return json({ error: msg, step: 'shipping' });
        }
        const setData = JSON.parse(setText || '{}');
        const first = (setData.results || [])[0];
        if (first && first.error) return json({ error: explainShippingDetail(first.error.detail), code: first.error.detail, step: 'shipping' });

        const delResp = await fetch(`${marketplace()}/api/v3/supplies/${open.id}/deliver`, { method: 'PATCH', headers });
        if (delResp.status === 204 || delResp.ok) {
          await sb.from('wb_supplies').update({ status: 'closed', closed_at: new Date().toISOString() }).eq('id', open.id);
          return json({ ok: true, supplyId: open.id });
        }
        const delText = await delResp.text();
        let eb: any = null;
        try { eb = JSON.parse(delText); } catch (_e) { /* ответ не JSON */ }
        if (delResp.status === 409 && eb) return json({ ...explainDeliverError(eb), step: 'deliver' });
        return json({ error: `WB (передача в доставку): ${delResp.status} ${(eb && eb.message) || delText.slice(0, 200)}`, step: 'deliver' });
      }

      return json({ error: 'Неизвестное действие: ' + action }, 400);
    } catch (e) {
      return json({ error: String(e) }, 500);
    }
  },
};
