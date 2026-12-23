import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const liveProject = () => new URL(Deno.env.get('SUPABASE_URL')!).hostname === 'mixsvqjlrifkcoeuuydc.supabase.co';
const marketplace = () => liveProject()
  ? 'https://marketplace-api.wildberries.ru'
  : 'https://marketplace-api-sandbox.wildberries.ru';
const sellerToken = (stored: string | null) => liveProject()
  ? stored : Deno.env.get('WMS_WB_TEST_TOKEN');
const CORS = { "Access-Control-Allow-Origin":"*", "Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods":"POST, OPTIONS" };
const json = (v:unknown,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{...CORS,"Content-Type":"application/json"}});
const errText = async (r:Response)=>{const t=await r.text();return t.slice(0,1200)||r.statusText};
class WbRateLimitError extends Error {
 constructor(readonly retryAfterSeconds:number){ super(`WB 429: превышен лимит запросов. Повтор через ${retryAfterSeconds} с или позже`); }
}
const canceledWbStatuses = ["canceled","canceled_by_client","declined_by_client"];
const isCanceled = (o:{supplier_status:string;wb_status:string|null})=>o.supplier_status==="cancel" ||
 (o.wb_status!==null && canceledWbStatuses.includes(o.wb_status) &&
  !(o.supplier_status==="complete" && o.wb_status==="canceled_by_client"));
const canceledOrder = (o:any)=>json({error:"Заказ отменён в WB",code:"ORDER_CANCELED",
 supplierStatus:o.supplier_status,wbStatus:o.wb_status},409);
const acceptedKiz = new Set(["filled","accepted","sgtinIntroduced","sgtinSoldB2B"]);
const rejectedKiz = new Set([
 "required","optional","rejected","sgtinInvalidFormat","sgtinNoGS","sgtinHasInvalidSymbols",
 "sgtinHasNonLatinSymbols","sgtinInvalidPattern","sgtinNotFound","sgtinEmitted","sgtinApplied",
 "sgtinWrittenOff","sgtinWithdrawn","sgtinRetired","sgtinDisaggregated","sgtinDisaggregation","sgtinAppliedNotPaid"
]);
function wbSgtinCodes(item:any): string[] | null {
 const detail=Array.isArray(item.metaDetails) ? item.metaDetails.find((entry:any)=>entry?.key==="sgtin") : null;
 const codes=parseSgtinCodes(detail?.value);
 const legacy=parseSgtinCodes((item.meta||item).sgtin?.value);
 if(codes?.length || legacy?.length) return codes?.length ? codes : legacy;
 return detail?.value==null ? legacy : codes;
}
function parseSgtinCodes(value:unknown): string[] | null {
 if(typeof value==="string"){
  const text=value.trim();
  if(text==="") return [];
  if(!text.startsWith("[")) return [text];
  try{value=JSON.parse(text);}catch{return null;}
 }
 if(!Array.isArray(value) || !value.every(code=>typeof code==="string")) return null;
 return [...new Set(value.map(code=>code.trim()).filter(Boolean))];
}
function sameSgtin(local:string, remote:string){
 if(local.replaceAll("\x1d","")===remote.replaceAll("\x1d","")) return true;
 const full=(code:string)=>code.match(/^(01\d{14}21[\x21-\x7e]{1,20})\x1d(?:91|93)[\s\S]+$/)?.[1];
 return full(local)===remote || full(remote)===local;
}
function kizVerdict(item:any){
 const detail=Array.isArray(item.metaDetails) ? item.metaDetails.find((entry:any)=>entry?.key==="sgtin") : null;
 const raw=detail?.decision ?? (item.meta||item).sgtin?.status;
 if(acceptedKiz.has(raw)) return {status:"attached",decision:raw};
 if(rejectedKiz.has(raw)) return {status:"rejected",decision:raw};
 return {status:"pending",decision:raw==="deadlineExceeded" || raw==="pending" ? raw : null};
}
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS") return new Response("ok",{headers:CORS});
 if(req.method!=="POST") return json({error:"POST required"},405);
 try {
  const b=await req.json(); const {clientId,action}=b;
  if(!clientId||!action) return json({error:"clientId и action обязательны"},400);
  const url=Deno.env.get("SUPABASE_URL")!, service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const unavailable=()=>json({code:"WMS_UNAVAILABLE",error:"WMS временно недоступна. Запрос не отправлен в WB."},503);
  const deadline=AbortSignal.timeout(12000);
  const preflight:typeof fetch=(input,init)=>fetch(input,{...init,signal:deadline});
  const sb=createClient(url,service);
  const token=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
  let staff=false; let staffUid:string|null=null;
  const background=["fetch_new","sync_order_statuses","backfill_supply_ids","discover_missing_orders","recheck_pending_kiz"];
  const cronHeader=req.headers.get("x-wms-cron-token");
  const cronToken=Deno.env.get("WMS_WB_CRON_TOKEN");
  const internal=background.includes(action) && Boolean(service && token===service || cronHeader && (
   cronToken ? cronHeader===cronToken :
   (await sb.rpc("check_wb_cron_token",{p_token:cronHeader}).abortSignal(deadline)).data===true
  ));
  if(!internal){
   if(!token || token===service) return json({error:"Требуется авторизация"},401);
   const au=createClient(url,Deno.env.get("SUPABASE_ANON_KEY")!,{global:{fetch:preflight,headers:{Authorization:"Bearer "+token}}});
   try{
    const {data:u,error:authError}=await au.auth.getUser();
    if(authError && ![400,401,403].includes(authError.status||0)) return unavailable();
    if(authError||!u?.user) return json({error:"Войдите в WMS заново"},401);
    const active=await au.rpc("is_active_staff");
    if(active.error) return unavailable();
    if(active.data!==true) return json({error:"Нет доступа сотрудника"},403);
    staff=true; staffUid=u.user.id;
    if(action!=="restore_fbs"){
     const allowed=await au.rpc("has_permission",{permission_name:"fbs"});
     if(allowed.error) return unavailable();
     if(allowed.data!==true) return json({error:"Нет доступа к FBS"},403);
    }
   }catch{return unavailable();}
  }
  const {data:client,error:ce}=await sb.from("clients").select("id,name,wb_key,wb_warehouse_id,wb_warehouse_ids,wb_auto_sync,wb_connected").eq("id",clientId).abortSignal(deadline).maybeSingle();
  if(ce) return unavailable();
  if(!client) return json({error:"Клиент не найден"},404);
  const wbKey=sellerToken(client.wb_key);
  if(!wbKey) return json({error:"У клиента не сохранён API-ключ Wildberries"},400);
  const headers={Authorization:wbKey,"Content-Type":"application/json"};
  let retryAt: number | undefined;
  const wb=async(path:string,method="GET",body?:unknown)=>{
   if(retryAt===undefined){
    const {data,error}=await sb.from("wb_order_rate_limits").select("retry_at").eq("client_id",clientId).maybeSingle();
    if(error) throw new Error("Не удалось проверить паузу запросов WB: "+error.message);
    retryAt=data?.retry_at ? Date.parse(data.retry_at) : 0;
   }
   const remaining=Math.ceil((retryAt-Date.now())/1000);
   if(remaining>0) throw new WbRateLimitError(remaining);
   const r=await fetch(marketplace()+path,{method,headers, ...(body===undefined?{}:{body:JSON.stringify(body)})});
   if(r.status===429){
    const retryHeader=r.headers.get("X-Ratelimit-Retry") ?? r.headers.get("Retry-After");
    const seconds=Number(retryHeader) || (Date.parse(retryHeader||"")-Date.now())/1000;
    const wait=Number.isFinite(seconds) && seconds>0 ? Math.min(2147483647,Math.ceil(seconds)) : 10;
    retryAt=Date.now()+wait*1000;
    const {data,error}=await sb.rpc("record_wb_order_rate_limit",{p_client_id:clientId,p_retry_seconds:wait});
    if(error) console.warn("Не удалось сохранить паузу WB", error.code);
    if(typeof data==="string") retryAt=Math.max(retryAt,Date.parse(data));
    console.warn("WB 429", {action,clientId,method,endpoint:path.split("?")[0],retryAfterSeconds:wait,requestId:r.headers.get("X-Request-Id")});
    throw new WbRateLimitError(Math.max(1,Math.ceil((retryAt-Date.now())/1000)));
   }
   if(!r.ok) throw new Error("WB "+r.status+": "+await errText(r));
   if(r.status===204) return {};
   const t=await r.text(); return t?JSON.parse(t):{};
  };
  const getOrder=async(id:number|string)=>{
   const {data,error}=await sb.from("wb_orders").select("*").eq("client_id",clientId).eq("order_id",id).maybeSingle();
   if(error) throw new Error("Не удалось загрузить заказ из WMS"); if(!data) throw new Error("Заказ не найден в wb_orders: "+id); return data;
  };
  const configuredWarehouseIds=(Array.isArray(client.wb_warehouse_ids)?client.wb_warehouse_ids:[]).map((x:any)=>String(x)).filter(Boolean);
  if(!configuredWarehouseIds.length && client.wb_warehouse_id) configuredWarehouseIds.push(String(client.wb_warehouse_id));
  const allowedWarehouseIds=new Set(configuredWarehouseIds);
  const stockAutoSync=client.wb_auto_sync===true && client.wb_connected===true && allowedWarehouseIds.size>0;
  const stockSnapshot=()=>stockAutoSync ? sb.rpc("get_available_stock",{p_client_name:client.name}) : null;
  let skippedWrongWarehouse=0;
  const upsertOrders=async(orders:any[])=>{
   if(!orders.length)return 0;
   if(!allowedWarehouseIds.size) throw new Error("Не настроены разрешённые склады WB клиента — загрузка заказов остановлена");
   const accepted=orders.filter(o=>{const wid=String(o.warehouseId??"");return !!wid&&allowedWarehouseIds.has(wid);});
   skippedWrongWarehouse+=orders.length-accepted.length;
   if(!accepted.length)return 0;
   const rows=accepted.map(o=>({
    order_id:Number(o.id??o.orderId),client_id:clientId,client_name:client.name,
    nm_id:o.nmId??null,chrt_id:o.chrtId??null,article:o.article??String(o.nmId??""),
    barcode:(o.skus||[])[0]??o.barcode??null,name:o.name??null,size:o.techSize??o.size??null,
    price:o.price??null,supplier_status:o.supplierStatus??"new",wb_status:o.wbStatus??null,
    wb_warehouse_id:String(o.warehouseId),wb_supply_id:o.supplyId??null,
    is_b2b:typeof o.options?.isB2B==="boolean"?o.options.isB2B:null,
    order_created_at:o.createdAt??null,rid:o.rid??null,requires_kiz:Array.isArray(o.requiredMeta)&&o.requiredMeta.includes("sgtin")?true:null
   }));
   const {data:insertedRows,error}=await sb.from("wb_orders").upsert(rows,{onConflict:"order_id",ignoreDuplicates:true}).select("order_id");
   if(error) throw new Error("Запись заказов: "+error.message);
   for(const flag of [false,true]){
    const ids=rows.filter(row=>row.is_b2b===flag).map(row=>row.order_id);
    for(let i=0;i<ids.length;i+=200){
     const {error:be}=await sb.from("wb_orders").update({is_b2b:flag}).eq("client_id",clientId).in("order_id",ids.slice(i,i+200)).is("is_b2b",null);
     if(be)throw new Error("Запись B2B: "+be.message);
    }
   }
   const marked=rows.filter(row=>row.requires_kiz===true).map(row=>row.order_id);
   for(let offset=0;offset<marked.length;offset+=200){
    const {error:markError}=await sb.from("wb_orders").update({requires_kiz:true})
     .eq("client_id",clientId).in("order_id",marked.slice(offset,offset+200)).not("requires_kiz","is",true);
    if(markError) throw new Error("Запись требований КИЗ: "+markError.message);
   }
   return insertedRows?.length??0;
  };
  const meta=async(id:number)=>await wb("/api/marketplace/v3/orders/meta","POST",{orders:[id]});
  const requiresKiz=(item:any)=>{
   const sgtin=(item.meta||item).sgtin;
   if(Array.isArray(item.metaDetails) && item.metaDetails.some((entry:any)=>entry?.key==="sgtin" && entry.decision==="required")) return true;
   return sgtin?.required===true || sgtin?.status==="required" || item.isKizRequired===true ||
    (Array.isArray(item.requiredMeta) && item.requiredMeta.includes("sgtin"));
  };
  const updateOrder=async(id:number,patch:any)=>{const {error}=await sb.from("wb_orders").update(patch).eq("client_id",clientId).eq("order_id",id);if(error)throw error;};
  const getSupply=async(id:string)=>await wb("/api/v3/supplies/"+encodeURIComponent(id));
  const supplyOrderIds=async(id:string):Promise<number[]>=>{
   const response=await wb("/api/marketplace/v3/supplies/"+encodeURIComponent(id)+"/order-ids");
   const ids=response.orders??response.orderIds;
   if(!Array.isArray(ids)) throw new Error("WB не вернул список заказов поставки");
   return ids.map(Number);
  };
  const openSupply=async(purpose="main",warehouseId="",orderId?:number)=>{
   const {data,error:readError}=await sb.from("wb_supplies").select("id").eq("client_id",clientId).eq("status","open").eq("purpose",purpose).order("created_at",{ascending:false}).limit(20);
   if(readError) throw new Error("Не удалось прочитать открытые поставки: "+readError.message);
   const candidates=(data||[]).map((row:any)=>String(row.id));
   const sameWarehouse=new Set<string>();
   if(warehouseId && candidates.length>1){
    const {data:matches,error}=await sb.from("wb_orders").select("wb_supply_id").eq("client_id",clientId).eq("wb_warehouse_id",warehouseId).in("wb_supply_id",candidates);
    if(error) throw new Error("Не удалось проверить склады открытых поставок: "+error.message);
    for(const match of matches||[]) sameWarehouse.add(String(match.wb_supply_id));
    candidates.sort((a,b)=>Number(sameWarehouse.has(b))-Number(sameWarehouse.has(a)));
   }
   for(const candidate of candidates){
    const info=await getSupply(candidate).catch(e=>{
     if(e instanceof Error && /^WB 404:/.test(e.message)) return {done:true};
     throw e;
    });
    if(info?.done===true){
     const {error}=await sb.from("wb_supplies").update({status:"closed"}).eq("id",candidate).eq("client_id",clientId).eq("status","open");
     if(error) throw new Error("Не удалось отметить закрытую поставку: "+error.message);
     continue;
    }
    if(info?.done!==false) throw new Error("WB не вернул статус поставки");
    const ids=await supplyOrderIds(candidate).catch(e=>{
     if(e instanceof Error && /^WB 404:/.test(e.message)) return null;
     throw e;
    });
    if(!ids) continue;
    if(orderId && ids.includes(orderId)) return {id:candidate,alreadyAttached:true};
    if(!ids.length)return {id:candidate,alreadyAttached:false};
    let matches=true;
    for(let i=0;i<ids.length;i+=200){
     const part=ids.slice(i,i+200);
     const {data:attached,error}=await sb.from("wb_orders").select("order_id,wb_warehouse_id").eq("client_id",clientId).in("order_id",part);
     if(error) throw new Error("Не удалось проверить состав поставки: "+error.message);
     if(!attached||attached.length!==part.length||(warehouseId&&attached.some((z:any)=>String(z.wb_warehouse_id||"")!==String(warehouseId)))){matches=false;break;}
    }
    if(matches)return {id:candidate,alreadyAttached:false};
   }
   const {data:supplyName,error:nameError}=await sb.rpc("next_wb_supply_name",{p_client_id:clientId});
   if(nameError||!supplyName) throw new Error("Не удалось назначить номер поставки WB");
   const made=await wb("/api/v3/supplies","POST",{name:supplyName});
   if(!made?.id) throw new Error("WB не вернул ID новой поставки");
   const {error}=await sb.from("wb_supplies").insert({id:made.id,client_id:clientId,client_name:client.name,status:"open",purpose});
   if(error)throw new Error("Поставка создана в WB, но не записана в базе: "+error.message);
   return {id:String(made.id),alreadyAttached:false};
  };
  const pushChangedStock=async(before:any, reportChanges?:(barcodes:string[]|undefined)=>void)=>{
    if(!stockAutoSync) return null;
    const after=await stockSnapshot();
    let changedBarcodes:string[]|undefined;
    if(before&&!before.error&&after&&!after.error){
      const prev=new Map((before.data||[]).map((r:any)=>[String(r.barcode),Number(r.wb_available)]));
      changedBarcodes=(after.data||[]).filter((r:any)=>prev.get(String(r.barcode))!==Number(r.wb_available)).map((r:any)=>String(r.barcode));
    }
    reportChanges?.(changedBarcodes);
    if(changedBarcodes?.length===0)return null;
    try{
      const r=await fetch(url+"/functions/v1/wb-sync-stocks-ts",{method:"POST",headers:{Authorization:"Bearer "+service,apikey:service,"Content-Type":"application/json"},body:JSON.stringify({clientId,action:"push_stocks",changedBarcodes})});
      const result=await r.json();if(!r.ok||result.ok===false||result.error)throw new Error(String(result.error||r.status));return null;
    }catch(e){return String(e).slice(0,500);}
  };
  const reconcileCancellation=async(id:number)=>{
   const current=await getOrder(id);
   if(isCanceled(current)) return canceledOrder(current);
   const response=await wb("/api/v3/orders/status","POST",{orders:[id]}).catch(()=>null);
   const status=Array.isArray(response?.orders) ? response.orders.find((s:any)=>Number(s.id)===id) : null;
   if(!status || typeof status.supplierStatus!=="string" || typeof status.wbStatus!=="string") return null;
   const patch={supplier_status:status.supplierStatus,wb_status:status.wbStatus};
   if(!isCanceled(patch)) return null;
   const before=current.supplier_status==="new" ? await stockSnapshot() : null;
   await updateOrder(id,patch);
   if(before) await pushChangedStock(before);
   return canceledOrder(patch);
  };
  switch(action){
   case "check_order_cancellation":{
    const id=Number(b.orderId);
    if(!Number.isSafeInteger(id)||id<=0) return json({error:"Некорректный номер заказа"},400);
    return await reconcileCancellation(id) ?? json({ok:true});
   }
   case "fetch_new":{
    if(!allowedWarehouseIds.size) return json({ok:true,fetched:0,skippedWrongWarehouse:0,allowedWarehouseIds:[]});
    const d=await wb("/api/v3/orders/new");const arr=d.orders||[];
    // Skip identical rows before the inventory snapshot and conflict checks.
    let pending=arr;
    if(arr.length){
     const known=new Map<number,{is_b2b:boolean|null;requires_kiz:boolean|null}>();
     for(let start=0;;start+=1000){
      const page=await sb.from("wb_orders").select("order_id,is_b2b,requires_kiz")
       .eq("client_id",clientId).eq("supplier_status","new").order("order_id").range(start,start+999);
      if(page.error||!page.data)break;
      for(const row of page.data)known.set(Number(row.order_id),row);
      if(page.data.length<1000)break;
     }
     pending=arr.filter((o:any)=>{
      const row=known.get(Number(o.id??o.orderId));
      return !row || (row.is_b2b==null&&typeof o.options?.isB2B==="boolean") ||
       (row.requires_kiz!==true&&Array.isArray(o.requiredMeta)&&o.requiredMeta.includes("sgtin"));
     });
    }
    const before=pending.length?await stockSnapshot():null;
    const n=await upsertOrders(pending);
    let changedBarcodes:string[]|undefined;
    const stockSyncError=n>0?await pushChangedStock(before, barcodes=>{changedBarcodes=barcodes;}):null;
    return json({ok:true,fetched:n,changedBarcodes,stockSyncError,skippedWrongWarehouse,allowedWarehouseIds:configuredWarehouseIds});
   }
   case "sync_order_statuses":{
    const batchSize=1000;
    const deliveryCutoff=new Date(Date.now()-30*86400000).toISOString();
    const terminalStatuses=["sold",...canceledWbStatuses,"defect"].join(",");
    const candidates=[];
    for(let from=0;;from+=batchSize){
     const {data,error}=await sb.from("wb_orders").select("order_id,supplier_status,wb_status").eq("client_id",clientId)
      .or(`supplier_status.not.in.(cancel,complete),and(supplier_status.eq.complete,order_created_at.gte.${deliveryCutoff},or(wb_status.is.null,wb_status.not.in.(${terminalStatuses})))`)
      .order("order_id").range(from,from+batchSize-1);
     if(error) throw new Error("Не удалось загрузить заказы для сверки: "+error.message);
     candidates.push(...(data||[]));
     if(!data || data.length<batchSize) break;
    }
    const changed=[];
    let total=0;
    let stockSyncError:string|null=null;
    for(let i=0;i<candidates.length;i+=batchSize){
     const batch=new Map(candidates.slice(i,i+batchSize).map(o=>[Number(o.order_id),o]));
     const response=await wb("/api/v3/orders/status","POST",{orders:[...batch.keys()]});
     const statuses=new Map<number,{supplierStatus:string;wbStatus:string}>();
     for(const status of response.orders||[]){
      const id=Number(status.id);
      if(batch.has(id) && typeof status.supplierStatus==="string" && typeof status.wbStatus==="string") statuses.set(id,status);
     }
     total+=batch.size;
     const releasesReservation=(id:number, status:{supplierStatus:string;wbStatus:string})=>
      batch.get(id)?.supplier_status==="new" && (status.supplierStatus==="cancel" || canceledWbStatuses.includes(status.wbStatus));
     const before=[...statuses].some(([id,status])=>releasesReservation(id,status))
      ? await stockSnapshot() : null;
     let released=false;
     try{
      for(const [id,status] of statuses){
       const old=batch.get(id)!;
       if(old.supplier_status===status.supplierStatus && old.wb_status===status.wbStatus) continue;
       const update=sb.from("wb_orders").update({supplier_status:status.supplierStatus,wb_status:status.wbStatus})
        .eq("client_id",clientId).eq("order_id",id).eq("supplier_status",old.supplier_status);
       const {data,error}=await (old.wb_status===null ? update.is("wb_status",null) : update.eq("wb_status",old.wb_status)).select("order_id");
       if(error) throw new Error("Не удалось сохранить статус заказа: "+error.message);
       if(!data?.length) continue;
       released ||= releasesReservation(id,status);
       changed.push({orderId:id,supplierStatus:status.supplierStatus,wbStatus:status.wbStatus});
      }
     }finally{
      if(released) stockSyncError=(await pushChangedStock(before))||stockSyncError;
     }
    }
    return json({ok:true,total,changed,stockSyncError});
   }
   case "restore_fbs":{
    if(!staffUid) return json({error:"Требуется авторизация"},401);
    const {data:emp,error:ee}=await sb.from("employees").select("id,name,role_id,warehouse_id").eq("auth_user_id",staffUid).eq("active",true).single();
    if(ee||!emp) return json({error:"Сотрудник не найден"},403);
    const {data:role}=await sb.from("roles").select("permissions").eq("id",emp.role_id).single();
    if(!role?.permissions?.returns) return json({error:"Нет доступа к возвратам"},403);
    const id=Number(b.orderId), warehouse=String(b.warehouse||"MAIN");
    if(!Number.isSafeInteger(id)||id<=0||typeof b.sku!=="string"||!Number.isSafeInteger(b.qty)||b.qty<1) return json({error:"Некорректные параметры"},400);
    if(emp.warehouse_id&&emp.warehouse_id!==warehouse&&!role.permissions.employees) return json({error:"Нет доступа к складу"},403);
    const {data:tracked,error:te}=await sb.from("wb_fbs_stock_operations").select("order_id,client_id").eq("order_id",id).maybeSingle();
    if(te) throw te;
    if(!tracked){
     const {data:legacy,error}=await sb.from("wb_orders").select("client_id,supplier_status,wb_status").eq("order_id",id).maybeSingle();
     if(error) throw error;
     if(legacy?.client_id!==clientId && legacy) return json({error:"Заказ принадлежит другому клиенту"},409);
     if(legacy && !["cancel","complete"].includes(legacy.supplier_status) &&
       !["canceled","canceled_by_client","declined_by_client","defect"].includes(legacy.wb_status))
       return json({error:"Заказ ещё активен"},409);
     return json({ok:true,tracked:false});
    }
    if(tracked.client_id!==clientId) return json({error:"Заказ принадлежит другому клиенту"},409);
    if(b.qty!==1) return json({error:"Для заказа WB требуется количество 1"},409);
    const before=await stockSnapshot();
    const {data,error}=await sb.rpc("wb_fbs_restore",{p_order_id:id,p_client_id:clientId,p_sku:b.sku,p_size:String(b.size??""),p_warehouse:warehouse,p_resolution:b.resolution,p_reason:String(b.reason??""),p_employee_id:emp.id,p_employee_name:emp.name});
    if(error) return json({error:error.message},409);
    const stockSyncError=data?.applied&&b.resolution==="restock"?await pushChangedStock(before):null;
    return json({ok:true,...data,stockSyncError});
   }
   case "assemble_batch":{
    const ids=Array.isArray(b.ids)?[...new Set<number>(b.ids.map(Number))]:[];
    if(!staffUid||!ids.length||ids.length>25||ids.some(id=>!Number.isSafeInteger(id)||id<=0))return json({error:"Некорректная партия"},400);
    const warehouse=String(b.warehouse||"MAIN"),size=String(b.size??"");
    const [emp,product,orders]=await Promise.all([
     sb.from("employees").select("id,name,warehouse_id,role_id").eq("auth_user_id",staffUid).eq("active",true).single(),
     sb.from("inventory").select("requires_kiz,is_kit,barcode,qty").eq("client_name",client.name).eq("sku",b.sku).eq("size",size).eq("warehouse_id",warehouse).single(),
     sb.from("wb_orders").select("order_id,client_name,wb_warehouse_id,barcode,supplier_status,wb_status,requires_kiz,is_b2b,wb_supply_id").eq("client_id",clientId).in("order_id",ids)
    ]);
    if(emp.error||!emp.data)return json({error:"Сотрудник не найден"},403);
    if(emp.data.warehouse_id&&emp.data.warehouse_id!==warehouse){
     const role=await sb.from("roles").select("permissions").eq("id",emp.data.role_id).single();
     if(!role.data?.permissions?.employees)return json({error:"Нет доступа к складу"},403);
    }
    if(orders.error||product.error)throw new Error("Не удалось проверить партию");
    const wid=String(orders.data?.[0]?.wb_warehouse_id||"");
    if(!allowedWarehouseIds.has(wid)||!product.data?.barcode||product.data.requires_kiz||product.data.is_kit||
     orders.data.length!==ids.length||orders.data.some((o:any)=>o.client_name!==client.name||o.supplier_status!=="new"||isCanceled(o)||o.requires_kiz||o.is_b2b!==false||o.wb_supply_id||String(o.wb_warehouse_id)!==wid||o.barcode!==product.data.barcode))
      return json({individual:true});
    const supply=(await openSupply("main",wid,ids[0])).id;
    const ready:number[]=[];
    let problem="";
    for(const id of ids){
     const {data,error}=await sb.rpc("wb_fbs_deduct",{p_order_id:id,p_client_id:clientId,p_sku:b.sku,p_size:size,p_warehouse:warehouse,p_employee_id:emp.data.id,p_employee_name:emp.data.name});
     if(error||!data){problem=error?.message||"Списание не подтверждено";break;}
     ready.push(id);
    }
    if(!ready.length)return json({confirmed:[],problem});
    const verified=await sb.from("wb_orders").select("order_id").eq("client_id",clientId).eq("supplier_status","new").is("wb_supply_id",null).in("order_id",ready).or(`wb_status.is.null,wb_status.not.in.(${canceledWbStatuses.join(",")})`);
    if(verified.error||verified.data.length!==ready.length)throw new Error("Статус изменился после списания. Сверьте с WB");
    let accepted=ready;
    try{
     await wb("/api/marketplace/v3/supplies/"+encodeURIComponent(supply)+"/orders","PATCH",{orders:ready});
    }catch(error){
     if(error instanceof WbRateLimitError)throw error;
     const actual=new Set(await supplyOrderIds(supply));
     accepted=ready.filter(id=>actual.has(id));
     if(accepted.length!==ready.length)problem="WB не подтвердил часть партии. Сверьте статусы и повторите оставшиеся заказы";
    }
    if(!accepted.length)return json({confirmed:[],problem});
    const result=await sb.from("wb_orders").update({supplier_status:"confirm",wb_supply_id:supply}).eq("client_id",clientId).eq("supplier_status","new").is("wb_supply_id",null).in("order_id",accepted).or(`wb_status.is.null,wb_status.not.in.(${canceledWbStatuses.join(",")})`).select("order_id");
    if(result.error||result.data.length!==accepted.length)throw new Error("WB принял партию. Сверьте статусы перед повтором");
    return json({confirmed:result.data.map((x:any)=>Number(x.order_id)),wbSupplyId:supply,problem});
   }
   case "deduct_fbs":{
    if(!staffUid) return json({error:"Требуется авторизация"},401);
    const id=Number(b.orderId), warehouse=String(b.warehouse||"MAIN");
    if(!Number.isSafeInteger(id)||id<=0||typeof b.sku!=="string") return json({error:"Некорректные параметры"},400);
    const [employee,o,product]=await Promise.all([
      sb.from("employees").select("id,name,role_id,warehouse_id").eq("auth_user_id",staffUid).eq("active",true).single(),
      getOrder(id),
      sb.from("inventory").select("requires_kiz").eq("client_name",client.name).eq("sku",b.sku).eq("size",String(b.size??"")).eq("warehouse_id",warehouse).maybeSingle()
    ]);
    const emp=employee.data;
    if(employee.error||!emp)return json({error:"Сотрудник не найден"},403);
    // FBS permission was verified at the authenticated action gate above.
    if(emp.warehouse_id && emp.warehouse_id!==warehouse){
     const {data:role}=await sb.from("roles").select("permissions").eq("id",emp.role_id).single();
     if(!role?.permissions?.employees)return json({error:"Нет доступа к складу"},403);
    }
    if(isCanceled(o)) return canceledOrder(o);
    if(o.requires_kiz!==true){
     if(product.error)throw product.error;
     if(product.data?.requires_kiz===true)await updateOrder(id,{requires_kiz:true});
    }
    const {data,error}=await sb.rpc("wb_fbs_deduct",{p_order_id:id,p_client_id:clientId,p_sku:b.sku,p_size:String(b.size??""),p_warehouse:warehouse,p_employee_id:emp.id,p_employee_name:emp.name});
    if(error) return await reconcileCancellation(id) ?? json({error:error.message},409);
    return json({ok:true,...data});
   }
   case "assemble":
   case "add_order":{
    const id=Number(b.orderId);if(!id)throw new Error("orderId обязателен");
    const [o,operation,employee]=await Promise.all([
      getOrder(id),
      sb.from("wb_fbs_stock_operations").select("state,items").eq("client_id",clientId).eq("order_id",id).maybeSingle(),
      sb.from("employees").select("warehouse_id,role_id").eq("auth_user_id",staffUid).eq("active",true).single()
    ]);
    if(isCanceled(o)) return canceledOrder(o);
    if(o.supplier_status==="complete") throw new Error("Заказ закрыт");
    const {data:op,error:opError}=operation;
    if(opError) throw opError;
    if(o.supplier_status==="new" && op?.state!=="deducted") return json({error:"Сначала подтвердите списание"},409);
    if(op?.state==="restored") return json({error:"Заказ уже возвращён"},409);
    if(op?.items?.[0]?.warehouse){

     if(employee.error) throw employee.error;
     if(employee.data.warehouse_id && employee.data.warehouse_id!==op.items[0].warehouse){
      const role=await sb.from("roles").select("permissions").eq("id",employee.data.role_id).single();
      if(!role.data?.permissions?.employees) return json({error:"Нет доступа к складу"},403);
     }
    }
    if(o.supplier_status==="confirm" && o.wb_supply_id){
     const k=b.kizCode && o.kiz_status!=="attached" ? await attachKiz(id,String(b.kizCode)) : null;
     return json({ok:true,wbSupplyId:o.wb_supply_id,kizStatus:k?.kizStatus||o.kiz_status,warning:k?.warning});
    }
    const target=o.wb_supply_id ? {id:o.wb_supply_id,alreadyAttached:false} : await openSupply("main",String(o.wb_warehouse_id||client.wb_warehouse_id||""),id);
    const supply=target.id;
    try{
     if(!target.alreadyAttached) await wb("/api/marketplace/v3/supplies/"+encodeURIComponent(supply)+"/orders","PATCH",{orders:[id]});
    }
    catch(e){
     if(e instanceof WbRateLimitError) throw e;
     const canceled=await reconcileCancellation(id);
     if(canceled) return canceled;
     const ids=await supplyOrderIds(supply).catch(()=>[]);
     if(!ids.includes(id)) throw new Error("Не удалось добавить заказ в поставку "+supply+": "+String(e));
    }
    const {data:confirmed,error:confirmError}=await sb.from("wb_orders")
      .update({supplier_status:"confirm",wb_supply_id:supply})
      .eq("client_id",clientId).eq("order_id",id).eq("supplier_status",o.supplier_status)
      .or(`wb_status.is.null,wb_status.not.in.(${canceledWbStatuses.join(",")})`)
      .select("order_id").maybeSingle();
    if(confirmError) throw confirmError;
    if(!confirmed){
     const latest=await getOrder(id);
     if(isCanceled(latest)) return canceledOrder(latest);
     if(latest.supplier_status!=="confirm" || latest.wb_supply_id!==supply)
      return json({error:"Статус заказа изменился во время сборки — сверьте его с WB"},409);
    }
    let kizStatus=null,warning=null;
    if(b.kizCode){
     try{const k=await attachKiz(id,String(b.kizCode));kizStatus=k.kizStatus;warning=k.warning;}
     catch(e){kizStatus="verify_failed";warning=String(e);}
    }
    return json({ok:true,wbSupplyId:supply,kizStatus,warning});
   }
   case "attach_kiz":{
    const out=await attachKiz(Number(b.orderId),String(b.kizCode||""));return json(out);
   }
   case "check_meta":{
    const id=Number(b.orderId);
    const order=await getOrder(id);
    const d=await meta(id);
    const item=(d.orders||[]).find((x:any)=>Number(x.orderId??x.id)===id);
    if(!item) return json({error:"WB не подтвердил требования маркировки заказа"},502);
    const required=order.requires_kiz===true || requiresKiz(item);
    await updateOrder(id,{requires_kiz:required});
    return json({ok:true,requiresKiz:required,meta:item.meta||item});
   }
   case "get_sticker":{
    const ids=(b.orderIds||[b.orderId]).filter(Boolean).map(Number);
    if(!ids.length)throw new Error("orderIds обязателен");
    const d=await wb("/api/v3/orders/stickers?type=svg&width=58&height=40","POST",{orders:ids});
    return json({ok:true,stickers:d.stickers||[]});
   }
   case "get_supply_barcode":{
    if(!b.wbSupplyId)throw new Error("wbSupplyId обязателен");
    const d=await wb("/api/v3/supplies/"+encodeURIComponent(b.wbSupplyId)+"/barcode?type=svg");
    return json(d);
   }
   case "cancel":{
    const id=Number(b.orderId);
    const old=await getOrder(id);
    const {data:op,error:operationError}=await sb.from("wb_fbs_stock_operations")
      .select("state,product,items").eq("order_id",id).eq("client_id",clientId).maybeSingle();
    if(operationError) throw operationError;
    const warehouse=op?.items?.[0]?.warehouse;
    let employee:any=null;
    if(warehouse){
     const result=await sb.from("employees").select("id,name,role_id,warehouse_id").eq("auth_user_id",staffUid).eq("active",true).single();
     if(result.error) throw result.error;
     employee=result.data;
     if(employee.warehouse_id && employee.warehouse_id!==warehouse){
      const role=await sb.from("roles").select("permissions").eq("id",employee.role_id).single();
      if(!role.data?.permissions?.employees) return json({error:"Нет доступа к складу"},403);
     }
    }
    const shouldRestore=old.supplier_status==="confirm" && !old.out_of_stock && op?.state==="deducted" && op?.product;
    const before=old.supplier_status==="new" || shouldRestore
      ? await stockSnapshot():null;
    if(old.supplier_status!=="cancel"){
     await wb("/api/v3/orders/"+id+"/cancel","PATCH");
     await updateOrder(id,{supplier_status:"cancel"});
    }
    let restored=false, restoreError=null;
    if(shouldRestore && employee){
     const result=await sb.rpc("wb_fbs_restore",{
      p_order_id:id,p_client_id:clientId,p_sku:op.product.sku,p_size:op.product.size,p_warehouse:warehouse,
      p_resolution:"restock",p_reason:"Отмена собранного заказа WB",p_employee_id:employee.id,p_employee_name:employee.name
     });
     restoreError=result.error?.message||null;
     restored=result.data?.tracked===true;
    }
    const stockSyncError=before?await pushChangedStock(before):null;
    return json({ok:true,restored,restoreError,stockSyncError});
   }
   case "move_to_holding_supply":{
    const id=Number(b.orderId);const o=await getOrder(id);
    const {id:holding}=await openSupply("b2b",String(o.wb_warehouse_id||client.wb_warehouse_id||""));
    await wb("/api/marketplace/v3/supplies/"+encodeURIComponent(holding)+"/orders","PATCH",{orders:[id]});
    await updateOrder(id,{wb_supply_id:holding});
    return json({ok:true,holdingSupplyId:holding});
   }
   case "backfill_supply_ids":{
    const {data:orphans}=await sb.from("wb_orders").select("order_id").eq("client_id",clientId).is("wb_supply_id",null).limit(1000);
    const {data:sups}=await sb.from("wb_supplies").select("id").eq("client_id",clientId);
    let matched=0;
    for(const s of sups||[]){try{const d=await wb("/api/marketplace/v3/supplies/"+encodeURIComponent(s.id)+"/order-ids");for(const id of d.orders||d.orderIds||[]){if((orphans||[]).some(x=>Number(x.order_id)===Number(id))){await updateOrder(Number(id),{wb_supply_id:s.id});matched++;}}}catch{}}
    return json({ok:true,orphans:(orphans||[]).length,matched});
   }
   case "discover_missing_orders":{
    if(!allowedWarehouseIds.size) return json({error:"Не настроены разрешённые склады WB клиента"},400);
    const dateTo=Math.floor(Date.now()/1000);
    const dateFrom=dateTo-30*86400+1;
    const eligible=new Map<number,any>();
    let next=0,found=0;
    for(let page=0;page<10;page++){
     const params=new URLSearchParams({limit:"1000",next:String(next),dateFrom:String(dateFrom),dateTo:String(dateTo)});
     const response=await wb("/api/v3/orders?"+params);
     const rows=response.orders||[];
     found+=rows.length;
     for(const order of rows){
      const id=Number(order.id??order.orderId);
      if(Number.isSafeInteger(id)&&id>0&&allowedWarehouseIds.has(String(order.warehouseId??""))) eligible.set(id,order);
     }
     if(!rows.length||!response.next||response.next===next) break;
     next=response.next;
    }
    const ids=Array.from(eligible.keys());
    const missing:number[]=[];
    for(let offset=0;offset<ids.length;offset+=200){
     const batch=ids.slice(offset,offset+200);
     const {data:existing,error}=await sb.from("wb_orders").select("order_id").eq("client_id",clientId).in("order_id",batch);
     if(error) throw error;
     const have=new Set((existing||[]).map(row=>Number(row.order_id)));
     missing.push(...batch.filter(id=>!have.has(id)));
    }
    const recovered=[];
    for(let offset=0;offset<missing.length;offset+=200){
     const batch=missing.slice(offset,offset+200);
     const response=await wb("/api/v3/orders/status","POST",{orders:batch});
     const statuses=new Map((response.orders||[]).map((status:any)=>[Number(status.id),status]));
     for(const id of batch){
      const status:any=statuses.get(id);
      if(typeof status?.supplierStatus!=="string"||typeof status.wbStatus!=="string") continue;
      recovered.push({...eligible.get(id),supplierStatus:status.supplierStatus,wbStatus:status.wbStatus});
     }
    }
    let inserted=0;
    for(let offset=0;offset<recovered.length;offset+=200){
     inserted+=await upsertOrders(recovered.slice(offset,offset+200));
    }
    return json({ok:true,found,missingCount:missing.length,inserted,skippedWithoutStatus:missing.length-recovered.length});
   }
   case "recheck_pending_kiz":{
    const supplyId=b.wbSupplyId;
    if(supplyId!==undefined && (!staff || typeof supplyId!=="string" || !/^WB-GI-\d+$/.test(supplyId))){
     return json({error:"Недоступна сверка КИЗ для этой поставки"},staff?400:403);
    }
    let checked=0;
    const batchSize=100;
    for(let offset=0;;offset+=batchSize){
     const query=sb.from("wb_orders").select("order_id,kiz_code,kiz_status,kiz_updated_at,supplier_status")
      .eq("client_id",clientId);
     const {data:rows,error:readError}=await (supplyId
      ? query.eq("wb_supply_id",supplyId).eq("supplier_status","confirm").order("order_id").range(offset,offset+batchSize-1)
      : query.or("kiz_status.eq.pending,and(supplier_status.eq.confirm,kiz_status.in.(attached,missing))")
       .order("kiz_updated_at",{ascending:true,nullsFirst:true}).order("order_id").limit(batchSize));
     if(readError) throw readError;
     if(!rows?.length) break;
     const response=await wb("/api/marketplace/v3/orders/meta","POST",{orders:rows.map(o=>Number(o.order_id))});
     const byId=new Map((response.orders||[]).map((item:any)=>[String(item.id??item.orderId),item]));
     for(const o of rows){
      const item=byId.get(String(o.order_id));
      if(!item) continue;
      const verdict=kizVerdict(item);
      const codes=wbSgtinCodes(item);
      const emptyDecision=verdict.decision==="required"||verdict.decision==="optional";
      const removed=codes?.length===0 && emptyDecision;
      const remoteCode=codes?.length===1 ? codes[0] : null;
      const sameCode=Boolean(remoteCode && o.kiz_code && sameSgtin(o.kiz_code,remoteCode));
      const recentScan=Date.now()-Date.parse(o.kiz_updated_at)<45000;
      const rejectedWithoutCode=!codes?.length && verdict.status==="rejected" && !emptyDecision &&
       o.kiz_status==="pending" && o.kiz_code && !recentScan;
      if(removed){
       if(o.kiz_status!=="missing" && o.kiz_status!=="attached" && o.kiz_status!=="pending") continue;
       if(o.kiz_status==="pending" && recentScan) continue;
      }else if(!rejectedWithoutCode){
       if(!remoteCode || emptyDecision || (!verdict.decision && o.kiz_status!=="pending")) continue;
       // WB may still be returning the previous code while a new scan is being validated.
       if(o.kiz_status==="pending" && o.kiz_code && !sameCode) continue;
       if(!sameCode && !o.kiz_code && !verdict.decision) continue;
      }
      const keepLocal=rejectedWithoutCode || (sameCode && o.kiz_code.length>=remoteCode!.length);
      let update=sb.from("wb_orders").update({
       kiz_code:removed ? null : keepLocal ? o.kiz_code : remoteCode,
       kiz_status:removed ? "missing" : verdict.status,
       kiz_decision:removed ? null : verdict.decision,
       kiz_updated_at:new Date().toISOString()
      }).eq("client_id",clientId).eq("order_id",o.order_id);
      update=o.supplier_status==null ? update.is("supplier_status",null) : update.eq("supplier_status",o.supplier_status);
      if(supplyId) update=update.eq("wb_supply_id",supplyId);
      update=o.kiz_status==null ? update.is("kiz_status",null) : update.eq("kiz_status",o.kiz_status);
      update=o.kiz_updated_at==null ? update.is("kiz_updated_at",null) : update.eq("kiz_updated_at",o.kiz_updated_at);
      const {error}=await (o.kiz_code==null ? update.is("kiz_code",null) : update.eq("kiz_code",o.kiz_code));
      if(error) throw error;
      checked++;
     }
     if(!supplyId || rows.length<batchSize) break;
    }
    return json({ok:true,checked});
   }
   case "cancel_reasons": return json({reasons:[]});
   case "ship": throw new Error("Действие ship не относится к FBS WB: отгрузка поставки выполняется через wb-supply-ts");
   default:return json({error:"Неизвестное действие: "+action},400);
  }
  async function attachKiz(id:number,kiz:string){
   if(!id||!kiz.trim())throw new Error("orderId и kizCode обязательны");
   const o=await getOrder(id);
   if(o.supplier_status!=="confirm")throw new Error("Сначала добавьте заказ в поставку (статус confirm)");
   await wb("/api/v3/orders/"+id+"/meta/sgtin","PUT",{sgtins:[kiz]});
   let status="pending",decision=null,warning=null;
   try{
    const d=await meta(id);
    const item=(d.orders||[]).find((row:any)=>Number(row.id??row.orderId)===id);
    if(item){
     const codes=wbSgtinCodes(item);
     if(codes?.some(code=>sameSgtin(kiz,code)) || (codes===null && !o.kiz_code)) ({status,decision}=kizVerdict(item));
    }
   }catch(e){warning="WB пока не вернул решение по маркировке";}
   await updateOrder(id,{kiz_code:kiz,kiz_status:status,kiz_decision:decision,kiz_updated_at:new Date().toISOString(),requires_kiz:true});
   return {ok:true,kizStatus:status,decision,warning};
  }
 }catch(e){
  if(e instanceof WbRateLimitError) return json({error:e.message,code:"WB_RATE_LIMIT",retryAfterSeconds:e.retryAfterSeconds},429);
  return json({error:e instanceof Error?e.message:String(e)},500);
 }
});
