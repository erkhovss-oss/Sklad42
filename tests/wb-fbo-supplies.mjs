import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../supabase/functions/wb-fbo-supplies-ts/index.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
  reportDiagnostics:true
});
assert.equal(compiled.diagnostics.length,0);

const requests = [];
let upstreamBody = [];
let upstreamStatus = 200;
let project = 'https://mixsvqjlrifkcoeuuydc.supabase.co';
let sellerReads = 0;
let handler;
const keys = {
  SUPABASE_ANON_KEY:'mock-anon',
  SUPABASE_SERVICE_ROLE_KEY:'mock-service'
};
const seller = {
  from(table){
    assert.equal(table,'clients');
    return {select(columns){
      assert.equal(columns,'wb_key,wb_connected');
      return {eq(column,id){
        assert.equal(column,'id');
        return {maybeSingle:async()=>{
          sellerReads++;
          return {data:id==='client-1'?{wb_connected:true,wb_key:'mock-wb-key'}:null};
        }};
      }};
    }};
  }
};
const createClient = (_url,key,config)=>{
  if(key===keys.SUPABASE_SERVICE_ROLE_KEY) return seller;
  const auth = config.global.headers.Authorization;
  return {
    auth:{getUser:async()=>({data:{user:auth==='Bearer invalid'?null:{id:'staff'}}})},
    rpc:async(name,args)=>{
      assert.equal(name,'has_permission');
      assert.equal(args.permission_name,'fbo');
      return {data:auth==='Bearer fbo-reader'};
    }
  };
};
vm.runInNewContext(compiled.outputText,{
  exports:{},
  require:()=>({createClient}),
  Request, Response, URL, AbortSignal,
  Deno:{env:{get:key=>key==='SUPABASE_URL'?project:keys[key]},serve:callback=>{handler=callback;}},
  fetch:async(target,options)=>{
    assert.equal(options.headers.Authorization,'mock-wb-key');
    assert.equal(options.redirect,'error');
    assert.equal(target.hostname,'supplies-api.wildberries.ru');
    requests.push([target.pathname,target.search,options.method,options.body]);
    if(upstreamStatus===204) return new Response(null,{status:204});
    return Response.json(upstreamBody,{status:upstreamStatus,headers:{'X-Ratelimit-Retry':'17'}});
  }
});

function invoke(body, authorization = 'Bearer fbo-reader'){
  const headers = authorization ? {Authorization:authorization} : {};
  return handler(new Request('https://test.invalid',{method:'POST',headers,body:JSON.stringify({clientId:'client-1',...body})}));
}

assert.equal((await invoke({action:'list'},'')).status,401);
assert.equal((await invoke({action:'list'},'Bearer invalid')).status,401);
assert.equal((await invoke({action:'list'},'Bearer other-staff')).status,403);
assert.equal((await invoke({action:'delete',id:1})).status,400);
assert.equal((await invoke({action:'package',id:1,isPreorderID:true})).status,400);
assert.equal((await invoke({action:'details',id:'123/../../other'})).status,400);
assert.equal((await invoke({action:'goods',id:1,offset:-1})).status,400);
project = 'https://test.invalid';
assert.equal((await invoke({action:'list'})).status,503);
project = 'https://mixsvqjlrifkcoeuuydc.supabase.co';
assert.equal(sellerReads,0);
assert.equal((await invoke({action:'list',clientId:'unknown'})).status,404);
assert.equal(requests.length,0);

upstreamBody = [{supplyID:null,preorderID:21,statusID:1,phone:'private'}, {supplyID:22,preorderID:23,statusID:4}];
const list = await (await invoke({action:'list',offset:1000})).json();
assert.deepEqual(list,{rows:[{supplyID:null,preorderID:21,statusID:1},{supplyID:22,preorderID:23,statusID:4}],nextOffset:null});
assert.deepEqual(requests.at(-1),['/api/v1/supplies','?limit=1000&offset=1000','POST','{}']);

upstreamBody = {warehouseName:'Коледино',quantity:12,acceptedQuantity:11,storageCoef:'170',deliveryCoef:'175',phone:'private'};
assert.deepEqual(await (await invoke({action:'details',id:21,isPreorderID:true})).json(),{
  detail:{warehouseName:'Коледино',quantity:12,acceptedQuantity:11,storageCoef:'170',deliveryCoef:'175'}
});
assert.deepEqual(requests.at(-1),['/api/v1/supplies/21','?isPreorderID=true','GET',undefined]);

upstreamBody = Array.from({length:100},(_,i)=>({barcode:String(i),quantity:1,needKiz:true,tnved:'6204430000'}));
const goods = await (await invoke({action:'goods',id:22,offset:100})).json();
assert.equal(goods.nextOffset,200);
assert.equal(goods.rows.length,100);
assert.deepEqual(goods.rows[0],{barcode:'0',needKiz:true,tnved:'6204430000',quantity:1});
assert.deepEqual(requests.at(-1),['/api/v1/supplies/22/goods','?limit=100&offset=100&isPreorderID=false','GET',undefined]);

upstreamBody = [{packageId:'123',packageCode:'box-1',quantity:2,barcodes:[{barcode:'0012',quantity:2}]}];
assert.deepEqual(await (await invoke({action:'package',id:22})).json(),{rows:upstreamBody});
assert.deepEqual(requests.at(-1),['/api/v1/supplies/22/package','','GET',undefined]);
upstreamStatus = 204;
assert.deepEqual(await (await invoke({action:'package',id:22})).json(),{rows:[]});

upstreamStatus = 429;
const limited = await invoke({action:'list'});
assert.equal(limited.status,429);
assert.match((await limited.json()).error,/17 сек/);
upstreamStatus = 403;
const badKey = await invoke({action:'list'});
assert.equal(badKey.status,422);
assert.match((await badKey.json()).error,/«Поставки»/);
console.log('WB FBO mock: authorization, request validation, list, preorder details, goods pagination, packaging, token and rate-limit errors');
