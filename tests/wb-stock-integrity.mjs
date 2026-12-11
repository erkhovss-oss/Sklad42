import {PGlite} from '@electric-sql/pglite';
import ts from 'typescript';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('..',import.meta.url)));
const core = fs.readFileSync('js/01-core.js','utf8');
const scannerCode = core.slice(core.indexOf('const US_LAYOUT_MAP'),core.indexOf('// ---------- ЗВУК'));
const scanner = vm.createContext({});
vm.runInContext(scannerCode,scanner);
const gs = String.fromCharCode(29);
const segments = ['0104607009520001211234567890123','91TEST','92'+'X'.repeat(44)];
const fullKiz = segments.join(gs);
for(const scan of [segments.join(''),segments[0]+gs+segments[1]+segments[2],
  segments[0]+'\uFFFD'+segments[1]+gs+segments[2],']d2'+fullKiz]){
  const normalized = scanner.normalizeKizInput(scan);
  assert.equal(normalized.code,fullKiz);
  assert.equal(normalized.gsCount,2);
}
assert.equal(scanner.normalizeKizInput(fullKiz).restored,false);
const truncated = fullKiz.slice(0,-1);
assert.equal(scanner.normalizeKizInput(truncated).code,truncated);

function scanKeys(options, keys){
  const input={dataset:{},value:'',selectionStart:0,selectionEnd:0,
    addEventListener(_event,handler){this.handle=handler;}};
  scanner.forceEnglishInput(input,options);
  for(const key of keys) input.handle({...key,preventDefault(){}});
  return input.value;
}
assert.equal(scanKeys({f8AsGs:true},[
  {key:'F8'},{key:']',code:'BracketRight',ctrlKey:true},{key:'Ф',code:'KeyA',shiftKey:false},
]),gs+gs+'a');
assert.equal(scanKeys({},[{key:'F8'}]),'');

const withQuote = ['01046070095200012112345"7890123',segments[1],segments[2]].join(gs);
const serialized = JSON.stringify(withQuote);
for(const input of [withQuote,serialized,JSON.stringify([withQuote]),serialized.slice(1,-1)]){
  assert.equal(scanner.normalizeKizInput(input).code,withQuote);
}
assert.equal(scanner.normalizeKizInput(JSON.stringify([withQuote,fullKiz])).invalidFormat,true);
assert.equal(scanner.normalizeKizInput(serialized.replace(/\\u001d/g,'\\\\u001d')).invalidFormat,true);

const fbs = fs.readFileSync('js/05-fbs.js','utf8');
const canceledOrder = {orderId:1,clientId:'c',supplierStatus:'new'};
const shortageOrder = {orderId:2,clientId:'c',supplierStatus:'new'};
const assemblyErrors = [];
const assemblyCalls = [];
let cancelOnAssemble = false;
let failB2b = false;
let throttleOnce = false;
let clock = 0;
const waitTimes = [];
const canceledResponse = () => ({error:{context:Response.json({code:'ORDER_CANCELED',
  error:'Заказ отменён в WB',supplierStatus:'new',wbStatus:'declined_by_client'},{status:409})}});
const assembly = vm.createContext({fbsOrders:[{...canceledOrder},shortageOrder],fbsSelectedOrders:[1,2],
  assemblingOrder:null,clients:[],window:{},loadInventory:async()=>{},renderFbsBody(){},
  Date:{now:()=>clock},Math:{random:()=>0,max:Math.max,min:Math.min},
  setTimeout:(resume,delay)=>{waitTimes.push(delay);clock+=delay;resume();},
  document:{getElementById:()=>({value:''})},setFbsView(){ throw Error('Неожиданное переключение вкладки'); },
  findInventoryItem:()=>({sku:'A'}),toast:msg=>assemblyErrors.push(msg),
  sb:{functions:{invoke:async(slug,{body})=>{
    assemblyCalls.push(body.action);
    if(body.orderId===2) return {data:{error:'Недостаточно товара'}};
    if(body.orderId===3 && body.action==='assemble'){
      if(!throttleOnce) return {data:{ok:true,wbSupplyId:'test-supply'}};
      throttleOnce=false;
      return {error:{context:Response.json({error:'WB 429',retryAfterSeconds:9},{status:429})}};
    }
    if(failB2b && body.action==='assemble') return {data:{error:'FailedToAddSupplyOrder'}};
    if(failB2b && slug==='wb-b2b-supply-ts') return {data:{error:'Заказ закрыт'}};
    return cancelOnAssemble && body.action==='deduct_fbs' ? {data:{ok:true}} : canceledResponse();
  }}}});
vm.runInContext(fbs.slice(fbs.indexOf('const FBS_WB_CANCELED'),fbs.indexOf('function fbsStatusBadge')),assembly);
vm.runInContext(fbs.slice(fbs.indexOf('async function bulkAssembleSelectedFbsOrders'),fbs.indexOf('async function cancelFbsOrder')),assembly);
await assembly.bulkAssembleSelectedFbsOrders();
assert.equal(assembly.fbsTabOf(assembly.fbsOrders[0]),'cancel');
assert.deepEqual(Array.from(assembly.fbsSelectedOrders),[2]);
assert.deepEqual(assemblyCalls,['deduct_fbs','deduct_fbs']);
assert.match(assemblyErrors.at(-2),/перенесён в «Отменённые»/);
assert.equal(assembly.fbsTabOf(shortageOrder),'new');
assert.match(assemblyErrors.at(-1),/Недостаточно товара/);
cancelOnAssemble = true;
canceledOrder.wbStatus = null;
await assembly.finishAssembleOrder(canceledOrder,null,true);
assert.equal(assembly.fbsTabOf(canceledOrder),'cancel');
assert.deepEqual(assemblyCalls.slice(-2),['deduct_fbs','assemble']);
failB2b = true;
canceledOrder.wbStatus = null;
await assembly.finishAssembleOrder(canceledOrder,null,true);
assert.equal(assembly.fbsTabOf(canceledOrder),'cancel');
assert.deepEqual(assemblyCalls.slice(-4),['deduct_fbs','assemble','add_order','check_order_cancellation']);
canceledOrder.wbStatus = null;
canceledOrder.isB2b = false;
await assembly.finishAssembleOrder(canceledOrder,null,true);
assert.deepEqual(assemblyCalls.slice(-2),['deduct_fbs','assemble']);
const retryOrder={orderId:3,clientId:'c',supplierStatus:'new',isB2b:false};
throttleOnce=true;
await assembly.finishAssembleOrder(retryOrder,null,true);
assert.deepEqual(assemblyCalls.slice(-3),['deduct_fbs','assemble','assemble']);
assert.deepEqual(waitTimes,[9000]);
assert.equal(retryOrder.supplierStatus,'confirm');
assert.match(assemblyErrors.at(-1),/на сборке/);
assembly.findInventoryItem=()=>null;
canceledOrder.wbStatus = null;
await assembly.finishAssembleOrder(canceledOrder,null,true);
assert.equal(assembly.fbsTabOf(canceledOrder),'cancel');
assert.equal(assemblyCalls.at(-1),'check_order_cancellation');
assert.equal(assembly.fbsTabOf({supplierStatus:'confirm',wbStatus:'declined_by_client'}),'cancel');
assert.equal(assembly.fbsTabOf({supplierStatus:'complete',wbStatus:'canceled_by_client'}),'done');

const fbsMessages = fbs.slice(fbs.indexOf('function notifyFbsKizAccepted'),fbs.indexOf('function watchPendingKiz'));
const signals = [];
const messages = [];
const notification = vm.createContext({playBeep:type=>signals.push(type),toast:message=>messages.push(message)});
vm.runInContext(fbsMessages,notification);
notification.notifyFbsKizAccepted(1,'filled');
assert.deepEqual(signals,[]);
assert.match(messages.at(-1),/без проверки/);
notification.notifyFbsKizAccepted(1,'sgtinIntroduced');
assert.deepEqual(signals,['ok']);
assert.match(messages.at(-1),/КИЗ проверен WB/);
notification.notifyFbsKizRejected(2);
assert.deepEqual(signals,['ok','error']);

const statusView = vm.createContext({});
vm.runInContext(fbs.slice(fbs.indexOf('function renderKizStatusLabel'),fbs.indexOf('function renderFbsWarehouseBadge')),statusView);
for(const status of ['pending','rejected','attached','verify_failed']){
  const label = statusView.renderKizStatusLabel({requiresKiz:true,kizCode:withQuote,kizDecision:serialized,kizStatus:status});
  assert.ok(!label.includes(segments[0].slice(0,18)));
}

const db=new PGlite();
await db.exec(`
create role anon; create role authenticated; create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql as 'select null::uuid';
create table employees(id text,name text,active bool,auth_user_id uuid, warehouse_id text, role_id text);
create table roles(id text primary key, permissions jsonb);
create function current_employee() returns employees language sql security definer set search_path to 'public' as 'select e.* from public.employees e where e.auth_user_id=auth.uid() and e.active limit 1';
create function has_permission(text) returns bool language sql as 'select true';
create function is_active_staff() returns bool language sql as 'select true';
create schema vault;
create table vault.decrypted_secrets(name text, decrypted_secret text);
create schema net;
create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int) returns int language sql as 'select 1';
create table clients (id text, name text, stock_allocation_mode text, wb_connected bool, wb_key text, wb_auto_sync bool, wb_warehouse_id text);
create table inventory (sku text,client_name text,size text,warehouse_id text, qty int, name text, barcode text, is_kit bool, kit_mode text, wb_allocated_qty int, ozon_allocated_qty int, safety_buffer int, primary key(sku,client_name,size,warehouse_id));
create table inventory_barcodes(barcode text,sku text,client_name text,size text);
create table warehouses(id text primary key,name text);
create table movement_log(sku text,name text,delta int,type text,client_name text,size text,employee_id text,employee_name text);
create table returns(id text primary key,sku text,name text,size text,client_name text,warehouse_id text,qty int,order_id text,reason text,resolution text,employee_id text,employee_name text);
create table wb_orders(order_id bigint primary key,client_id text,client_name text,barcode text,article text,supplier_status text,wb_status text,kiz_status text);
alter table wb_orders add column wb_supply_id text;
create table wb_supplies(id text primary key, client_id text, closed_at timestamptz);
create table dds_entries(id text primary key, client_id text, type text, category text, amount numeric, warehouse_id text, date date);
create table wb_fbs_stock_operations(order_id bigint primary key,client_id text,state text,items jsonb,updated_at timestamptz default now());
create table kit_components(kit_sku text,kit_size text,kit_client_name text,kit_warehouse_id text,component_sku text,component_size text,qty_needed numeric);
create table ozon_orders(article text,client_name text,status text,qty int);
create table ozon_offers(offer_id text,client_name text,inv_sku text,inv_size text,status text);
insert into clients(id,name,stock_allocation_mode,wb_connected,wb_key,wb_auto_sync,wb_warehouse_id) values('c','C','shared',true,'synthetic',true,'1');
insert into vault.decrypted_secrets values ('wms_wb_cron_token','synthetic'), ('wms_wb_project_url','https://invalid.example');
insert into inventory(sku,client_name,size,warehouse_id,qty,name,barcode,is_kit,kit_mode) values
('A','C','','MAIN',100,'A','10',false,null),('B','C','','MAIN',5,'B','20',false,null),('K','C','','MAIN',0,'K','30',true,'virtual');
insert into kit_components values ('K','','C','MAIN','A','',2),('K','','C','MAIN','B','',1);
insert into wb_orders values (1,'c','C','30','K','new',null,'pending');
insert into ozon_orders values ('A','C','awaiting_packaging',1);
`);
for(const f of fs.readdirSync('supabase/migrations').sort()) await db.exec(fs.readFileSync('supabase/migrations/'+f,'utf8'));
const first=async (q,args)=>Object.values((await db.query(q,args)).rows[0])[0];
await db.exec(`
  insert into wb_supplies values ('before','c','2026-12-10 20:59Z'), ('late','c','2026-12-10 21:00Z'),
    ('other','b','2026-12-11 20:59Z'), ('next','c','2026-12-11 21:00Z'), ('open','c',null);
  insert into wb_orders (order_id,client_id,client_name,supplier_status,wb_supply_id) values
    (10001,'c','C','complete','before'),(10002,'c','C','complete','late'),
    (10003,'b','B','complete','other'),(10004,'c','C','complete','next'),
    (10005,'c','C','complete','open'),(10006,'c','C','cancel','late'),
    (10007,'c','C','confirm','late'),(10008,'c','C','complete','other');
  insert into dds_entries values
    ('FBS-SHIP-10001','c','income','Отгрузка FBS',45,'MAIN','2026-12-11'),
    ('FBS-SHIP-10002','c','income','Отгрузка FBS',45.25,'MAIN','2026-12-10'),
    ('FBS-SHIP-10003','b','income','Отгрузка FBS',50,'MAIN','2026-12-11'),
    ('FBS-SHIP-10006','c','income','Отгрузка FBS',45,'MAIN','2026-12-11');
`);
const shipmentStats=client=>first("select get_fbs_shipments_stats('2026-12-11','2026-12-11',$1)",[client]);
assert.deepEqual(await shipmentStats(null),{wb:{total:2},byDay:[{d:'2026-12-11',wb:2,ozon:0}],revenue:{wb:9525}});
assert.deepEqual(await shipmentStats('C'),{wb:{total:1},byDay:[{d:'2026-12-11',wb:1,ozon:0}],revenue:{wb:4525}});
assert.equal((await shipmentStats('unknown')).wb.total,0);
assert.equal(await first("select has_function_privilege('anon','public.get_fbs_shipments_stats(date,date,text)','execute')"),false);
assert.equal(await first("select has_function_privilege('authenticated','public.get_fbs_shipments_stats(date,date,text)','execute')"),true);
await db.exec("delete from wb_orders where order_id between 10001 and 10008; truncate wb_supplies;");
const firstCooldown = await first("select record_wb_order_rate_limit('c',60)");
assert.deepEqual(await first("select record_wb_order_rate_limit('c',10)"),firstCooldown);
assert.equal(await first("select count(*)::int from wb_order_rate_limits where client_id='other'"),0);
for(const role of ['anon','authenticated','service_role']){
  assert.equal(await first("select has_table_privilege($1,'public.wb_order_rate_limits','select')",[role]),role==='service_role');
  assert.equal(await first("select has_function_privilege($1,'public.record_wb_order_rate_limit(text,integer)','execute')",[role]),role==='service_role');
  for(const signature of ['wb_fbs_deduct(bigint,text,text,text,text,text,text)',
    'wb_fbs_restore(bigint,text,text,text,text,text,text,text,text)']){
    assert.equal(await first("select has_function_privilege($1,$2,'execute')",[role,signature]),role==='service_role');
  }
}
const dateInMoscow = await first("select to_char(statement_timestamp() at time zone 'Europe/Moscow','DD.MM.YYYY')");
assert.equal(await first("select next_wb_supply_name('cabinet-a')"),`Телепак - ${dateInMoscow} - 1`);
assert.equal(await first("select next_wb_supply_name('cabinet-a')"),`Телепак - ${dateInMoscow} - 2`);
assert.equal(await first("select next_wb_supply_name('cabinet-b')"),`Телепак - ${dateInMoscow} - 1`);
await db.exec("insert into wb_supply_daily_numbers values ('cabinet-c', (now() at time zone 'Europe/Moscow')::date-1, 7)");
assert.equal(await first("select next_wb_supply_name('cabinet-c')"),`Телепак - ${dateInMoscow} - 1`);
assert.equal(await first("select has_function_privilege('authenticated','public.next_wb_supply_name(text)','execute')"),false);
await db.exec(`select trigger_wb_fetch_new(); select trigger_wb_push_stocks(); select trigger_wb_recheck_pending_kiz();`);
assert.equal(await first("select wb_available from get_available_stock('C') where sku='A'"),97);
const deduct=(id,sku)=>first("select wb_fbs_deduct($1,'c',$2,'','MAIN','staff','Tester')",[id,sku]);
const restore=(id,sku,mode)=>first("select wb_fbs_restore($1,'c',$2,'','MAIN',$3,'synthetic','staff','Tester')",[id,sku,mode]);
const qty=(sku,wh='MAIN')=>first("select qty from inventory where sku=$1 and warehouse_id=$2",[sku,wh]);
assert.deepEqual((await Promise.all([deduct(1,'K'),deduct(1,'K')])).map(x=>x.applied),[true,false]);
assert.equal(await qty('A'),98);
assert.equal(await first("select wb_available from get_available_stock('C') where sku='A'"),97);
await assert.rejects(restore(1,'K','restock'),/активен/);
await db.exec("update wb_orders set supplier_status='cancel' where order_id=1; update kit_components set qty_needed=4 where component_sku='A';");
await assert.rejects(restore(1,'B','restock'),/не соответствует/);
assert.deepEqual((await Promise.all([restore(1,'K','restock'),restore(1,'K','restock')])).map(x=>x.applied),[true,false]);
assert.equal(await qty('A'),100);
assert.equal(await qty('B'),5);
assert.equal(await qty('K'),0);
await assert.rejects(deduct(1,'K'),/уже возвращён/);
await db.exec("insert into wb_orders values (2,'c','C','30','K','new',null,null);");
await deduct(2,'K');
await db.exec("update wb_orders set supplier_status='complete' where order_id=2;");
assert.equal((await restore(2,'K','defect')).applied,true);
assert.equal(await qty('A','BRAK'),4);
assert.equal(await qty('B','BRAK'),1);
assert.equal(await qty('A'),96);
assert.equal(await first("select wb_available from get_available_stock('C') where sku='A'"),95);
await db.exec("insert into wb_orders values (3,'c','C','10','A','new',null,null);");
await deduct(3,'A');
await db.exec("update wb_orders set supplier_status='cancel' where order_id=3; update wb_fbs_stock_operations set product=null where order_id=3;");
assert.equal((await restore(3,'A','restock')).applied,true);
assert.equal(await qty('A'),96);
await db.exec("update inventory set qty=0 where sku='B' and warehouse_id='MAIN'; insert into wb_orders values (4,'c','C','30','K','new',null,null);");
await assert.rejects(deduct(4,'K'),/Недостаточно/);
assert.equal(await qty('A'),96);
assert.equal(await first("select count(*)::int from wb_fbs_stock_operations where order_id=4"),0);
await assert.rejects(first("select record_inventory_return('RET-00000000-0000-0000-0000-000000000001','A','C','','MAIN',2,null,'','restock')"),/Нет доступа/);
await db.exec(`create or replace function auth.uid() returns uuid language sql as 'select ''11111111-1111-1111-1111-111111111111''::uuid';
insert into employees (id,name,active,auth_user_id,warehouse_id) values ('staff','Tester',true,'11111111-1111-1111-1111-111111111111','MAIN');`);
const manualReturn=(id,mode)=>first("select record_inventory_return($1,'A','C','','MAIN',2,null,'',$2)",[id,mode]);
const requestId='RET-00000000-0000-0000-0000-000000000001';
assert.equal(await manualReturn(requestId,'defect'),true);
assert.equal(await manualReturn(requestId,'defect'),false);
assert.equal(await qty('A','BRAK'),6);
assert.equal(await qty('A'),96);
console.log('Postgres: reservations, deduction, changed BOM, cancellation, duplicate retries, defect, legacy regular return, rollback, cron functions');
for(const slug of ['wb-orders-ts','wb-sync-stocks-ts','wb-b2b-supply-ts','wb-supply-return-ts','wb-supply-ts']){
  const src=fs.readFileSync('supabase/functions/'+slug+'/index.ts','utf8');
  const result=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});
  assert.equal(result.diagnostics.length,0);
  if(slug==='wb-supply-ts'){
    const requests=[];
    const db={auth:{getUser:async token=>({data:{user:token==='staff'?{id:'staff'}:null}})},
      rpc:async()=>({data:true}),from:()=>({select:()=>({eq:()=>({single:async()=>({data:{wb_key:'unused-live-key'}})})})})};
    const sandbox={exports:{},require:()=>({createClient:()=>db}),Deno:{env:{get:key=>({SUPABASE_URL:'https://invalid.example',WMS_WB_TEST_TOKEN:'sandbox-only'})[key]}},Response,Request,URL,URLSearchParams,
      fetch:async(url,options)=>{
        assert.equal(options.headers.Authorization,'sandbox-only');
        const parsed=new URL(url);
        assert.equal(parsed.hostname,'marketplace-api-sandbox.wildberries.ru');
        assert.equal(parsed.pathname,'/api/marketplace/v3/fbs/supplies/WB-GI-123/shipping-points');
        assert.equal(parsed.searchParams.get('city'),'Москва');
        assert.equal(parsed.searchParams.get('officeType'),'sc,sw,pp,pfc,gpp');
        assert.equal(parsed.searchParams.has('cargoType'),false);
        requests.push(parsed.searchParams.get('shippingDt'));
        return Response.json({shippingPoints:[{id:7,officeType:'pfc',available:true},{id:8,officeType:'pp',available:false}]});
      }};
    vm.runInNewContext(result.outputText,sandbox);
    const invoke=(body,token='staff')=>sandbox.exports.default.fetch(new Request('https://invalid.example',{
      method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify({clientId:'c',action:'shipping_points',city:'Москва',...body})}));
    assert.equal((await invoke({},'anonymous')).status,401);
    assert.match((await (await invoke({shippingDt:'2026-11-30'})).json()).error,/Выберите поставку/);
    assert.equal(requests.length,0);
    const reply=await (await invoke({supplyId:'WB-GI-123',shippingDt:'2026-11-30'})).json();
    assert.deepEqual(reply.points.map(point=>[point.id,point.officeType,point.available]),[[7,'pfc',true],[8,'pp',false]]);
    await invoke({supplyId:'WB-GI-123'});
    assert.equal(requests[0],'2026-11-30');
    assert.match(requests[1],/^\d{4}-\d{2}-\d{2}$/);
    console.log('WB shipping mock: supply/date/city query, point types, availability and existing authorization');
    continue;
  }
  if(slug==='wb-supply-return-ts'){
    const requestBatches=[], savedBatches=[];
    let ambiguous=false;
    const sb={
      auth:{getUser:async()=>({data:{user:{id:'synthetic-user'}}})},
      rpc:async(name)=>({data:name==='next_wb_supply_name'?'Телепак - 28.11.2026 - 1':true}),
      from:table=>{
        let ids=[],writing=false;
        const q={select:()=>q,eq:()=>q,in:(_field,list)=>{ids=list;return q;},
          update:()=>{writing=true;return q;},insert:async()=>({error:null}),
          single:async()=>({data:{id:'c',name:'Synthetic',wb_key:'unused-live-key'}}),
          maybeSingle:async()=>({data:{id:'WB-GI-SAND-1'}}),
          then:resolve=>{
            if(writing) savedBatches.push(Array.from(ids));
            return Promise.resolve({data:ids.map(id=>({order_id:id,wb_supply_id:'old',wb_warehouse_id:'1'}))}).then(resolve);
          }};
        return q;
      },
    };
    const sandbox={exports:{},require:()=>({createClient:()=>sb}),Deno:{env:{get:key=>({SUPABASE_URL:'https://invalid.example',WMS_WB_TEST_TOKEN:'sandbox-only'})[key]}},Response,Request,URL,
      fetch:async(url,init)=>{
        assert.equal(new URL(url).hostname,'marketplace-api-sandbox.wildberries.ru');
        if(init.method==='PATCH'){
          const batch=JSON.parse(init.body).orders;
          requestBatches.push(batch);
          return ambiguous ? Response.json({}, {status:409}) : new Response(null,{status:204});
        }
        if(init.method==='POST') return Response.json({id:'WB-GI-SAND-1'},{status:201});
        if(url.endsWith('/order-ids')) return Response.json({orderIds:[1]});
        return Response.json({done:false});
      }};
    vm.runInNewContext(result.outputText,sandbox);
    const invoke=async body=>(await sandbox.exports.default.fetch(new Request('https://invalid.example',{method:'POST',
      headers:{Authorization:'Bearer synthetic'},body:JSON.stringify({clientId:'c',...body})}))).json();
    const all=Array.from({length:205},(_,i)=>i+1);
    const manual=await invoke({orderIds:all,targetSupplyId:'WB-GI-SAND-1'});
    assert.equal(manual.moved,205);
    assert.deepEqual(requestBatches.map(x=>x.length),[100,100,5]);
    assert.deepEqual(savedBatches,requestBatches);
    requestBatches.length=0;savedBatches.length=0;
    const partial=await invoke({orderIds:all.slice(0,50),createHolding:true});
    assert.equal(partial.moved,50);
    assert.equal(requestBatches.length,1);
    ambiguous=true;
    requestBatches.length=0;savedBatches.length=0;
    const interrupted=await invoke({orderIds:all,targetSupplyId:'WB-GI-SAND-1'});
    assert.equal(interrupted.moved,1);
    assert.equal(interrupted.failed.length,204);
    assert.equal(requestBatches.length,1);
    assert.equal(savedBatches.length,1);
    assert.equal(savedBatches[0].join(','),'1');
    console.log('WB transfer mock: 50 orders in one request, 205 in three, reconcile ambiguous transfer before updating WMS');
    continue;
  }

  if(slug==='wb-b2b-supply-ts'){
    let allowed=false, status='new', employeeWarehouse='OTHER';
    let confirmed=false;
    const calls=[];
    const sb={
      auth:{getUser:async()=>({data:{user:{id:'staff-auth'}}})},
      from:(table)=>{
        const query={
          select:()=>query, eq:()=>query,
          insert:async()=>({}),
          order:async()=>({data:[]}),
          update:(row)=>{confirmed=row.supplier_status==='confirm';return query;},
          single:async()=>({data:{wb_key:'synthetic'}}),
          maybeSingle:async()=>({data:table==='wb_fbs_stock_operations'
            ? {state:'deducted',items:[{warehouse:'MAIN'}]}
            : confirmed ? {order_id:1} : {wb_warehouse_id:'1',supplier_status:status,requires_kiz:true,wb_status:null}}),
        };
        return query;
      },
      rpc:async(name,args)=>({data:name==='next_wb_supply_name' ? 'Телепак - 10.10.2026 - 1' : name==='current_employee'
        ? {id:'staff',warehouse_id:employeeWarehouse} : args.permission_name==='fbs' && allowed}),
    };
    const sandbox={exports:{},require:()=>({createClient:()=>sb}),Deno:{env:{get:key=>({SUPABASE_URL:'https://invalid.example',WMS_WB_TEST_TOKEN:'sandbox-only'})[key]}},Response,Request,URL,URLSearchParams,
      fetch:async(url,init)=>{
        assert.equal(new URL(url).hostname,'marketplace-api-sandbox.wildberries.ru');
        calls.push(init.method);
        if(init.method==='POST'){
          assert.deepEqual(JSON.parse(init.body),{name:'Телепак - 10.10.2026 - 1'});
          return Response.json({id:'WB-GI-SAND-1'},{status:201});
        }
        assert.deepEqual(JSON.parse(init.body),{orders:[1]});
        return new Response(null,{status:204});
      }};
    vm.runInNewContext(result.outputText,sandbox);
    const invoke=(kizCode)=>sandbox.exports.default.fetch(new Request('https://invalid.example',{method:'POST',
      headers:{Authorization:'Bearer synthetic'},body:JSON.stringify({clientId:'c',orderId:1,action:'add_order',kizCode})}));
    assert.equal((await invoke()).status,403);
    allowed=true;
    status='cancel';
    assert.match((await (await invoke()).json()).error,/закрыт/);
    status='new';
    assert.equal((await invoke('synthetic')).status,403);
    assert.deepEqual(calls,[]);
    employeeWarehouse='MAIN';
    const accepted=await invoke();
    assert.equal(accepted.status,200);
    assert.equal((await accepted.json()).wbSupplyId,'WB-GI-SAND-1');
    assert.equal(confirmed,true);
    assert.deepEqual(calls,['POST','PATCH']);
    console.log('WB B2B mock: permission, warehouse, KIZ, canceled order and successful confirmation');
    continue;
  }
  if(slug==='wb-orders-ts'){
    const orders=new Map();
    const historyCursors=[];
    const statusRequests=[];
    const statusRows=[
      {order_id:30,supplier_status:'complete',wb_status:'waiting',order_created_at:new Date().toISOString()},
      {order_id:31,supplier_status:'complete',wb_status:null,order_created_at:new Date().toISOString()},
      {order_id:32,supplier_status:'complete',wb_status:'sold',order_created_at:new Date().toISOString()},
      {order_id:33,supplier_status:'complete',wb_status:'waiting',order_created_at:new Date(Date.now()-31*86400000).toISOString()},
      {order_id:34,supplier_status:'new',wb_status:'waiting',order_created_at:new Date().toISOString()},
    ];
    let upstream=0, pushes=0, deductions=0, sentKiz;
    let orderAutoSync=true, orderWarehouses=['1','2'];
    let supplierStatus="new", wbStatus=null, wbRequiresKiz=true, currentKiz=null;
    let remoteStatus, deductError, patchStatus=409, attachedOrderIds=[];
    let assignedSupply='test-supply', candidateSupplies=[], chosenWarehouse='2';
    let retryAt=null, supplyLookups=0;
    const closedSupplies=[];
    const supplyRequests=[];
    let orderReserved=false;
    const cancellationUpdates=[];
    let metaRows=[{orderId:1,meta:{sgtin:{status:'filled'}}}];
    const pendingRows=[12,13,14,15,16].map(id=>({order_id:id,kiz_code:'synthetic',
      kiz_status:id>=15?'attached':'pending',kiz_updated_at:null,supplier_status:'confirm'}));
    const supplyKizRows=[];
    const metaRequests=[];
    const verdictUpdates=[];
    const stockHealthWrites=[];
    let orderHandler;
    const sb={
      auth:{getUser:async()=>({data:{user:{id:'staff-auth'}}})},
      from:(table)=>{
        let requested, filterColumn, supplyUpdate;
        let statusFilter, statusPatch;
        const filters={};
        const query={
          then:resolve=>Promise.resolve({data:filterColumn==='wb_supply_id' ? [{wb_supply_id:'matching'}] :
            requested?.filter(id=>orders.has(id)).map(id=>({order_id:id,wb_warehouse_id:chosenWarehouse}))}).then(resolve),
          eq:(field,value)=>{if(field==='id'&&supplyUpdate) closedSupplies.push(value);filters[field]=value;return query;},
          in:(field,ids)=>{requested=ids;filterColumn=field;return query;}, not:()=>query,
          is:(field,value)=>{filters[field]=value;return query;},
          or:(filter)=>{statusFilter=filter;return query;},
          range:async(from,to)=>{
            if(filters.wb_supply_id) return {data:supplyKizRows.filter(row=>
              row.client_id===filters.client_id && row.wb_supply_id===filters.wb_supply_id &&
              row.supplier_status===filters.supplier_status).slice(from,to+1)};
            const match=statusFilter.match(/^supplier_status\.not\.in\.\(cancel,complete\),and\(supplier_status\.eq\.complete,order_created_at\.gte\.([^,]+),or\(wb_status\.is\.null,wb_status\.not\.in\.\(([^)]+)\)\)\)$/);
            assert.ok(match,statusFilter);
            const [,cutoff,terminal]=match;
            return {data:statusRows.filter(row=>row.supplier_status!=='cancel' && (row.supplier_status!=='complete' ||
              (row.order_created_at>=cutoff && !terminal.split(',').includes(row.wb_status)))).slice(from,to+1).map(row=>({...row}))};
          },
          select:()=>{
            if(!statusPatch) return query;
            const row=statusRows.find(row=>row.order_id===filters.order_id &&
              row.supplier_status===filters.supplier_status && row.wb_status===filters.wb_status);
            if(!row) return {data:[]};
            Object.assign(row,statusPatch);
            return {data:[{order_id:row.order_id}]};
          },
          order:()=>query, limit:async()=>({data:table==='wb_supplies'?candidateSupplies:pendingRows}),
          maybeSingle:async()=>({data: table==='wb_orders'
            ? {order_id:1,requires_kiz:wbRequiresKiz,supplier_status:supplierStatus,wb_status:wbStatus,wb_supply_id:assignedSupply,wb_warehouse_id:chosenWarehouse,kiz_code:currentKiz}
            : table==='wb_fbs_stock_operations' ? {state:'deducted',items:[{warehouse:'MAIN'}]}
            : table==='inventory' ? {requires_kiz:true}
            : table==='wb_order_rate_limits' ? {retry_at:retryAt}
            : {id:'c',name:'C',wb_key:'synthetic',wb_warehouse_id:orderWarehouses[0]??null,wb_warehouse_ids:orderWarehouses,wb_auto_sync:orderAutoSync,wb_connected:true}}),
          single:async()=>({data:table==='employees'
            ? {id:'staff',name:'Tester',role_id:'test',warehouse_id:'MAIN'}
            : {permissions:{fbs:true}}}),
        };
        return {
        select:()=>query,
        upsert:(rows)=>({select:async()=>{
          const fresh=rows.filter(r=>!orders.has(r.order_id));
          for(const r of fresh) orders.set(r.order_id,r);
          return {data:fresh};
        }}),
        update:(patch)=>{
          if(table==='clients' && ('wb_last_sync_error' in patch || 'wb_last_synced_at' in patch)) stockHealthWrites.push(patch);
          supplyUpdate=table==='wb_supplies' && patch.status==='closed';
          if(patch.kiz_status) verdictUpdates.push(patch);
          if(patch.wb_status){
            if(['sorted','sold'].includes(patch.wb_status)) statusPatch=patch;
            else { cancellationUpdates.push(patch); wbStatus=patch.wb_status; supplierStatus=patch.supplier_status; }
          }
          return query;
        },
      }; },
      rpc:async(name,args)=>{
        if(name==='wb_fbs_deduct'){ deductions++; if(deductError) return {error:{message:deductError}}; }
        if(name==='record_wb_order_rate_limit'){
          retryAt=new Date(Date.now()+args.p_retry_seconds*1000).toISOString();
          return {data:retryAt};
        }
        return {data:name==='get_available_stock'?[{barcode:'10',wb_available:100-orders.size-Number(orderReserved && !wbStatus)}]:true};
      },
    };
    const sandbox={exports:{},require:()=>({createClient:()=>sb}),Deno:{serve:handler=>{orderHandler=handler;},env:{get:k=>({SUPABASE_URL:'https://invalid.example',SUPABASE_SERVICE_ROLE_KEY:'test-token',WMS_WB_CRON_TOKEN:'cron-test',WMS_WB_TEST_TOKEN:'sandbox-only'})[k]}},Response,Request,URL,URLSearchParams,console:{warn(){}},
      fetch:async(url, init)=>{
        if(url.endsWith('/meta/sgtin')){
          sentKiz=JSON.parse(init.body).sgtins[0];
          return new Response(null,{status:204});
        }
        if(url.endsWith('/orders/meta')){
          const ids=JSON.parse(init.body).orders;
          metaRequests.push(ids);
          assert.ok(ids.length<=100);
          return Response.json({orders:metaRows.filter(row=>ids.includes(row.id??row.orderId))});
        }
        const parsedUrl = new URL(url);
        if(parsedUrl.pathname==='/api/v3/orders'){
          const params=parsedUrl.searchParams;
          assert.equal(params.get('limit'),'1000');
          assert.ok(params.has('next'));
          assert.equal(Number(params.get('dateTo'))-Number(params.get('dateFrom')),30*86400-1);
          const next=params.get('next');
          historyCursors.push(next);
          return next==='0'
            ? Response.json({next:12,orders:[{id:1,warehouseId:1},{id:20,warehouseId:2,supplyId:'synthetic'},{id:21,warehouseId:5}]})
            : Response.json({next:0,orders:[{id:22,warehouseId:2},{id:23,warehouseId:2}]});
        }
        if(parsedUrl.pathname==='/api/v3/orders/status'){
          const ids=JSON.parse(init.body).orders;
          statusRequests.push(...ids);
          if(ids.length===1 && ids[0]===1) return Response.json({orders:remoteStatus ? [remoteStatus] : []});
          if(ids.includes(30)){
            statusRows.find(row=>row.order_id===34).supplier_status='confirm';
            return Response.json({orders:[
              {id:30,supplierStatus:'complete',wbStatus:'sorted'},
              {id:31,supplierStatus:'complete',wbStatus:'sold'},
              {id:32,supplierStatus:'complete',wbStatus:'sorted'},
              {id:34,supplierStatus:'new',wbStatus:'sorted'},
            ]});
          }
          return Response.json({orders:[{id:20,supplierStatus:'complete',wbStatus:'sold'},
            {id:22,supplierStatus:'cancel',wbStatus:'canceled'}]});
        }
        if(parsedUrl.pathname.endsWith('/supplies/test-supply/orders') && init.method==='PATCH'){
          return Response.json({code:'FailedToAddSupplyOrder'},{status:patchStatus,headers:{'X-Ratelimit-Retry':'9'}});
        }
        if(parsedUrl.pathname.endsWith('/supplies/test-supply/order-ids')) return Response.json({orderIds:attachedOrderIds});
        if(parsedUrl.pathname.includes('/supplies/') && init.method==='GET'){
          supplyRequests.push(parsedUrl.pathname);
          if(parsedUrl.pathname.endsWith('/matching')){
            supplyLookups++;
            if(supplyLookups===1) return Response.json({}, {status:429,headers:{'X-Ratelimit-Retry':'13'}});
            return Response.json({}, {status:404});
          }
          if(parsedUrl.pathname.endsWith('/other-warehouse')) return Response.json({done:false});
          if(parsedUrl.pathname.endsWith('/other-warehouse/order-ids')) return Response.json({orderIds:[1]});
        }
        if(url.endsWith('/api/v3/orders/new')){
          assert.equal(new URL(url).hostname,'marketplace-api-sandbox.wildberries.ru');
          upstream++;
          return Response.json({orders:[{id:1,warehouseId:1,skus:['10'],requiredMeta:['sgtin']},{id:2,warehouseId:2,skus:['10']},{id:3,warehouseId:3,skus:['10']}]});
        }
        if(url.endsWith('/wb-sync-stocks-ts')){pushes++;return Response.json({ok:true});}
        throw Error('Unexpected endpoint');
      }};
    vm.runInNewContext(result.outputText,sandbox);
    const invoke=(headers,body={action:'fetch_new'})=>orderHandler(new Request('https://invalid.example',{method:'POST',headers,body:JSON.stringify({clientId:'c',...body})}));
    assert.equal((await invoke({})).status,401);
    assert.equal(upstream,0);
    const h={'x-wms-cron-token':'cron-test'};
    const fresh=await (await invoke(h)).json();
    assert.equal(fresh.fetched,2);
    assert.equal(fresh.skippedWrongWarehouse,1);
    assert.equal(orders.get(1).requires_kiz,true);
    assert.equal(orders.get(2).requires_kiz,null);
    assert.equal((await (await invoke(h)).json()).fetched,0);
    assert.deepEqual(stockHealthWrites,[]);
    assert.equal(pushes,1);
    const recovered=await (await invoke(h,{action:'discover_missing_orders'})).json();
    assert.deepEqual(historyCursors,['0','12']);
    assert.deepEqual(statusRequests,[20,22,23]);
    assert.equal(recovered.inserted,2);
    assert.equal(recovered.skippedWithoutStatus,1);
    assert.equal(orders.get(20).supplier_status,'complete');
    assert.equal(orders.get(20).wb_supply_id,'synthetic');
    assert.equal(orders.get(22).supplier_status,'cancel');
    assert.equal(orders.has(23),false);
    const synced=await (await invoke(h,{action:'sync_order_statuses'})).json();
    assert.deepEqual(statusRequests.slice(3),[30,31,34]);
    assert.equal(synced.total,3);
    assert.deepEqual(synced.changed,[
      {orderId:30,supplierStatus:'complete',wbStatus:'sorted'},
      {orderId:31,supplierStatus:'complete',wbStatus:'sold'},
    ]);
    assert.deepEqual(statusRows.map(row=>row.wb_status),['sorted','sold','sold','waiting','waiting']);
    assert.equal(statusRows.find(row=>row.order_id===34).supplier_status,'confirm');
    assert.equal(pushes,1);
    const staff={Authorization:'Bearer staff-test'};
    const deduction={action:'deduct_fbs',orderId:1,warehouse:'MAIN',sku:'A'};
    assert.equal((await invoke(staff,deduction)).status,200);
    assert.equal(deductions,1);
    wbRequiresKiz=false;
    assert.equal((await invoke(staff,deduction)).status,200);
    assert.equal(deductions,2);
    wbStatus='declined_by_client';
    const alreadyCanceled=await invoke(staff,deduction);
    assert.equal(alreadyCanceled.status,409);
    assert.equal((await alreadyCanceled.json()).code,'ORDER_CANCELED');
    assert.equal(deductions,2);
    wbStatus=null;
    deductError='Недостаточно товара A';
    const shortage=await invoke(staff,deduction);
    assert.equal((await shortage.json()).error,deductError);
    assert.equal(cancellationUpdates.length,0);
    deductError=null;
    remoteStatus={id:1,supplierStatus:'new',wbStatus:'declined_by_client'};
    const remoteCanceled=await invoke(staff,{action:'assemble',orderId:1});
    assert.equal(remoteCanceled.status,409);
    assert.equal((await remoteCanceled.json()).code,'ORDER_CANCELED');
    assert.equal(cancellationUpdates.length,1);
    assert.equal(wbStatus,'declined_by_client');
    assert.equal(pushes,1);
    wbStatus=null;
    orderReserved=true;
    const checked=await invoke(staff,{action:'check_order_cancellation',orderId:1});
    assert.equal((await checked.json()).code,'ORDER_CANCELED');
    assert.equal(pushes,2);
    wbStatus=null;
    orderReserved=false;
    remoteStatus=null;
    patchStatus=429;
    const readsBeforeThrottle=statusRequests.length;
    const throttled=await invoke(staff,{action:'assemble',orderId:1});
    assert.equal(throttled.status,429);
    assert.equal((await throttled.json()).retryAfterSeconds,9);
    assert.equal(statusRequests.length,readsBeforeThrottle);
    assert.equal((await invoke(h)).status,429);
    assert.equal(upstream,2);
    retryAt=new Date(Date.now()-1000).toISOString();
    assignedSupply=null;
    candidateSupplies=[{id:'other-warehouse'},{id:'matching'}];
    const lookupThrottled=await invoke(staff,{action:'assemble',orderId:1});
    assert.equal(lookupThrottled.status,429);
    assert.equal((await lookupThrottled.json()).retryAfterSeconds,13);
    assert.deepEqual(supplyRequests,['/api/v3/supplies/matching']);
    retryAt=null;
    const repairedLookup=await invoke(staff,{action:'assemble',orderId:1});
    assert.equal((await repairedLookup.json()).wbSupplyId,'other-warehouse');
    assert.deepEqual(closedSupplies,['matching']);
    assignedSupply='test-supply';
    patchStatus=500;
    attachedOrderIds=[1];
    const reconciled=await invoke(staff,{action:'assemble',orderId:1});
    assert.equal(reconciled.status,200);
    assert.equal((await reconciled.json()).wbSupplyId,'test-supply');
    const early = await invoke(staff,{action:'attach_kiz',orderId:1,kizCode:'synthetic'});
    assert.notEqual(early.status,200);
    assert.equal(sentKiz,undefined);
    supplierStatus='confirm';
    const scanned='010460700952000121SYNTHETIC\u001d91TEST';
    const response=await invoke(staff,{action:'attach_kiz',orderId:1,kizCode:scanned});
    assert.equal(response.status,200);
    assert.equal((await response.json()).kizStatus,'attached');
    assert.equal(sentKiz,scanned);
    currentKiz=scanned;
    metaRows=[{id:1,metaDetails:[{key:'sgtin',value:JSON.stringify([scanned]),decision:'sgtinIntroduced'}]}];
    const replacement=scanned.replace('SYNTHETIC','DIFFERENT');
    const retry=await invoke(staff,{action:'attach_kiz',orderId:1,kizCode:replacement});
    assert.equal((await retry.json()).kizStatus,'pending');
    assert.equal(sentKiz,replacement);
    verdictUpdates.length=0;
    metaRows=[
      {id:13,meta:{sgtin:{status:'filled'}},metaDetails:[{key:'sgtin',value:['synthetic'],decision:'sgtinNoGS'}]},
      {id:12,metaDetails:[{key:'sgtin',value:['synthetic'],decision:'sgtinIntroduced'}]},
      {id:14,meta:{sgtin:{value:['synthetic']}}},
      {id:15,metaDetails:[{key:'sgtin',value:'',decision:'optional'}]},
      {id:16,metaDetails:[{key:'sgtin',value:'["other-synthetic"]',decision:'sgtinIntroduced'}]},
    ];
    const recheck=await invoke(h,{action:'recheck_pending_kiz'});
    assert.equal(recheck.status,200);
    assert.equal((await recheck.json()).checked,5);
    assert.deepEqual(verdictUpdates.map(patch=>[patch.kiz_status,patch.kiz_decision]),[
      ['attached','sgtinIntroduced'],['rejected','sgtinNoGS'],['pending',null],['missing',null],['attached','sgtinIntroduced'],
    ]);
    assert.equal(verdictUpdates[3].kiz_code,null);
    assert.equal(verdictUpdates[4].kiz_code,'other-synthetic');

    const supplyId='WB-GI-100';
    const serialized='010460700952000121SYNTHETIC1234';
    const full=serialized+'\u001d91AAAA\u001d92BBBB';
    const tracked=[
      {id:100,kiz_status:'attached',kiz_code:full,value:JSON.stringify([serialized]),decision:'sgtinIntroduced'},
      {id:101,kiz_status:'missing',kiz_code:null,value:['recovered'],decision:'sgtinIntroduced'},
      {id:102,kiz_status:'attached',kiz_code:'keep',value:[],decision:'sgtinIntroduced'},
      {id:103,kiz_status:'attached',kiz_code:'keep',value:[],decision:'required',legacy:['keep']},
      {id:104,kiz_status:'pending',kiz_code:'latest-scan',value:['previous-scan'],decision:'sgtinIntroduced'},
      {id:105,kiz_status:'attached',kiz_code:'removed',value:'[]',decision:'required'},
      {id:106,kiz_status:'missing',kiz_code:null,value:['failed'],decision:'sgtinNoGS'},
      {id:107,kiz_status:'attached',kiz_code:'keep',value:'[bad json',decision:'required',legacy:[]},
      {id:108,kiz_status:'attached',kiz_code:'keep',value:['first','second'],decision:'sgtinIntroduced'},
      {id:109,kiz_status:'pending',kiz_code:full,value:[full.replace('BBBB','CCCC')],decision:'sgtinIntroduced'},
      {id:110,kiz_status:'pending',kiz_code:'retry-needed',value:[],decision:'sgtinNoGS'},
      {id:111,kiz_status:'pending',kiz_code:'new-scan',value:[],decision:'sgtinNoGS',updated:new Date().toISOString()},
    ];
    for(let id=112;id<=200;id++) tracked.push({id,kiz_status:null,kiz_code:null});
    for(const row of tracked) supplyKizRows.push({client_id:'c',wb_supply_id:supplyId,
      order_id:row.id,supplier_status:'confirm',kiz_status:row.kiz_status,kiz_code:row.kiz_code,kiz_updated_at:row.updated??null});
    supplyKizRows.push({...supplyKizRows[0],client_id:'another',order_id:201});
    supplyKizRows.push({...supplyKizRows[0],supplier_status:'cancel',order_id:202});
    metaRows=tracked.map(row=>({id:row.id,metaDetails:[{key:'sgtin',value:row.value,decision:row.decision}],
      ...(row.legacy ? {meta:{sgtin:{value:row.legacy}}} : {})}));
    verdictUpdates.length=0;
    metaRequests.length=0;
    assert.equal((await invoke(h,{action:'recheck_pending_kiz',wbSupplyId:supplyId})).status,403);
    const supplyCheck=await invoke(staff,{action:'recheck_pending_kiz',wbSupplyId:supplyId});
    assert.equal(supplyCheck.status,200);
    assert.deepEqual(metaRequests.map(ids=>ids.length),[100,1]);
    assert.deepEqual(metaRequests.flat(),tracked.map(row=>row.id));
    assert.deepEqual(verdictUpdates.map(patch=>[patch.kiz_status,patch.kiz_code]),[
      ['attached',full],['attached','recovered'],['missing',null],['rejected','failed'],['rejected','retry-needed'],
    ]);
    assert.deepEqual(await supplyCheck.json(),{ok:true,checked:5});
    assert.equal(sentKiz,replacement);
    const previousPushes=pushes;
    orderAutoSync=false;
    orders.delete(2);
    const optedOut=await (await invoke(h)).json();
    assert.equal(optedOut.fetched,1);
    assert.equal(orders.has(2),true);
    supplierStatus='new'; wbStatus=null; orderReserved=true;
    remoteStatus={id:1,supplierStatus:'new',wbStatus:'declined_by_client'};
    assert.equal((await invoke(staff,{action:'check_order_cancellation',orderId:1})).status,409);
    assert.equal(cancellationUpdates.at(-1).wb_status,'declined_by_client');
    assert.equal(pushes,previousPushes);
    orderWarehouses=[];
    const previousReads=upstream;
    assert.equal((await (await invoke(h)).json()).fetched,0);
    assert.equal(upstream,previousReads);
    console.log('WB orders mock: cron auth, selected warehouses, duplicate import, changed stock push, mandatory KIZ');
    continue;
  }
  let calls=[], current={}, desired=99;
  let warehouseIds=['1','2'], primaryWarehouseId='1', stockAutoSync=true, mayManageClients=true;
  let wbKey='synthetic', wbConnected=true;
  let afterStockRead;
  let holdStockWrite, notifyStockWrite;
  const failingReads=new Set();
  const failingWrites=new Set();
  const stockHealth={};
  const stockWarnings=[];
  let leased=false;
  const dbMock={from:(table)=>({select:()=>({eq:()=>({
    maybeSingle:async()=>({data:{size_ids:{'10':123},updated_at:new Date().toISOString()}}),
    single:async()=>({data:{name:'C',wb_key:wbKey,wb_warehouse_id:primaryWarehouseId,wb_warehouse_ids:warehouseIds,
      wb_connected:wbConnected,wb_auto_sync:stockAutoSync,...stockHealth}})})}),
    update:patch=>({eq:async()=>{
      if('wb_auto_sync' in patch) stockAutoSync=patch.wb_auto_sync;
      if('wb_key' in patch){wbKey=patch.wb_key;wbConnected=patch.wb_connected;}
      if('wb_warehouse_ids' in patch){warehouseIds=patch.wb_warehouse_ids;primaryWarehouseId=patch.wb_warehouse_id;}
      for(const field of ['wb_last_synced_at','wb_last_sync_error']) if(field in patch) stockHealth[field]=patch[field];
      return {};
    }}),delete:()=>({eq:()=>({eq:async()=>{leased=false;return {};}})})}),
    rpc:async(name,args)=>{if(name==='claim_wb_stock_sync'){if(leased)return {data:false};leased=true;return {data:true};}
     if(name==='has_permission')return {data:args.permission_name==='inventory'||mayManageClients};
     return {data:[{barcode:'10',wb_available:desired}]};}};

  const sandbox={exports:{},require:()=>({createClient:()=>dbMock}),Deno:{env:{get:k=>({SUPABASE_URL:'https://invalid.example',SUPABASE_SERVICE_ROLE_KEY:'test-token',WMS_WB_CRON_TOKEN:'cron-test',WMS_WB_TEST_TOKEN:'sandbox-only'})[k]}},Response,Request,URL,crypto,AbortSignal,console:{warn:(_message,event)=>stockWarnings.push(event)},fetch:async(url,opts)=>{
    assert.equal(new URL(url).hostname,'marketplace-api-sandbox.wildberries.ru');
    const warehouse=url.split('/').at(-1); const body=JSON.parse(opts.body);
    if(opts.method==='POST'){
      const callback=afterStockRead;
      afterStockRead=undefined;
      callback?.();
      if(failingReads.has(warehouse)) return Response.json({
        code:'NotFound', detail:'warehouse read failed sandbox-only', requestId:'wb-request-404'
      }, {status:404});
      return Response.json({stocks:body.chrtIds.map(chrtId=>({chrtId,amount:current[warehouse]}))});
    }
    assert.equal(body.stocks[0].chrtId,123);
    if(failingWrites.has(warehouse)) return Response.json({}, {status:503});
    if(holdStockWrite){notifyStockWrite();await holdStockWrite;}
    calls.push([warehouse,body.stocks[0].amount]); current[warehouse]=body.stocks[0].amount;
    return new Response(null,{status:204});
  }};
  vm.runInNewContext(result.outputText,sandbox);
  const invoke=(headers={Authorization:'Bearer test-token'},patch={})=>sandbox.exports.default.fetch(new Request('https://invalid.example',{method:'POST',headers,body:JSON.stringify({clientId:'c',action:'push_stocks',...patch})}));
  current={1:99,2:100};
  assert.equal((await invoke()).status,200);
  assert.deepEqual(calls,[['2',99]]);
  calls=[]; assert.equal((await (await invoke()).json()).sent,0); assert.deepEqual(calls,[]);
  current={1:1,2:2}; desired=3;
  assert.equal((await invoke({'x-wms-cron-token':'cron-test'})).status,200); assert.deepEqual(calls,[['1',3],['2',0]]);
  calls=[]; current={1:3,2:5}; desired=2;
  assert.equal((await invoke()).status,200); assert.deepEqual(calls,[['1',2],['2',0]]);
  assert.equal((await invoke({})).status,401);
  assert.deepEqual((await Promise.all([invoke(),invoke()])).map(r=>r.status).sort(),[200,409]);

  calls=[]; current={1:0,2:3,3:3}; desired=0;
  warehouseIds=['404','1','2','3'];
  failingReads.add('404');
  failingWrites.add('2');
  const partial=await invoke();
  assert.equal(partial.status,502);
  const partialBody=await partial.json();
  assert.match(partialBody.error,/404.*WB 404.*2.*WB 503/);
  assert.match(partialBody.error,/запрос wb-request-404/);
  assert.equal(stockWarnings.length,1);
  assert.equal(stockWarnings[0].warehouseId,'404');
  assert.equal(stockWarnings[0].code,'NotFound');
  assert.equal(stockWarnings[0].detail,'warehouse read failed [скрыто]');
  assert.doesNotMatch(JSON.stringify(stockWarnings),/sandbox-only/);
  assert.deepEqual(calls,[['3',0]]);
  assert.deepEqual(current,{1:0,2:3,3:0});
  const failureMessage=stockHealth.wb_last_sync_error;
  const lastSuccess=stockHealth.wb_last_synced_at;
  assert.match(failureMessage,/WB 404/);
  failingReads.clear();
  failingWrites.clear();
  warehouseIds=['1','2','3'];
  assert.equal((await invoke(undefined,{changedBarcodes:['10']})).status,200);
  assert.deepEqual(current,{1:0,2:0,3:0});
  assert.equal(stockHealth.wb_last_sync_error,failureMessage);
  assert.equal(stockHealth.wb_last_synced_at,lastSuccess);
  assert.equal((await invoke()).status,200);
  assert.equal(stockHealth.wb_last_sync_error,null);
  calls=[]; desired=4;
  assert.equal((await invoke()).status,200);
  assert.deepEqual(calls,[['1',4],['2',4],['3',4]]);
  calls=[]; desired=5; stockAutoSync=false;
  for(const headers of [{Authorization:'Bearer test-token'},{'x-wms-cron-token':'cron-test'},{Authorization:'Bearer staff-test'}]){
    assert.equal((await (await invoke(headers)).json()).skippedReason,'auto_sync_disabled');
  }
  assert.deepEqual(calls,[]);
  const manual={action:'push_stocks_manual'};
  const transfer=enabled=>({action:'set_stock_transfer',enabled});
  assert.equal((await invoke(undefined,manual)).status,403);
  const manager={Authorization:'Bearer staff-test'};
  mayManageClients=false;
  assert.equal((await invoke(manager,manual)).status,403);
  assert.equal((await invoke(manager,transfer(true))).status,403);
  mayManageClients=true;
  assert.equal((await invoke(manager,manual)).status,409);
  assert.deepEqual(calls,[]);
  assert.equal((await invoke(manager,transfer(true))).status,200);
  assert.equal((await invoke(manager,manual)).status,200);
  assert.deepEqual(calls,[['1',5],['2',5],['3',5]]);
  calls=[]; desired=6;
  let resumeStockWrite;
  const credentials=key=>({action:'save_credentials',key});
  const stockWriteStarted=new Promise(resolve=>{notifyStockWrite=resolve;});
  holdStockWrite=new Promise(resolve=>{resumeStockWrite=resolve;});
  const running=invoke(manager,manual);
  await stockWriteStarted;
  assert.equal((await invoke(manager,transfer(false))).status,409);
  assert.equal((await invoke(manager,credentials('test-replacement'))).status,409);
  assert.equal(wbKey,'synthetic');
  assert.equal((await invoke(manager,{action:'save_warehouses',primary:'',ids:[],threshold:3})).status,409);
  assert.equal(stockAutoSync,true);
  resumeStockWrite();
  assert.equal((await running).status,200);
  holdStockWrite=undefined;
  assert.equal((await invoke(manager,transfer(false))).status,200);
  calls=[];
  assert.equal((await invoke(manager,manual)).status,409);
  assert.deepEqual(calls,[]);
  desired=7; stockAutoSync=true;
  afterStockRead=()=>{stockAutoSync=false;};
  assert.equal((await (await invoke()).json()).skippedReason,'auto_sync_disabled');
  assert.deepEqual(calls,[]);
  stockAutoSync=true;
  afterStockRead=()=>{stockAutoSync=false;};
  assert.equal((await invoke(manager,manual)).status,409);
  assert.deepEqual(calls,[]);
  stockAutoSync=true;
  afterStockRead=()=>{warehouseIds=[];primaryWarehouseId=null;};
  assert.equal((await invoke(manager,manual)).status,409);
  assert.deepEqual(calls,[]);
  assert.equal((await invoke(manager,manual)).status,400);
  assert.equal((await invoke(manager,transfer(true))).status,400);
  assert.equal((await invoke(manager,{action:'save_warehouses',primary:'1',ids:['1'],threshold:3})).status,200);
  assert.equal(stockAutoSync,false);
  assert.equal((await invoke(manager,transfer(true))).status,200);
  assert.equal((await invoke(manager,credentials('test-replacement'))).status,200);
  assert.equal(wbKey,'test-replacement');
  assert.equal(stockAutoSync,false);
  assert.equal((await invoke(manager,manual)).status,409);
  assert.equal((await invoke(manager,credentials(''))).status,200);
  assert.equal(wbConnected,false);
  assert.equal((await invoke(manager,credentials('test-reconnect'))).status,200);
  assert.equal(wbConnected,true);
  assert.equal(stockAutoSync,false);
  assert.deepEqual(calls,[]);
  console.log('WB mock: synchronized balances, low-stock cutoff, failed warehouse isolation, retry, durable status and authentication');
}
await db.close();
