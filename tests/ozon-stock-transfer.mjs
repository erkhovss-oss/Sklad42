import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const ui = fs.readFileSync(new URL('../js/19-ozon-fbs.js', import.meta.url), 'utf8');
const inventoryUi = fs.readFileSync(new URL('../js/02-inventory.js', import.meta.url), 'utf8');
const scannedOrder = {clientName:'Test',article:'A'};
const scannedItem = {sku:'A',size:'M',warehouseId:'MAIN'};
const barcode = '4693408912585';
const scanMessages = [];
let confirmedScans = 0;
const scan = vm.createContext({
  fromRuLayout:value=>value, ozBarcodeOf:()=>barcode, ozonItemForOrder:()=>scannedItem,
  ozonOffers:[{clientName:'Test',offerId:'A',barcodes:['000123']},{clientName:'Other',offerId:'A',barcodes:['456']}],
  findInventoryItemByBarcode:(code,client,warehouse)=>code==='789' && client==='Test' && warehouse==='MAIN' ? {...scannedItem} : null,
  ozWiz:{}, NEXT_ORDER_QR_CODE:'NEXT', playBeep(){}, toast:message=>scanMessages.push(message),
  ozBarcodeConfirmed:()=>{confirmedScans++;}, setTimeout,
});
vm.runInContext(inventoryUi.slice(inventoryUi.indexOf('function normalizeInventoryBarcode'),inventoryUi.indexOf('function findInventoryItemByBarcode')),scan);
vm.runInContext(ui.slice(ui.indexOf('function ozProductScanCode'),ui.indexOf('async function ozRenderBarcodeBox')),scan);
assert.equal(scan.ozBarcodeMatchesOrder(scannedOrder,scannedItem,'123'),true);
assert.equal(scan.ozBarcodeMatchesOrder(scannedOrder,scannedItem,'789'),true);
assert.equal(scan.ozBarcodeMatchesOrder(scannedOrder,scannedItem,'456'),false);
const scanInput = {isConnected:true,addEventListener(_type,handler){this.handle=handler;}};
scan.ozWireProductScan(scanInput,scannedOrder);
const enter = ()=>scanInput.handle({key:'Enter',preventDefault(){}});
scanInput.value=']E0'+barcode.slice(0,-1);
const inProgress=enter();
scanInput.value+=barcode.at(-1);
await inProgress;
assert.equal(confirmedScans,1);
scanInput.value=barcode.slice(0,-1);
await enter();
assert.equal(confirmedScans,1);
assert.match(scanMessages.at(-1),/12 цифр, на этикетке 13/);
scanInput.value=barcode;
const stale=enter();
scan.ozWiz={};
await stale;
assert.equal(confirmedScans,1);

const source = fs.readFileSync(new URL('../supabase/functions/ozon-orders-ts/ozon-orders-ts.ts', import.meta.url), 'utf8');
const client = {id:'client',name:'Test',ozon_connected:true,ozon_warehouse_id:'15',
  ozon_client_id:'seller',ozon_key:'sandbox-only',ozon_auto_sync:false};
const env = {SUPABASE_URL:'https://wms.test',SUPABASE_SERVICE_ROLE_KEY:'service',SUPABASE_ANON_KEY:'anon'};
const stockCalls = [];
const savedOrders = [];
let lease;
let beforeNextStockBatch;
let failSettingsRead = false;
let holdStock;
let notifyStockStarted;
const stockStarted = new Promise(resolve=>{notifyStockStarted=resolve;});
const service = {
  async rpc(name,args){
    if(name==='claim_wb_stock_sync'){
      assert.equal(args.p_client_id,'ozon:client');
      if(lease) return {data:false};
      lease=args.p_lease;
      return {data:true};
    }
    assert.equal(name,'get_ozon_push_stock');
    return {data:Array.from({length:101},(_,i)=>({offer_id:String(i),ozon_available:1}))};
  },
  from(table){
    if(table==='clients') return {
      select:fields=>({eq:()=>({single:async()=>fields.startsWith('ozon_auto_sync') && failSettingsRead
        ? {error:{message:'unavailable'}} : {data:{...client}}})}),
      update:patch=>({eq:async()=>{Object.assign(client,patch);return {};}}),
    };
    if(table==='ozon_orders') return {upsert:async row=>{savedOrders.push(row);return {count:1};}};
    assert.equal(table,'wb_stock_sync_leases');
    return {delete:()=>({eq:(_field,key)=>({eq:async(_leaseField,value)=>{
      assert.equal(key,'ozon:client');
      if(lease===value) lease=undefined;
      return {};
    }})})};
  }
};
const sandbox = {
  exports:{}, Deno:{env:{get:key=>env[key]}}, Response, Request, crypto, AbortSignal, console,
  require:()=>({createClient:(_url,key,opts)=>key==='service' ? service : {
    rpc:async(_name,args)=>({data:opts.global.headers.Authorization==='Bearer manager' ||
      opts.global.headers.Authorization==='Bearer inventory' && args.permission_name==='inventory'}),
  }}),
  fetch:async(url,opts)=>{
    if(url.endsWith('/v4/posting/fbs/list')) return Response.json({result:{
      postings:[{posting_number:'test-order',status:'awaiting_packaging',delivery_method:{warehouse_id:15}}],
    }});
    assert.equal(url,'https://api-seller.ozon.ru/v2/products/stocks');
    stockCalls.push(JSON.parse(opts.body).stocks);
    if(holdStock){notifyStockStarted();await holdStock;}
    beforeNextStockBatch?.();
    return Response.json({result:[]});
  },
};
vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,sandbox);
const invoke = (token,action,patch={})=>sandbox.exports.default.fetch(new Request(env.SUPABASE_URL,{
  method:'POST', headers:token?{Authorization:'Bearer '+token}:{},
  body:JSON.stringify({clientId:'client',action,...patch}),
}));

assert.equal((await invoke(null,'push_stocks')).status,401);
assert.equal((await invoke('invalid','push_stocks')).status,403);
assert.equal((await invoke('inventory','set_stock_transfer',{enabled:true})).status,403);
for(const flag of [false,null]){
  client.ozon_auto_sync=flag;
  for(const token of ['manager','inventory','service']) assert.equal((await invoke(token,'push_stocks')).status,409);
  assert.equal((await invoke('manager','fetch_new')).status,200);
}
assert.equal(savedOrders.length,2);
assert.equal(stockCalls.length,0);

assert.equal((await invoke('manager','set_stock_transfer',{enabled:true})).status,200);
let resumeStock;
holdStock=new Promise(resolve=>{resumeStock=resolve;});
const push=invoke('manager','push_stocks');
await stockStarted;
assert.equal((await invoke('manager','set_stock_transfer',{enabled:false})).status,409);
assert.equal((await invoke('manager','save_credentials',{key:'test-replacement',sellerId:'seller'})).status,409);
assert.equal(client.ozon_key,'sandbox-only');
assert.equal(client.ozon_auto_sync,true);
resumeStock();
assert.equal((await push).status,200);
holdStock=undefined;
assert.deepEqual(stockCalls.map(batch=>batch.length),[100,1]);
assert.equal((await invoke('manager','set_stock_transfer',{enabled:false})).status,200);
assert.equal((await invoke('service','push_stocks')).status,409);
assert.equal(stockCalls.length,2);

assert.equal((await invoke('manager','set_stock_transfer',{enabled:true})).status,200);
beforeNextStockBatch=()=>{client.ozon_auto_sync=false;};
assert.equal((await invoke('manager','push_stocks')).status,409);
assert.equal(stockCalls.length,3);
beforeNextStockBatch=undefined;
assert.equal((await invoke('manager','set_stock_transfer',{enabled:true})).status,200);
failSettingsRead=true;
assert.equal((await invoke('service','push_stocks')).status,500);
assert.equal(stockCalls.length,3);
assert.equal(lease,undefined);
failSettingsRead=false;
assert.equal((await invoke('inventory','save_credentials',{key:'test-replacement',sellerId:'seller'})).status,403);
assert.equal((await invoke('manager','save_credentials',{key:'test-replacement',sellerId:'seller'})).status,200);
assert.equal(client.ozon_key,'test-replacement');
assert.equal(client.ozon_auto_sync,false);
assert.equal((await invoke('manager','push_stocks')).status,409);
assert.equal((await invoke('manager','save_credentials',{key:'',sellerId:''})).status,200);
assert.equal(client.ozon_connected,false);
assert.equal((await invoke('manager','save_credentials',{key:'test-reconnect',sellerId:'seller'})).status,200);
assert.equal(client.ozon_connected,true);
assert.equal(client.ozon_auto_sync,false);
assert.equal(stockCalls.length,3);
console.log('Ozon mock: opt-out, order import, role checks, serialization with disabling, per-batch recheck and fail closed');
