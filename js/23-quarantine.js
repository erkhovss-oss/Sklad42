let holdBusy=false, quickHold=false, holdGroups=[],holdGeneration=0;
function physicalQty(i){return Number(i.qty||0)+Number(i.heldQty||0)}
function holdChoice(s){
 const locked=s&&(s.holdModeLocked||s.items.some(i=>i.receivedQty>0));
 const held=s?s.holdForClient:quickHold;
 return `<div style="margin:12px 0;padding:12px;border:1px solid var(--line);border-radius:10px;background:var(--panel);color:var(--ink)">
 <label style="display:block;font-weight:700">После приёмки
 <select class="search" style="width:100%;margin-top:6px" onchange="${s?'setHoldMode(this)':'quickHold=this.value===&quot;hold&quot;'}" ${locked||holdBusy?'disabled':''}>
 <option value="sell" ${held?'':'selected'}>Сразу в продажу</option>
 <option value="hold" ${held?'selected':''}>Карантин · ждать подтверждения клиента</option></select></label>
 <div style="font-size:12px;margin-top:6px">${s?'Режим фиксируется с первой приёмки. ':'Для новых карточек используйте плановую поставку. '}Хранение начисляется и в карантине. Брак учитывается отдельно.</div></div>`;
}
async function setHoldMode(el){
 const s=supplies.find(x=>x.id===activeSupplyId);
 if(!s||holdBusy)return;
 const flag=el.value==='hold';
 holdBusy=true;el.disabled=true;
 try{
  const {data,error}=await sb.from('supplies').update({hold_for_client:flag}).eq('id',s.id).eq('status','planned').eq('hold_mode_locked',false).select('id').single();
  if(error||!data)throw Error('Не удалось изменить режим. Обновите поставку.');
  s.holdForClient=flag;toast(flag?'Годный товар пойдёт в карантин':'Товар сразу поступит в продажу');
 }catch(e){toast(e.message)}
 finally{holdBusy=false;renderSuppliesTableWrap()}
}
async function lockReceiptMode(s){
 if(s.holdModeLocked)return true;
 if(holdBusy){toast('Дождитесь сохранения и повторите скан');return false}
 holdBusy=true;
 try{
  const {data,error}=await sb.from('supplies').update({hold_mode_locked:true}).eq('id',s.id).eq('status','planned').eq('hold_for_client',!!s.holdForClient).select('id').single();
  if(error||!data)throw Error('Проверьте режим приёмки. Обновите поставку и повторите.');
  s.holdModeLocked=true;return true;
 }catch(e){toast(e.message);playBeep('error');return false}
 finally{holdBusy=false}
}
async function receiveHeld(s,item,delta,kiz=null,scan=false,undo=false){
 if(holdBusy){playBeep('error');toast('Идёт запись. Повторите после сигнала.');return false}
 if(!item||(!s&&!item.client)){toast('Для карантина нужна карточка с клиентом. Оформите поставку.');return false}
 holdBusy=true;
 const client=s?s.clientName:item.client;
 try{
  const {data:r,error}=await sb.rpc('tp_receive_hold',{p_request:crypto.randomUUID(),p_delta:delta,p_supply:s?.id||null,p_sku:item.sku,p_size:item.size||'',p_kiz:kiz||null,p_client:client,p_wh:item.warehouseId||'MAIN'});
  if(error||!r)throw Error(error?.message||'Проверьте приёмку перед повтором');
  let i=findInventoryItem(r.sku,client,r.size,r.wh);
  if(!i){i={sku:r.sku,name:r.name,client,size:r.size,warehouseId:r.wh,barcode:r.barcode||''};inventory.push(i)}
  Object.assign(i,{heldQty:r.held,qty:r.qty,cell:r.cell});
  if(s){
   item.receivedQty=r.received;
   const size=item.size||'';
   if(kiz&&delta>0)kizScans.push({kizCode:kiz,supplyId:s.id,sku:item.sku,name:item.name,size,clientName:client,time:new Date().toISOString(),isDefect:false});
   if(kiz&&delta<0){const ix=kizScans.findIndex(k=>k.supplyId===s.id&&k.kizCode===kiz);if(ix>=0)kizScans.splice(ix,1)}
   if(scan&&delta>0){
    lastScanInfo={supplyId:s.id,sku:item.sku,size,name:item.name,barcode:item.barcode||'',cell:r.cell,delta:1,canUndo:true,status:'ok',message:`Карантин · принято ${r.received} из ${item.qty}`};
    scanHistory.push({...lastScanInfo,held:true,kiz,warehouseId:r.wh});
   }
   if(delta<0){
    if(undo)scanHistory.pop();
    else scanHistory=scanHistory.filter(a=>!(a.held&&a.supplyId===s.id&&a.sku===item.sku&&a.size===size));
    lastScanInfo=null;
   }
  }
  receivingLog.push({sku:r.sku,name:r.name,qty:delta,time:new Date().toLocaleTimeString('ru-RU')});
  pushRecentAction({name:r.name,sku:r.sku,qty:delta,cell:r.cell,note:'карантин'});
  playBeep('ok');if(scan&&r.cell)announceCell(r.cell);
  toast(`Карантин · ${r.name} · ${delta>0?'+':''}${delta} шт${r.cell?' · ячейка '+r.cell:''}`);
  return true;
 }catch(e){playBeep('error');toast('Карантин · '+e.message);return false}
 finally{holdBusy=false;if(s)renderSuppliesTableWrap();else renderReceiving(currentReceivingMode)}
}
async function loadHoldPanel(){
 const box=document.getElementById('holdDetails');
 if(!box||!box.open)return;
 const el=document.getElementById('holdBody'),gen=++holdGeneration;
 el.textContent='Загружаем партии…';
 const {data,error}=await sb.rpc('tp_hold_list',{p_token:clientViewMode?portalToken:null});
 if(gen!==holdGeneration||!box.open)return;
 if(error||!data){el.textContent='Не удалось загрузить партии. Закройте и откройте список снова.';return}
 const filter=clientViewMode?'':document.getElementById('invClientFilter').value;
 const wh=document.getElementById('invWarehouseFilter')?.value;
 const visible=x=>(!filter||filter===x.client)&&(!wh||x.wh===wh);
 const groups=new Map();
 for(const x of data.lots.filter(visible)){
  const key=JSON.stringify([x.client,x.supply||x.id,x.wh]);
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(x);
 }
 holdGroups=[...groups.values()];
 const can=!!clientViewMode||['ROLE-DIRECTOR','ROLE-ADMIN'].includes(currentUser?.roleId);
 const esc=escapeHtml;
 const name=x=>esc([x.title,x.sku,x.sz].filter(Boolean).join(' · '));
 const date=t=>new Date(t).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'});
 const history=data.history.filter(visible);
 el.innerHTML=`<div style="margin:10px 0;display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button class="btn btn-ghost" onclick="loadHoldPanel()">Обновить</button><span>В карантине ${data.lots.filter(visible).reduce((a,b)=>a+b.qty,0)} шт</span></div>
 ${holdGroups.map((rows,g)=>{
  const x=rows[0],ready=x.ready&&can;
  return `<div style="border-top:1px solid var(--line);padding:14px 0"><strong>${esc(x.client)} · ${esc(x.supply||'Без поставки')} · ${esc(x.wh)}</strong>
   <div style="margin:5px 0;color:var(--ink-soft)">${date(x.created_at)} · ${x.ready?'Ожидает подтверждения':'Приёмка не завершена'}</div>
   ${rows.map((r,j)=>`<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 0"><span style="flex:1;min-width:160px">${name(r)} · <b>${r.qty} шт</b></span>
   ${ready?`<input type="number" aria-label="Разрешить единиц" class="search" style="width:88px" id="hold-${g}-${j}" value="${r.qty}" min="1" max="${r.qty}" step="1"><button class="btn btn-ghost" onclick="releaseHeld(${g},${j})">Разрешить продажу</button>`:''}</div>`).join('')}
   ${ready&&x.supply?`<button class="btn btn-accent" onclick="releaseHeld(${g})">Разрешить всю поставку · ${rows.reduce((a,b)=>a+b.qty,0)} шт</button>`:''}</div>`;
 }).join('')||'<p>Нет партий в карантине</p>'}
 <details><summary style="cursor:pointer">История разрешений · последние ${history.length}</summary>${history.map(x=>`<div style="padding:10px 0;border-top:1px solid var(--line)">${date(x.at_time)} МСК · ${esc(x.actor)} · ${esc(x.client)} · ${esc(x.supply||'Без поставки')}<br>${name(x)} · <b>${x.units} шт</b></div>`).join('')}</details>`;
}
async function releaseHeld(g,j){
 if(holdBusy)return;
 const rows=holdGroups[g],one=j!==undefined,first=one?rows[j]:rows[0];
 const req=(one?[first]:rows).map(x=>({id:x.id,expected:x.qty,qty:one?Number(document.getElementById(`hold-${g}-${j}`).value):x.qty}));
 if(req.some(x=>!Number.isInteger(x.qty)||x.qty<1||x.qty>x.expected)){toast('Проверьте количество');return}
 const n=req.reduce((a,b)=>a+b.qty,0);
 if(!confirm(`${first.client} · ${first.supply||'Без поставки'}\n${one?[first.title,first.sku,first.sz].filter(Boolean).join(' · '):'Все позиции в карантине'}\nРазрешить продажу ${n} шт? Подтвердите, что клиент дал согласие и обязательные КИЗ введены в оборот.`))return;
 holdBusy=true;
 try{
  const {data,error}=await sb.rpc('tp_release_hold',{p_rows:req,p_token:clientViewMode?portalToken:null});
  if(error)throw error;
  toast(`Продажа разрешена · ${data} шт`);
  if(clientViewMode){
   const res=await sb.rpc('client_portal_snapshot',{p_token:portalToken});
   if(!res.data)throw Error('Обновите страницу для сверки остатков');
   inventory=res.data.inventory.map(x=>({...x,client:clientViewMode.name}));renderPortalStorageStats();
  }else await loadInventory();
  renderInventory();
 }catch(e){toast(e.message||'Обновите список перед повтором')}
 finally{holdBusy=false;await loadHoldPanel()}
}
async function finishHeld(id){
 holdBusy=true;
 try{
  const {error}=await sb.from('supplies').update({status:'received'}).eq('id',id).eq('status','planned').eq('hold_for_client',true).select('id').single();
  if(error)throw error;
  const s=supplies.find(x=>x.id===id);s.status='received';
  activeSupplyId=null;scanHistory=[];lastScanInfo=null;
  toast('Поставка принята. Разрешение продажи — в Остатках → Карантин');
 }catch(e){toast('Проверьте статус поставки перед повтором')}
 finally{holdBusy=false;renderSuppliesTableWrap()}
}