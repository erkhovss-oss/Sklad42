import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const api = "https://supplies-api.wildberries.ru/api/v1/supplies";
const listSize = 1000;
const goodsSize = 100;

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

type WbRecord = Record<string, unknown>;
function record(value: unknown): value is WbRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function pick(source: WbRecord, fields: string[]) {
  return Object.fromEntries(fields.map((field) => [field, source[field]]));
}
const dates = ["createDate", "supplyDate", "factDate", "updatedDate"];
const supplyFields = ["supplyID", "preorderID", "statusID", "boxTypeID", "isBoxOnPallet", ...dates];
const detailFields = [
  ...supplyFields, "warehouseName", "actualWarehouseName", "transitWarehouseName",
  "quantity", "unloadingQuantity", "acceptedQuantity", "readyForSaleQuantity",
  "depersonalizedQuantity", "discrepancies", "correctedQuantity", "acceptanceCost",
  "paidAcceptanceCoefficient", "rejectReason", "storageCoef", "deliveryCoef",
];
const goodsFields = [
  "barcode", "vendorCode", "nmID", "needKiz", "techSize", "color", "tnved",
  "quantity", "unloadingQuantity", "acceptedQuantity", "readyForSaleQuantity", "correctedQuantity",
];

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return json({ error: "Используйте POST" }, 405);

  const authorization = request.headers.get("Authorization");
  if (!authorization || !/^Bearer\s+\S+$/i.test(authorization)) {
    return json({ error: "Войдите в WMS" }, 401);
  }

  const body: unknown = await request.json().catch(() => null);
  if (!record(body) || typeof body.clientId !== "string" || !body.clientId || body.clientId.length > 100) {
    return json({ error: "Выберите клиента" }, 400);
  }
  const { clientId, action, id, isPreorderID = false, offset = 0 } = body;
  if (typeof action !== "string" || !["list", "details", "goods", "package"].includes(action)) {
    return json({ error: "Неизвестное действие ФБО" }, 400);
  }
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 ||
      (action !== "list" && (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 ||
        typeof isPreorderID !== "boolean" || (action === "package" && isPreorderID)))) {
    return json({ error: "Некорректный номер поставки или страницы" }, 400);
  }

  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const employee = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authorization } },
    });
    const { data: user, error: authError } = await employee.auth.getUser();
    if (authError || !user?.user) return json({ error: "Войдите в WMS" }, 401);

    const { data: allowed, error: permissionError } = await employee.rpc("has_permission", { permission_name: "fbo" });
    if (permissionError) return json({ error: "Не удалось проверить доступ к ФБО" }, 503);
    if (allowed !== true) return json({ error: "Нет доступа к поставкам ФБО" }, 403);
    // WB does not document a sandbox for these endpoints.
    if (new URL(url).hostname !== "mixsvqjlrifkcoeuuydc.supabase.co") {
      return json({ error: "В этой среде ФБО WB доступно только с тестовыми данными" }, 503);
    }

    const db = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: client, error: clientError } = await db.from("clients").select("wb_key,wb_connected")
      .eq("id", clientId).maybeSingle();
    if (clientError) return json({ error: "Не удалось прочитать подключение клиента" }, 503);
    if (!client) return json({ error: "Клиент не найден" }, 404);
    if (!client.wb_connected || !client.wb_key?.trim()) {
      return json({ error: "У клиента нужен токен WB с категорией «Поставки»" }, 422);
    }

    const limit = action === "list" ? listSize : goodsSize;
    const target = new URL(action === "list" ? api : api + "/" + id +
      (action === "details" ? "" : "/" + action));
    if (action === "list" || action === "goods") {
      target.searchParams.set("limit", String(limit));
      target.searchParams.set("offset", String(offset));
    }
    if (action === "details" || action === "goods") target.searchParams.set("isPreorderID", String(isPreorderID));
    const response = await fetch(target, {
      method: action === "list" ? "POST" : "GET",
      headers: { Authorization: client.wb_key.trim(), "Content-Type": "application/json" },
      body: action === "list" ? "{}" : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    if (response.status === 401 || response.status === 403) {
      return json({ error: "WB отклонил токен клиента. Проверьте срок действия и категорию «Поставки»" }, 422);
    }
    if (response.status === 429) {
      const header = response.headers.get("X-Ratelimit-Retry") ?? response.headers.get("Retry-After");
      const seconds = Number(header) || (Date.parse(header || "") - Date.now()) / 1000;
      const wait = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null;
      return json({ error: wait ? "Лимит WB. Повторите через " + wait + " сек." : "Лимит WB. Повторите позже." }, 429);
    }
    if (response.status === 404) return json({ error: "WB не нашёл данные этой поставки" }, 404);
    if (response.status === 402) return json({ error: "WB требует оплату доступа к этому методу API" }, 422);
    if (!response.ok) return json({ error: "Не удалось получить данные ФБО от WB (" + response.status + ")" }, 502);

    const data: unknown = response.status === 204 && action === "package" ? [] : await response.json();
    if (action === "details" && record(data)) return json({ detail: pick(data, detailFields) });
    if (!Array.isArray(data) || !data.every(record) || action === "details") {
      return json({ error: "WB вернул неожиданный формат данных ФБО" }, 502);
    }
    if (action === "package") {
      return json({ rows: data.map((box) => ({
        ...pick(box, ["packageCode", "packageId", "quantity"]),
        barcodes: Array.isArray(box.barcodes)
          ? box.barcodes.filter(record).map((row) => pick(row, ["barcode", "quantity"])) : [],
      })) });
    }
    return json({
      rows: data.map((row) => pick(row, action === "list" ? supplyFields : goodsFields)),
      nextOffset: data.length === limit ? offset + data.length : null,
    });
  } catch (error) {
    console.warn("WB FBO request failed", { action, type: error instanceof Error ? error.name : "unknown" });
    return json({ error: "Не удалось получить данные ФБО. Повторите запрос позже." }, 502);
  }
});
