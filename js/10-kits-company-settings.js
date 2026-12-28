// ---------- KITS (наборы/комплекты) ----------
async function loadKitComponents(){
  const { data, error } = await sb.from('kit_components').select('*').limit(20000);
  if(error){ console.error(error); return; }
  kitComponents = data.map(k=>({id:k.id, kitSku:k.kit_sku, kitClient:k.kit_client_name||'', kitSize:k.kit_size||'', kitWarehouseId:k.kit_warehouse_id||'MAIN', componentSku:k.component_sku, componentSize:k.component_size||'', qtyNeeded:Number(k.qty_needed)}));
}
function getKitComponents(item){
  return kitComponents.filter(k=>k.kitSku===item.sku && k.kitClient===(item.client||'') && k.kitSize===(item.size||'') && k.kitWarehouseId===(item.warehouseId||'MAIN'));
}
function computeKitAvailability(item){
  const comps = getKitComponents(item);
  if(!comps.length) return {available:0, bottleneck:null};
  let minAvail = Infinity, bottleneck = null;
  comps.forEach(c=>{
    const compItem = findInventoryItem(c.componentSku, item.client, c.componentSize, item.warehouseId);
    const compQty = compItem ? compItem.qty : 0;
    const possible = c.qtyNeeded>0 ? Math.floor(compQty / c.qtyNeeded) : 0;
    if(possible < minAvail){ minAvail = possible; bottleneck = {sku:c.componentSku, size:c.componentSize, name:compItem?compItem.name:c.componentSku, have:compQty, needPerKit:c.qtyNeeded}; }
  });
  return {available: minAvail===Infinity?0:minAvail, bottleneck};
}
async function saveKitComponents(item, rows){
  await sb.from('kit_components').delete()
    .eq('kit_sku', item.sku).eq('kit_client_name', item.client||'').eq('kit_size', item.size||'').eq('kit_warehouse_id', item.warehouseId||'MAIN');
  kitComponents = kitComponents.filter(k=>!(k.kitSku===item.sku && k.kitClient===(item.client||'') && k.kitSize===(item.size||'') && k.kitWarehouseId===(item.warehouseId||'MAIN')));
  if(!rows.length) return;
  const insertRows = rows.map(r=>({kit_sku:item.sku, kit_client_name:item.client||'', kit_size:item.size||'', kit_warehouse_id:item.warehouseId||'MAIN', component_sku:r.componentSku, component_size:r.componentSize||'', qty_needed:r.qtyNeeded}));
  const { error } = await sb.from('kit_components').insert(insertRows);
  if(error){ console.error(error); toast('Не удалось сохранить состав набора в базе'); return; }
  kitComponents.push(...rows.map(r=>({kitSku:item.sku, kitClient:item.client||'', kitSize:item.size||'', kitWarehouseId:item.warehouseId||'MAIN', componentSku:r.componentSku, componentSize:r.componentSize||'', qtyNeeded:r.qtyNeeded})));
}
// Списывает qty единиц товара при отгрузке — если это виртуальный набор, списывает составляющие вместо самого набора
function deductStockForShipment(item, qty, reasonText){
  if(item.isKit && item.kitMode==='virtual'){
    const comps = getKitComponents(item);
    comps.forEach(c=>{
      const compItem = findInventoryItem(c.componentSku, item.client, c.componentSize, item.warehouseId);
      if(!compItem) return;
      const deduct = c.qtyNeeded * qty;
      compItem.qty = Math.max(0, compItem.qty - deduct);
      logMovement(compItem.sku, compItem.name, -deduct, `${reasonText} (составляющая набора «${item.name}»)`, compItem.client, compItem.size, compItem.warehouseId||'MAIN');
    });
  } else {
    item.qty = Math.max(0, item.qty - qty);
    logMovement(item.sku, item.name, -qty, reasonText, item.client, item.size, item.warehouseId||'MAIN');
  }
}
function draftKitComponentRows(){
  return Array.from(document.querySelectorAll('.kit-component-row')).map(row=>({
    componentSku: row.dataset.sku,
    componentSize: row.dataset.size || '',
    qtyNeeded: Math.max(0.01, parseFloat(row.querySelector('.kit-comp-qty').value) || 1)
  }));
}
function kitComponentLabel(sku, name, size){
  const product = name && name!==sku ? `${sku} — ${name}` : sku;
  return size ? `${product} (${size})` : product;
}
const kitComponentOptions = new WeakMap();
function filterKitComponentOptions(key, value){
  const select = document.getElementById('kitAddComponentSelect-'+key);
  if(!select) return;
  if(!kitComponentOptions.has(select)) kitComponentOptions.set(select, Array.from(select.options).slice(1));
  const query = value.trim().toLowerCase();
  const words = query ? query.split(/\s+/) : [];
  const matches = kitComponentOptions.get(select).filter(option=>{
    const label = option.textContent.toLowerCase();
    return words.every(word=>label.includes(word));
  });
  const placeholder = select.options[0];
  placeholder.textContent = matches.length ? '— добавить составляющую —' : 'Ничего не найдено';
  select.replaceChildren(placeholder, ...matches);
  select.disabled = matches.length===0;
  select.value = query && matches.length===1 ? matches[0].value : '';
}
function addKitComponentRow(key, sku, size, name){
  const list = document.getElementById('kitComponentsList-'+key);
  if(!list) return;
  if(list.querySelector(`[data-sku="${CSS.escape(sku)}"][data-size="${CSS.escape(size||'')}"]`)){ toast('Эта позиция уже добавлена в состав'); return; }
  const row = document.createElement('div');
  row.className = 'kit-component-row';
  row.dataset.sku = sku;
  row.dataset.size = size || '';
  row.style.cssText = 'display:flex;gap:8px;align-items:center;margin-bottom:4px';
  row.innerHTML = `
    <span style="flex:1;font-size:12px">${escapeHtml(kitComponentLabel(sku, name, size))}</span>
    <input class="search mono kit-comp-qty" type="number" min="0.01" step="0.01" value="1" style="width:70px">
    <span style="font-size:11px;color:var(--ink-faint)">шт/набор</span>
    <button class="btn btn-ghost" style="padding:2px 8px" onclick="this.parentElement.remove()">✕</button>
  `;
  list.appendChild(row);
}
function addKitComponentFromSelect(key, clientName, warehouseId){
  const sel = document.getElementById('kitAddComponentSelect-'+key);
  const v = sel.value;
  if(!v) return;
  const [sku, size] = v.split('~~');
  const item = inventory.find(x=>x.sku===sku && (x.size||'')===size && x.client===clientName && (x.warehouseId||'MAIN')===warehouseId);
  addKitComponentRow(key, sku, size, item?item.name:sku);
  sel.value='';
}
function toggleKitEditor(key){
  const el = document.getElementById('kitEditor-'+key);
  if(el) el.style.display = el.style.display==='none' ? 'block' : 'none';
}

// ---------- COMPANY SETTINGS (реквизиты исполнителя) ----------
async function loadCompanySettings(){
  const { data, error } = await sb.from('company_settings').select('*').eq('id','main').maybeSingle();
  if(error){ console.error(error); return; }
  if(data) companySettings = {
    name:data.name||'', inn:data.inn||'', kpp:data.kpp||'', legalAddress:data.legal_address||'',
    bankDetails:data.bank_details||'', directorName:data.director_name||''
  };
}
function getWarehouseInfo(){ return { name: companySettings.name || 'ТелеПак', inn: companySettings.inn || '' }; }
function editWarehouseInfo(){
  const win = window.open('', '_blank', 'width=480,height=560');
  if(!win){ toast('Браузер заблокировал открытие окна'); return; }
  win.document.write(`
    <!DOCTYPE html><html><head><meta charset="utf-8"><title>Реквизиты организации</title>
    <style>
      body{font-family:Arial,sans-serif;padding:20px;color:#111}
      label{display:block;font-size:12px;color:#666;margin:12px 0 4px 0}
      input,textarea{width:100%;padding:8px;font-size:14px;border:1px solid #ccc;border-radius:6px;box-sizing:border-box;font-family:inherit}
      button{margin-top:18px;padding:10px 18px;background:#FF5B1F;color:#fff;border:none;border-radius:8px;font-size:14px;cursor:pointer}
    </style></head><body>
      <h2>Реквизиты организации-исполнителя</h2>
      <p style="font-size:12px;color:#888">Используются в актах приёмки и УПД. Общие для всех сотрудников.</p>
      <label>Название организации</label><input id="fName" value="${escapeHtml(companySettings.name||'ТелеПак')}">
      <label>ИНН</label><input id="fInn" value="${escapeHtml(companySettings.inn||'')}">
      <label>КПП</label><input id="fKpp" value="${escapeHtml(companySettings.kpp||'')}">
      <label>Юридический адрес</label><input id="fAddr" value="${escapeHtml(companySettings.legalAddress||'')}">
      <label>Банковские реквизиты (р/с, банк, БИК, к/с)</label><textarea id="fBank" rows="3">${escapeHtml(companySettings.bankDetails||'')}</textarea>
      <label>ФИО руководителя</label><input id="fDir" value="${escapeHtml(companySettings.directorName||'')}">
      <button onclick="window.opener.saveCompanySettingsFromPopup(
        document.getElementById('fName').value,
        document.getElementById('fInn').value,
        document.getElementById('fKpp').value,
        document.getElementById('fAddr').value,
        document.getElementById('fBank').value,
        document.getElementById('fDir').value
      ); window.close();">Сохранить</button>
    </body></html>
  `);
  win.document.close();
}
function saveCompanySettingsFromPopup(name, inn, kpp, legalAddress, bankDetails, directorName){
  companySettings = { name, inn, kpp, legalAddress, bankDetails, directorName };
  toast('Реквизиты организации сохранены');
  sb.from('company_settings').upsert({id:'main', name, inn, kpp, legal_address:legalAddress, bank_details:bankDetails, director_name:directorName}).then(({error})=>{
    if(error){ console.error(error); toast('Не удалось сохранить реквизиты в базе'); }
  });
}


// ---------- ЗАДАНИЯ НА УПАКОВКУ ----------
// Клиент заполняет ТЗ в кабинете → у нас появляется задание → печать упаковщику → упаковщик вводит факт → сумма по тарифу клиента.
let packServices = [];
let packPrices = [];      // {client_id, service_id, price}
let packTasks = [];
let packView = 'tasks';   // tasks | tariffs
let packStatusFilter = 'active';
let packClientFilter = '';
let packTariffClient = '';
let packExpanded = new Set();
let packCatalog = [];     // каталог в кабинете клиента (без цен)
let packPortalTasks = [];
let packDraft = [];
const PACK_STATUS = {new:['Новое','planned'], in_progress:['В работе','overdue'], done:['Выполнено','assembled'], cancelled:['Отменено','shipped']};

function packInjectDom(){
  if(document.getElementById('tab-packing')) return;
  const nav = document.querySelector('.nav-item[data-tab="ozon"]');
  if(nav){
    const el = document.createElement('a');
    el.className = 'nav-item'; el.dataset.tab = 'packing'; el.href = '#view=packing';
    el.innerHTML = '<svg class="nav-icon" aria-hidden="true" focusable="false"><use href="#nav-icon-box"></use></svg><span class="nav-label">Задания на упаковку</span>';
    nav.after(el);
  }
  const navK = document.querySelector('.nav-item[data-tab="portal-kiz"]');
  if(navK){
    const el = document.createElement('a');
    el.className = 'nav-item'; el.dataset.tab = 'portal-pack'; el.href = '#view=portal-pack'; el.style.display = 'none';
    el.innerHTML = '<svg class="nav-icon" aria-hidden="true" focusable="false"><use href="#nav-icon-box"></use></svg><span class="nav-label">Задания на упаковку</span>';
    navK.after(el);
  }
  const host = document.getElementById('tab-portal-kiz');
  if(host){
    const s1 = document.createElement('section');
    s1.className = 'section'; s1.id = 'tab-packing';
    s1.innerHTML = `<div class="page-head"><div><h1>Задания на упаковку</h1><p>ТЗ от клиентов: что сделать с товаром. Печать для упаковщиков, учёт факта и стоимости.</p></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-accent" id="packViewTasksBtn" onclick="packSetView('tasks')">Задания</button><button class="btn btn-ghost" id="packViewTariffsBtn" onclick="packSetView('tariffs')">Услуги и тарифы</button><button class="btn btn-ghost" onclick="packLoadStaff(true)">🔄 Обновить</button></div></div>
      <div id="packBody"></div>`;
    host.after(s1);
    const s2 = document.createElement('section');
    s2.className = 'section'; s2.id = 'tab-portal-pack';
    s2.innerHTML = `<div class="page-head"><div><h1>Задания на упаковку</h1><p>Опишите, что нужно сделать с товаром: выберите товар, количество и услуги. Стоимость будет указана после выполнения.</p></div></div>
      <div class="panel" style="padding:20px;margin-bottom:18px"><div class="eyebrow" style="margin-bottom:12px">Новое задание</div>
      <div id="packDraftWrap"></div>
      <div style="display:flex;gap:10px;margin-top:10px;flex-wrap:wrap"><button class="btn btn-ghost" onclick="packAddDraftItem()">+ Добавить товар</button></div>
      <div style="margin-top:14px"><div class="eyebrow" style="margin-bottom:6px;color:var(--ink-soft)">Общий комментарий к заданию</div>
      <textarea class="search" id="packDraftComment" rows="2" style="width:100%" placeholder="Например: образцы приложены, срок до пятницы"></textarea></div>
      <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line)"><button class="btn btn-accent" onclick="packSubmitPortal()">Отправить задание</button></div></div>
      <div class="eyebrow" style="margin-bottom:10px">Мои задания</div><div id="packPortalList"></div>`;
    s1.after(s2);
  }
}
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', packInjectDom); else packInjectDom();

// ===== сторона сотрудников =====
async function packLoadStaff(force){
  const [s,p,t] = await Promise.all([
    sb.from('pack_services').select('*').order('sort'),
    sb.from('pack_client_prices').select('*'),
    sb.from('pack_tasks').select('*').order('created_at',{ascending:false}).limit(500)
  ]);
  if(s.error||p.error||t.error){ console.error(s.error||p.error||t.error); toast('Не удалось загрузить задания на упаковку'); return; }
  packServices = s.data||[]; packPrices = p.data||[]; packTasks = t.data||[];
  renderPacking();
}
function packSetView(v){ packView = v; renderPacking(); }
function renderPacking(){
  const b1 = document.getElementById('packViewTasksBtn'), b2 = document.getElementById('packViewTariffsBtn');
  if(b1) b1.className = 'btn ' + (packView==='tasks'?'btn-accent':'btn-ghost');
  if(b2) b2.className = 'btn ' + (packView==='tariffs'?'btn-accent':'btn-ghost');
  if(packView==='tasks') renderPackTasks(); else renderPackTariffs();
}
function packTaskTotal(t){
  let planned = 0, fact = 0;
  (t.items||[]).forEach(i=>(i.services||[]).forEach(s=>{ planned += (s.qty||0)*(s.price||0); fact += (s.doneQty||0)*(s.price||0); }));
  return {planned, fact};
}
const packMoney = n => (Math.round((n||0)*100)/100).toLocaleString('ru-RU') + ' ₽';
function renderPackTasks(){
  const wrap = document.getElementById('packBody'); if(!wrap) return;
  const counts = {active:0,new:0,in_progress:0,done:0,all:packTasks.length};
  packTasks.forEach(t=>{ if(counts[t.status]!==undefined) counts[t.status]++; if(t.status==='new'||t.status==='in_progress') counts.active++; });
  const chips = [['active','Активные'],['new','Новые'],['in_progress','В работе'],['done','Выполненные'],['all','Все']]
    .map(([k,l])=>`<button class="btn ${packStatusFilter===k?'btn-accent':'btn-ghost'}" style="padding:6px 12px" onclick="packStatusFilter='${k}';renderPackTasks()">${l} · ${counts[k]}</button>`).join('');
  const names = [...new Set(packTasks.map(t=>t.client_name))].sort();
  const clientSel = `<select class="search" onchange="packClientFilter=this.value;renderPackTasks()"><option value="">Все клиенты</option>${names.map(n=>`<option value="${escapeHtml(n)}" ${n===packClientFilter?'selected':''}>${escapeHtml(n)}</option>`).join('')}</select>`;
  let list = packTasks.filter(t=>{
    if(packClientFilter && t.client_name!==packClientFilter) return false;
    if(packStatusFilter==='active') return t.status==='new'||t.status==='in_progress';
    if(packStatusFilter==='all') return true;
    return t.status===packStatusFilter;
  });
  wrap.innerHTML = `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;align-items:center">${chips}${clientSel}</div>` +
    (list.length ? list.map(packTaskCard).join('') : '<div class="panel empty">Заданий нет</div>');
}
function packTaskCard(t){
  const st = PACK_STATUS[t.status]||[t.status,'shipped'];
  const open = packExpanded.has(t.id);
  const tot = packTaskTotal(t);
  const pieces = (t.items||[]).reduce((a,i)=>a+(i.qty||0),0);
  const sum = t.status==='done' ? packMoney(tot.fact) : (t.status==='cancelled' ? '' : 'план ' + packMoney(tot.planned));
  let body = '';
  if(open){
    const editable = t.status==='in_progress';
    body = `<div style="padding:0 20px 16px;border-top:1px solid var(--line)">
      ${t.comment?`<div style="margin:12px 0;padding:10px 12px;background:var(--warn-bg);border-radius:8px;font-size:13px">💬 ${escapeHtml(t.comment)}</div>`:''}
      ${(t.items||[]).map((it,ii)=>`<div style="margin-top:14px">
        <div style="font-weight:600;font-size:14px">${escapeHtml(it.name||it.sku)} <span class="mono" style="font-weight:400;color:var(--ink-faint)">${escapeHtml(it.sku||'')}${it.size?' · '+escapeHtml(it.size):''}</span> — ${it.qty} шт</div>
        ${it.comment?`<div style="font-size:12px;color:var(--ink-soft);margin:3px 0">${escapeHtml(it.comment)}</div>`:''}
        ${(it.services||[]).map((s,si)=>`<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:5px 0;font-size:13px;border-bottom:1px dashed var(--line)">
          ${editable?`<input type="checkbox" ${s.done?'checked':''} onchange="packSetDone('${t.id}',${ii},${si},this.checked)">`:`<span>${s.done?'✅':'▫️'}</span>`}
          <span style="flex:1;min-width:180px">${escapeHtml(s.name)}${s.isPackage?' <b>(под ключ)</b>':''}${s.description?`<span style="color:var(--ink-faint);font-size:12px"> — ${escapeHtml(s.description)}</span>`:''}</span>
          <span class="mono">план ${s.qty} ${escapeHtml(s.unit||'шт')}</span>
          ${editable?`факт <input class="search" type="number" min="0" style="width:80px;padding:4px 8px" value="${s.doneQty||0}" onchange="packSetFact('${t.id}',${ii},${si},this.value)">`:(t.status==='done'?`<span class="mono">факт ${s.doneQty||0}</span>`:'')}
          <span class="mono" style="color:var(--ink-faint)">${packMoney(s.price)} / ${escapeHtml(s.unit||'шт')}</span>
        </div>`).join('') || '<div style="font-size:12px;color:var(--ink-faint)">Услуги не выбраны</div>'}
      </div>`).join('')}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:16px">
        <button class="btn btn-ghost" onclick="packPrint('${t.id}')">🖨 Печать для упаковщика</button>
        ${t.status==='new'?`<button class="btn btn-accent" onclick="packSetStatus('${t.id}','in_progress')">▶ Взять в работу</button>`:''}
        ${t.status==='in_progress'?`<button class="btn btn-accent" onclick="packFinish('${t.id}')">✔ Завершить</button>`:''}
        ${(t.status==='new'||t.status==='in_progress')?`<button class="btn btn-ghost" style="color:var(--warn)" onclick="packCancel('${t.id}')">Отменить</button>`:''}
      </div></div>`;
  }
  return `<div class="panel" style="padding:0;margin-bottom:10px;overflow:hidden">
    <div style="padding:14px 20px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;cursor:pointer" onclick="packToggle('${t.id}')">
      <div><div style="font-weight:600;font-size:14px">${open?'▼':'▶'} ${escapeHtml(t.id)} · ${escapeHtml(t.client_name)}</div>
      <div style="font-size:12px;color:var(--ink-faint)">${new Date(t.created_at).toLocaleString('ru-RU')} · ${(t.items||[]).length} поз. · ${pieces} шт</div></div>
      <div style="display:flex;align-items:center;gap:12px"><span class="mono" style="font-weight:600">${sum}</span><span class="status ${st[1]}">${st[0]}</span></div>
    </div>${body}</div>`;
}
function packToggle(id){ if(packExpanded.has(id)) packExpanded.delete(id); else packExpanded.add(id); renderPackTasks(); }
async function packSaveTask(t, fields){
  const { error } = await sb.from('pack_tasks').update({...fields, updated_at:new Date().toISOString()}).eq('id', t.id);
  if(error){ console.error(error); toast('Не удалось сохранить'); return false; }
  return true;
}
async function packSetStatus(id, status){
  const t = packTasks.find(x=>x.id===id); if(!t) return;
  const f = {status}; if(status==='in_progress') f.started_at = new Date().toISOString();
  if(await packSaveTask(t, f)){ Object.assign(t, f); renderPackTasks(); }
}
function packSetDone(id, ii, si, v){
  const t = packTasks.find(x=>x.id===id); const s = t.items[ii].services[si];
  s.done = !!v; if(v && !s.doneQty) s.doneQty = s.qty;
  packSaveTask(t,{items:t.items}).then(()=>renderPackTasks());
}
function packSetFact(id, ii, si, v){
  const t = packTasks.find(x=>x.id===id); const s = t.items[ii].services[si];
  s.doneQty = Math.max(0, parseFloat(v)||0); s.done = s.doneQty>0;
  packSaveTask(t,{items:t.items}).then(()=>renderPackTasks());
}
async function packFinish(id){
  const t = packTasks.find(x=>x.id===id);
  const open = (t.items||[]).flatMap(i=>i.services||[]).filter(s=>!(s.doneQty>0)).length;
  if(!await customConfirm(open ? `По ${open} услугам факт не указан (будет 0 ₽). Завершить задание?` : 'Завершить задание? Стоимость будет посчитана по факту.', {danger:false, okText:'Завершить'})) return;
  const f = {status:'done', done_at:new Date().toISOString()};
  if(await packSaveTask(t,f)){ Object.assign(t,f); toast('Задание выполнено — сумма ' + packMoney(packTaskTotal(t).fact)); renderPackTasks(); }
}
async function packCancel(id){
  const t = packTasks.find(x=>x.id===id);
  if(!await customConfirm('Отменить задание ' + id + '?')) return;
  if(await packSaveTask(t,{status:'cancelled'})){ t.status='cancelled'; renderPackTasks(); }
}
function packPrint(id){
  const t = packTasks.find(x=>x.id===id); if(!t) return;
  const w = window.open('', '_blank'); if(!w){ toast('Разрешите всплывающие окна для печати'); return; }
  const items = (t.items||[]).map((it,n)=>`<div class="item"><div class="h"><b>${n+1}. ${escapeHtml(it.name||it.sku)}</b> &nbsp; арт. ${escapeHtml(it.sku||'—')}${it.size?' · размер '+escapeHtml(it.size):''} &nbsp; <b>${it.qty} шт</b></div>
    ${it.comment?`<div class="c">Комментарий: ${escapeHtml(it.comment)}</div>`:''}
    <table><tr><th style="width:26px">✔</th><th>Услуга</th><th style="width:90px">План</th><th style="width:90px">Факт</th></tr>
    ${(it.services||[]).map(s=>`<tr><td class="bx">☐</td><td>${escapeHtml(s.name)}${s.isPackage?' <b>(ПОД КЛЮЧ)</b>':''}${s.description?`<div class="d">${escapeHtml(s.description)}</div>`:''}</td><td>${s.qty} ${escapeHtml(s.unit||'шт')}</td><td></td></tr>`).join('') || '<tr><td colspan="4">Услуги не выбраны</td></tr>'}</table></div>`).join('');
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(t.id)}</title><style>
    body{font-family:Arial,sans-serif;font-size:13px;margin:18px;color:#000}h1{font-size:20px;margin:0 0 4px}.meta{margin-bottom:10px;font-size:13px}
    .note{border:1px solid #000;padding:8px;margin:10px 0}.item{margin-top:14px;page-break-inside:avoid}.h{font-size:14px;margin-bottom:4px}.c{margin:4px 0;font-style:italic}
    table{width:100%;border-collapse:collapse}th,td{border:1px solid #000;padding:5px 7px;text-align:left;vertical-align:top}.bx{text-align:center;font-size:18px}.d{font-size:11px;color:#444}
    .sign{margin-top:26px;display:flex;gap:40px}.sign div{border-top:1px solid #000;width:240px;padding-top:4px;font-size:11px}</style></head><body>
    <h1>Задание на упаковку ${escapeHtml(t.id)}</h1>
    <div class="meta">Клиент: <b>${escapeHtml(t.client_name)}</b> &nbsp;·&nbsp; Дата: ${new Date(t.created_at).toLocaleDateString('ru-RU')}</div>
    ${t.comment?`<div class="note"><b>Комментарий клиента:</b> ${escapeHtml(t.comment)}</div>`:''}
    ${items}
    <div class="sign"><div>Упаковщик (ФИО, подпись)</div><div>Принял (дата)</div></div>
    <script>window.onload=function(){setTimeout(function(){window.print();},300)}<\/script></body></html>`);
  w.document.close();
}
// --- услуги и тарифы ---
function renderPackTariffs(){
  const wrap = document.getElementById('packBody'); if(!wrap) return;
  const cl = clients.slice().sort((a,b)=>a.name.localeCompare(b.name,'ru'));
  const cid = packTariffClient;
  const price = sid => (packPrices.find(p=>p.client_id===cid && p.service_id===sid)||{}).price;
  const cats = [...new Set(packServices.map(s=>s.category))];
  wrap.innerHTML = `<div class="panel" style="padding:16px;margin-bottom:14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap">
      <span style="font-size:13px">Тарифы клиента:</span>
      <select class="search" onchange="packTariffClient=this.value;renderPackTariffs()"><option value="">— базовые цены —</option>${cl.map(c=>`<option value="${escapeHtml(c.id)}" ${c.id===cid?'selected':''}>${escapeHtml(c.name)}</option>`).join('')}</select>
      <span style="font-size:12px;color:var(--ink-faint)">${cid?'Пустое поле = действует базовая цена':'Базовая цена действует для всех, у кого нет своей'}</span>
      <button class="btn btn-ghost" style="margin-left:auto" onclick="packNewService()">+ Услуга / пакет «под ключ»</button></div>` +
    cats.map(cat=>`<div class="panel" style="padding:0;margin-bottom:12px;overflow:hidden"><div style="padding:12px 20px;font-weight:600;background:var(--bg-soft,#f6f4ee)">${escapeHtml(cat)}</div>
      ${packServices.filter(s=>s.category===cat).map(s=>`<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:8px 20px;border-top:1px solid var(--line);font-size:13px;${s.active?'':'opacity:.5'}">
        <span style="flex:1;min-width:220px">${escapeHtml(s.name)}${s.is_package?' <b>(под ключ)</b>':''}${s.description?`<div style="font-size:12px;color:var(--ink-faint)">${escapeHtml(s.description)}</div>`:''}</span>
        <span style="color:var(--ink-faint)">₽ / ${escapeHtml(s.unit)}</span>
        ${cid?`<input class="search" type="number" min="0" step="0.5" style="width:100px" placeholder="${s.base_price||0}" value="${price(s.id)??''}" onchange="packSetClientPrice('${s.id}',this.value)">`
             :`<input class="search" type="number" min="0" step="0.5" style="width:100px" value="${s.base_price||0}" onchange="packSetBasePrice('${s.id}',this.value)">`}
        <button class="btn btn-ghost" style="padding:4px 10px" onclick="packToggleActive('${s.id}')">${s.active?'Скрыть':'Показать'}</button>
      </div>`).join('')}</div>`).join('');
}
async function packSetBasePrice(id, v){
  const val = Math.max(0, parseFloat(v)||0);
  const { error } = await sb.from('pack_services').update({base_price:val}).eq('id',id);
  if(error){ console.error(error); toast('Не удалось сохранить цену'); return; }
  packServices.find(s=>s.id===id).base_price = val; toast('Сохранено');
}
async function packSetClientPrice(sid, v){
  const cid = packTariffClient; if(!cid) return;
  if(v===''||v===null){
    const { error } = await sb.from('pack_client_prices').delete().eq('client_id',cid).eq('service_id',sid);
    if(error){ console.error(error); toast('Не удалось сохранить'); return; }
    packPrices = packPrices.filter(p=>!(p.client_id===cid&&p.service_id===sid));
  } else {
    const price = Math.max(0, parseFloat(v)||0);
    const { error } = await sb.from('pack_client_prices').upsert({client_id:cid, service_id:sid, price});
    if(error){ console.error(error); toast('Не удалось сохранить'); return; }
    const ex = packPrices.find(p=>p.client_id===cid&&p.service_id===sid);
    if(ex) ex.price = price; else packPrices.push({client_id:cid, service_id:sid, price});
  }
  toast('Сохранено');
}
async function packToggleActive(id){
  const s = packServices.find(x=>x.id===id);
  const { error } = await sb.from('pack_services').update({active:!s.active}).eq('id',id);
  if(error){ console.error(error); toast('Не удалось сохранить'); return; }
  s.active = !s.active; renderPackTariffs();
}
function packNewService(){
  const cats = [...new Set(packServices.map(s=>s.category))];
  const ov = document.createElement('div');
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
  ov.innerHTML = `<div style="background:#fff;border-radius:12px;padding:22px;max-width:460px;width:100%">
    <div style="font-weight:600;margin-bottom:12px">Новая услуга</div>
    <input class="search" id="nsName" placeholder="Название (напр. Упаковка под ключ: КИЗ + ШК + пакет)" style="width:100%;margin-bottom:8px">
    <input class="search" id="nsDesc" placeholder="Что входит (для пакета под ключ)" style="width:100%;margin-bottom:8px">
    <div style="display:flex;gap:8px;margin-bottom:8px"><input class="search" id="nsCat" list="nsCats" placeholder="Категория" value="Под ключ" style="flex:1"><datalist id="nsCats">${cats.map(c=>`<option value="${escapeHtml(c)}">`).join('')}</datalist>
    <input class="search" id="nsUnit" value="шт" style="width:80px"><input class="search" id="nsPrice" type="number" min="0" placeholder="₽" style="width:90px"></div>
    <label style="font-size:13px;display:flex;gap:6px;align-items:center;margin-bottom:14px"><input type="checkbox" id="nsPkg" checked> Пакет «под ключ»</label>
    <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn btn-ghost" id="nsCancel">Отмена</button><button class="btn btn-accent" id="nsOk">Добавить</button></div></div>`;
  document.body.appendChild(ov);
  ov.querySelector('#nsCancel').onclick = ()=>ov.remove();
  ov.querySelector('#nsOk').onclick = async ()=>{
    const name = ov.querySelector('#nsName').value.trim(); if(!name){ toast('Укажите название'); return; }
    const row = {id:'PS'+Date.now().toString(36).toUpperCase(), name, description: ov.querySelector('#nsDesc').value.trim()||null,
      category: ov.querySelector('#nsCat').value.trim()||'Прочее', unit: ov.querySelector('#nsUnit').value.trim()||'шт',
      base_price: Math.max(0,parseFloat(ov.querySelector('#nsPrice').value)||0), is_package: ov.querySelector('#nsPkg').checked,
      sort: (Math.max(0,...packServices.map(s=>s.sort))+1)};
    const { error } = await sb.from('pack_services').insert(row);
    if(error){ console.error(error); toast('Не удалось добавить'); return; }
    packServices.push({...row, active:true}); ov.remove(); renderPackTariffs();
  };
}

// ===== кабинет клиента =====
function packNewDraftItem(){ return {key:'', sku:'', name:'', size:'', qty:1, comment:'', svc:{}, q:''}; }
async function packLoadPortal(){
  if(!portalToken) return;
  const [c,t] = await Promise.all([sb.rpc('client_portal_pack_catalog',{p_token:portalToken}), sb.rpc('client_portal_pack_tasks',{p_token:portalToken})]);
  if(c.error||t.error){ console.error(c.error||t.error); return; }
  packCatalog = c.data||[]; packPortalTasks = t.data||[];
  if(!packDraft.length) packDraft = [packNewDraftItem()];
  packRenderDraft(); packRenderPortalList();
}
function packAddDraftItem(){ packDraft.push(packNewDraftItem()); packRenderDraft(); }
function packRemoveDraftItem(i){ packDraft.splice(i,1); if(!packDraft.length) packDraft.push(packNewDraftItem()); packRenderDraft(); }
function packPickProduct(i, key){
  const d = packDraft[i]; d.key = key;
  if(key==='' || key==='__custom'){ d.sku=''; d.name=''; d.size=''; }
  else { const [sku,size] = key.split('~~'); const inv = inventory.find(x=>x.sku===sku && (x.size||'')===size); d.sku=sku; d.size=size; d.name=inv?inv.name:sku; }
  packRenderDraft();
}
function packDefaultQty(d, s){ return s.unit==='шт' ? d.qty : 1; }
function packSetItemQty(i, v){
  const d = packDraft[i]; d.qty = Math.max(0, parseInt(v)||0);
  Object.keys(d.svc).forEach(id=>{ const s = packCatalog.find(x=>x.id===id); if(s && !d.svc[id].touched) d.svc[id].qty = packDefaultQty(d,s); });
  packRenderDraft();
}
function packToggleSvc(i, id, on){
  const d = packDraft[i]; const s = packCatalog.find(x=>x.id===id);
  if(on) d.svc[id] = {qty: packDefaultQty(d,s), touched:false}; else delete d.svc[id];
  packRenderDraft();
}
function packSetSvcQty(i, id, v){ packDraft[i].svc[id].qty = Math.max(0, parseFloat(v)||0); packDraft[i].svc[id].touched = true; }
function packSetQuery(i, v){ packDraft[i].q = v; packRenderDraft(true, i); }
function packRenderDraft(keepFocus, fi){
  const wrap = document.getElementById('packDraftWrap'); if(!wrap) return;
  const seen = new Set(); const opts = [];
  inventory.forEach(x=>{ const k = x.sku+'~~'+(x.size||''); if(seen.has(k)) return; seen.add(k); opts.push([k, `${x.sku} — ${x.name}${x.size?' ('+x.size+')':''}`]); });
  wrap.innerHTML = packDraft.map((d,i)=>{
    const q = (d.q||'').toLowerCase();
    const cats = [...new Set(packCatalog.map(s=>s.category))];
    const selected = Object.keys(d.svc).length;
    const manual = d.key==='__custom';
    return `<div style="border:1px solid var(--line);border-radius:10px;padding:14px;margin-bottom:12px">
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <select class="search" style="flex:1;min-width:220px" onchange="packPickProduct(${i},this.value)"><option value="">— выберите товар со склада —</option>${opts.map(([k,l])=>`<option value="${escapeHtml(k)}" ${k===d.key?'selected':''}>${escapeHtml(l)}</option>`).join('')}<option value="__custom" ${manual?'selected':''}>✏️ Другой товар (ввести вручную, ещё не на складе)</option></select>
        <input class="search" type="number" min="1" style="width:90px" value="${d.qty}" onchange="packSetItemQty(${i},this.value)"> <span style="font-size:13px">шт</span>
        <button class="btn btn-ghost" style="padding:4px 10px;color:var(--warn)" onclick="packRemoveDraftItem(${i})">✕</button></div>
      ${manual?`<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><input class="search" placeholder="Артикул" style="width:150px" value="${escapeHtml(d.sku)}" oninput="packDraft[${i}].sku=this.value"><input class="search" placeholder="Название товара" style="flex:1;min-width:200px" value="${escapeHtml(d.name)}" oninput="packDraft[${i}].name=this.value"><input class="search" placeholder="Размер" style="width:90px" value="${escapeHtml(d.size)}" oninput="packDraft[${i}].size=this.value"></div>`:''}
      <textarea class="search" rows="2" style="width:100%;margin-top:8px" placeholder="ТЗ по этому товару: что именно нужно сделать, особенности, как упаковать" oninput="packDraft[${i}].comment=this.value">${escapeHtml(d.comment)}</textarea>
      <details style="margin-top:8px" ${selected||q?'open':''}><summary style="cursor:pointer;font-size:13px;font-weight:600">Услуги${selected?` · выбрано ${selected}`:''}</summary>
        <input class="search" id="packQ${i}" placeholder="Поиск услуги…" style="width:100%;margin:8px 0" value="${escapeHtml(d.q||'')}" oninput="packSetQuery(${i},this.value)">
        ${cats.map(cat=>{
          const list = packCatalog.filter(s=>s.category===cat && (!q || s.name.toLowerCase().includes(q)));
          if(!list.length) return '';
          return `<div style="font-size:12px;color:var(--ink-faint);margin:10px 0 4px;text-transform:uppercase;letter-spacing:.04em">${escapeHtml(cat)}</div>` + list.map(s=>{
            const sel = d.svc[s.id];
            return `<div style="display:flex;gap:8px;align-items:center;padding:4px 0;font-size:13px;flex-wrap:wrap"><label style="display:flex;gap:8px;align-items:center;flex:1;min-width:200px;cursor:pointer"><input type="checkbox" ${sel?'checked':''} onchange="packToggleSvc(${i},'${s.id}',this.checked)"><span>${escapeHtml(s.name)}${s.isPackage?' <b>(под ключ)</b>':''}${s.description?`<span style="color:var(--ink-faint);font-size:12px"> — ${escapeHtml(s.description)}</span>`:''}</span></label>
              ${sel?`<input class="search" type="number" min="0" style="width:80px;padding:4px 8px" value="${sel.qty}" onchange="packSetSvcQty(${i},'${s.id}',this.value)"><span style="font-size:12px;color:var(--ink-faint)">${escapeHtml(s.unit)}</span>`:''}</div>`;
          }).join('');
        }).join('')}
      </details></div>`;
  }).join('');
  if(keepFocus){ const el = document.getElementById('packQ'+fi); if(el){ el.focus(); const n = el.value.length; el.setSelectionRange(n,n); } }
}
async function packSubmitPortal(){
  const items = [];
  for(const d of packDraft){
    if(!(d.sku||d.name) || d.qty<=0) continue;
    const services = Object.entries(d.svc).filter(([,v])=>v.qty>0).map(([id,v])=>({serviceId:id, qty:v.qty}));
    if(!services.length && !(d.comment||'').trim()){ toast('У товара «'+(d.name||d.sku)+'» нет услуг и ТЗ — отметьте услуги или опишите задачу'); return; }
    items.push({sku:d.sku||d.name, name:d.name||d.sku, size:d.size||'', qty:d.qty, comment:d.comment, services});
  }
  if(!items.length){ toast('Добавьте хотя бы один товар с количеством'); return; }
  const { data, error } = await sb.rpc('client_portal_pack_create', {p_token:portalToken, p_comment:(document.getElementById('packDraftComment').value||'').trim(), p_items:items});
  if(error){ console.error(error); toast('Не удалось отправить задание — попробуйте ещё раз'); return; }
  toast('Задание ' + data + ' отправлено');
  packDraft = [packNewDraftItem()]; document.getElementById('packDraftComment').value = '';
  await packLoadPortal();
}
function packRenderPortalList(){
  const wrap = document.getElementById('packPortalList'); if(!wrap) return;
  if(!packPortalTasks.length){ wrap.innerHTML = '<div class="panel empty">Заданий пока нет</div>'; return; }
  wrap.innerHTML = packPortalTasks.map(t=>{
    const st = PACK_STATUS[t.status]||[t.status,'shipped']; const open = packExpanded.has(t.id);
    const done = t.status==='done'; let total = 0;
    (t.items||[]).forEach(i=>(i.services||[]).forEach(s=>{ total += (s.doneQty||0)*(s.price||0); }));
    return `<div class="panel" style="padding:0;margin-bottom:10px;overflow:hidden">
      <div style="padding:14px 20px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;cursor:pointer" onclick="packToggle('${t.id}');packRenderPortalList()">
        <div><div style="font-weight:600;font-size:14px">${open?'▼':'▶'} ${escapeHtml(t.id)}</div><div style="font-size:12px;color:var(--ink-faint)">${new Date(t.created_at).toLocaleDateString('ru-RU')} · ${(t.items||[]).length} поз.</div></div>
        <div style="display:flex;gap:12px;align-items:center">${done?`<span class="mono" style="font-weight:600">${packMoney(total)}</span>`:''}<span class="status ${st[1]}">${st[0]}</span></div></div>
      ${open?`<div style="padding:0 20px 16px;border-top:1px solid var(--line);font-size:13px">
        ${t.comment?`<div style="margin:10px 0;color:var(--ink-soft)">💬 ${escapeHtml(t.comment)}</div>`:''}
        ${(t.items||[]).map(it=>`<div style="margin-top:10px"><b>${escapeHtml(it.name||it.sku)}</b> <span class="mono" style="color:var(--ink-faint)">${escapeHtml(it.sku||'')}</span> — ${it.qty} шт
          ${(it.services||[]).map(s=>`<div style="display:flex;justify-content:space-between;gap:10px;padding:2px 0;color:var(--ink-soft)"><span>${escapeHtml(s.name)}</span><span class="mono">${done?`${s.doneQty||0} ${escapeHtml(s.unit||'шт')} × ${packMoney(s.price)} = ${packMoney((s.doneQty||0)*(s.price||0))}`:`${s.qty} ${escapeHtml(s.unit||'шт')}`}</span></div>`).join('')}</div>`).join('')}
        ${t.status==='new'?`<div style="margin-top:12px"><button class="btn btn-ghost" style="color:var(--warn)" onclick="packCancelPortal('${t.id}')">Отменить задание</button></div>`:''}
      </div>`:''}</div>`;
  }).join('');
}
async function packCancelPortal(id){
  if(!await customConfirm('Отменить задание ' + id + '?')) return;
  const { data, error } = await sb.rpc('client_portal_pack_cancel', {p_token:portalToken, p_id:id});
  if(error || !data){ toast('Отменить нельзя — задание уже взято в работу'); }
  await packLoadPortal();
}

// ==================== ДУБЛЬ КИЗ ====================
// Этикетка-дубль «Честного знака» для наружной допупаковки: сканируем КИЗ — печатаем DataMatrix с тем же кодом,
// чтобы склад маркетплейса мог считать его, не вскрывая упаковку. Размер по настройкам этикетки (по умолчанию 58×40 мм).
const KIZDUP_LIB_URL = 'https://cdn.jsdelivr.net/npm/bwip-js@4.5.1/dist/bwip-js-min.js';
let kizDupLibPromise = null;
let kizDupHistory = [];   // только в памяти страницы: коды в браузере не храним
let kizDupLast = null;
function kizDupLoadLib(){
  if(window.bwipjs) return Promise.resolve();
  if(!kizDupLibPromise){
    kizDupLibPromise = (async()=>{
      const urls = [
        KIZDUP_LIB_URL,
        'https://unpkg.com/bwip-js@4.5.1/dist/bwip-js-min.js'
      ];
      let lastError = null;
      for(const url of urls){
        try{
          await new Promise((resolve,reject)=>{
            const s = document.createElement('script');
            let settled = false;
            const finish = (fn,value)=>{
              if(settled) return;
              settled = true;
              clearTimeout(timer);
              s.onload = null;
              s.onerror = null;
              if(!window.bwipjs && s.parentNode) s.parentNode.removeChild(s);
              fn(value);
            };
            const timer = setTimeout(()=>finish(reject,new Error('Тайм-аут загрузки')),10000);
            s.src = url;
            s.onload = ()=>window.bwipjs ? finish(resolve) : finish(reject,new Error('Скрипт загружен, но библиотека недоступна'));
            s.onerror = ()=>finish(reject,new Error('CDN недоступен'));
            document.head.appendChild(s);
          });
          if(window.bwipjs) return;
        }catch(e){ lastError = e; }
      }
      kizDupLibPromise = null;
      throw new Error('Не удалось загрузить библиотеку штрихкодов (основной и резервный сервер). Проверьте соединение и повторите.');
    })().catch(e=>{ kizDupLibPromise = null; throw e; });
  }
  return kizDupLibPromise;
}
// Квадрат DataMatrix с целым числом пикселей на модуль (чёткий для термопринтера). Разделители GS кодируются как FNC1 — как в оригинальном коде.
function kizDupMatrix(kiz, targetPx){
  const text = '^FNC1' + String(kiz).replace(/\^/g, '^094').split(GS_CHAR).join('^FNC1');
  const c = document.createElement('canvas');
  window.bwipjs.toCanvas(c, { bcid:'datamatrix', text, parsefnc:true, scale:1, backgroundcolor:'FFFFFF' });
  const modules = c.width;
  const scale = Math.max(1, Math.floor(targetPx / modules));
  window.bwipjs.toCanvas(c, { bcid:'datamatrix', text, parsefnc:true, scale, backgroundcolor:'FFFFFF' });
  return { url: c.toDataURL('image/png'), px: c.width };
}
function kizDupReadable(kiz){
  const parts = String(kiz).split(GS_CHAR);
  const out = [];
  const m = parts[0].match(/^01(\d{14})21(.+)$/);
  if(m){ out.push('(01)'+m[1], '(21)'+m[2]); }
  else out.push(parts[0]);
  for(let i=1;i<parts.length;i++){
    if(parts[i].length>2) out.push('('+parts[i].slice(0,2)+')'+parts[i].slice(2));
    else out.push(parts[i]);
  }
  return out;
}
// Размеры этикетки «как вёрстка»: содержимое верстается альбомно (ширина = высота этикетки в настройках, высота = ширина)
function kizDupRotation(){
  let r = 0;
  try{ const v = localStorage.getItem('kizdup_rot'); if(v!==null && v!=='') r = parseInt(v)||0; }catch(e){}
  return [0,90,180,270].includes(r) ? r : 0;
}
function kizDupGeom(hasNote){
  const ls = (typeof getLabelSettings==='function') ? getLabelSettings() : {widthMm:40, heightMm:58};
  const rot = kizDupRotation();
  const swap = (rot === 90 || rot === 270);   // при 90°/270° макет верстается лёжа (с обменом сторон)
  const boxW = Math.max(20, (swap ? ls.heightMm : ls.widthMm) || 40), boxH = Math.max(15, (swap ? ls.widthMm : ls.heightMm) || 58);
  const vertical = boxH > boxW;               // высокая этикетка: матрица сверху, текст снизу
  let want = 30;
  try{ want = parseFloat(localStorage.getItem('kizdup_matrix_mm')) || 30; }catch(e){}
  const size = Math.max(10, Math.min(want, boxW - 4, boxH - (hasNote ? 21 : 17)));
  return { ls, rot, boxW, boxH, size, vertical };
}
function kizDupSettings(){
  let mode = null, auto = null;
  try{ mode = localStorage.getItem('kizdup_mode'); auto = localStorage.getItem('kizdup_auto'); }catch(e){}
  return { mode: mode || (window.qz ? 'qz' : 'browser'), auto: auto !== '0' };
}
function kizDupSet(key, val){ try{ localStorage.setItem(key, val); }catch(e){} }
// u(мм) → единицы вёрстки: px для растра термопринтера (203 dpi) или мм для окна печати
function kizDupLabelHtml(kiz, note, u, matrix, sizeMm){
  sizeMm = sizeMm || 30;
  const lines = kizDupReadable(kiz).map(l=>`<div>${escapeHtml(l)}</div>`).join('');
  const noteHtml = note ? `<div style="font-size:${u(2.4)};font-weight:700;margin-top:${u(1)};line-height:1.2">${escapeHtml(note)}</div>` : '';
  // матрица сверху, под ней текст кода (и необязательная подпись)
  return `<div style="display:flex;flex-direction:column;align-items:center;width:100%;height:100%;padding:${u(2)};box-sizing:border-box;background:#fff;font-family:Arial,sans-serif;color:#000">
    <img src="${matrix.url}" style="width:${u(sizeMm)};height:${u(sizeMm)};image-rendering:pixelated;flex:none" />
    <div style="width:100%;margin-top:${u(1.5)};overflow:hidden">
      <div style="font-family:'Courier New',monospace;font-size:${u(2.1)};line-height:1.2;word-break:break-all">${lines}</div>
      ${noteHtml}
    </div>
  </div>`;
}
async function kizDupPrint(kiz, copies, note){
  try{ await kizDupLoadLib(); }catch(e){ toast(e.message); return false; }
  const st = kizDupSettings();
  if(st.mode === 'qz'){
    const ok = await connectThermalPrinter();
    if(!ok) return false;
    const g = kizDupGeom(!!note), ls = g.ls;
    const mm2px = (mm)=> Math.round(mm / 25.4 * 203) + 'px';
    const matrix = kizDupMatrix(kiz, Math.round(g.size / 25.4 * 203));
    const bitmap = await htmlToMonoBitmap(kizDupLabelHtml(kiz, note, mm2px, matrix, g.size), ls.widthMm, ls.heightMm, g.rot);
    for(let i=0;i<copies;i++){
      const done = await printBitmapOnThermalPrinter(ls.widthMm, ls.heightMm, bitmap);
      if(!done){ toast('Печать остановлена — проблема с принтером'); return false; }
    }
    return true;
  }
  const mmU = (mm)=> mm + 'mm';
  const g = kizDupGeom(!!note);
  const matrix = kizDupMatrix(kiz, Math.round(g.size / 25.4 * 203));
  const label = kizDupLabelHtml(kiz, note, mmU, matrix, g.size);
  const win = window.open('', '_blank');
  if(!win){ toast('Браузер заблокировал окно печати — разрешите всплывающие окна для сайта'); return false; }
  win.document.write(`<html><head><title>Дубль КИЗ</title><style>@page{size:${g.boxW}mm ${g.boxH}mm;margin:0} html,body{margin:0;padding:0} .l{width:${g.boxW}mm;height:${g.boxH}mm;overflow:hidden;page-break-after:always}</style></head><body>${Array.from({length:copies}, ()=>`<div class="l">${label}</div>`).join('')}<script>window.onload=function(){setTimeout(function(){window.print();},300);};<\/script></body></html>`);
  win.document.close();
  return true;
}
function kizDupInjectDom(){
  if(document.getElementById('tab-kizdup')) return;
  const after = document.getElementById('tab-packing');
  if(!after) return;
  const navAfter = document.querySelector('.nav-item[data-tab="packing"]') || document.querySelector('.nav-item[data-tab="ozon"]');
  if(navAfter){
    const el = document.createElement('a');
    el.className = 'nav-item'; el.dataset.tab = 'kizdup'; el.href = '#view=kizdup';
    el.innerHTML = '<svg class="nav-icon" aria-hidden="true" focusable="false"><use href="#nav-icon-copy"></use></svg><span class="nav-label">Дубль КИЗ</span>';
    navAfter.after(el);
  }
  const s = document.createElement('section');
  s.className = 'section'; s.id = 'tab-kizdup';
  s.innerHTML = `<div class="page-head"><div><h1>Дубль КИЗ</h1><p>Отсканируйте код «Честного знака» — напечатается этикетка-дубль с тем же DataMatrix для наружной упаковки.</p></div></div>
    <div class="panel" style="padding:20px;margin-bottom:18px;max-width:760px">
      <div class="eyebrow" style="margin-bottom:8px">Сканер</div>
      <input class="search" id="kizDupInput" style="width:100%;font-size:16px" placeholder="Отсканируйте КИЗ…" autocomplete="off">
      <div style="font-size:12px;color:var(--ink-faint);margin-top:6px">Раскладка ввода переключается на английскую сама. Caps Lock должен быть выключен.</div>
      <div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:16px;align-items:end">
        <div><div class="eyebrow" style="margin-bottom:4px">Копий</div><input class="search" id="kizDupCopies" type="number" min="1" max="50" value="1" style="width:80px"></div>
        <div style="flex:1;min-width:180px"><div class="eyebrow" style="margin-bottom:4px">Текст на этикетке (необязательно)</div><input class="search" id="kizDupNote" style="width:100%" placeholder="Например: артикул или название"></div>
        <div><div class="eyebrow" style="margin-bottom:4px">Печать</div><select class="search" id="kizDupMode" onchange="kizDupSet('kizdup_mode', this.value)"><option value="qz">Термопринтер (QZ Tray)</option><option value="browser">Окно печати браузера</option></select></div>
      </div>
      <label style="display:flex;gap:8px;align-items:center;margin-top:14px;font-size:13px;cursor:pointer"><input type="checkbox" id="kizDupAuto" onchange="kizDupSet('kizdup_auto', this.checked?'1':'0')"> Печатать сразу после скана</label>
    </div>
    <div id="kizDupPreview" style="margin-bottom:18px"></div>
    <div id="kizDupHistory"></div>`;
  after.after(s);
  const input = document.getElementById('kizDupInput');
  forceEnglishInput(input);
  input.addEventListener('keydown', (e)=>{
    if(e.key !== 'Enter') return;
    e.preventDefault();
    // сканер дописывает последний символ чуть позже — читаем значение после паузы
    setTimeout(()=>{ const raw = input.value; input.value = ''; kizDupHandleScan(raw); }, 0);
  });
  const st = kizDupSettings();
  document.getElementById('kizDupMode').value = st.mode;
  document.getElementById('kizDupAuto').checked = st.auto;
}
function kizDupFocus(){
  kizDupInjectDom();
  setTimeout(()=>{ const el = document.getElementById('kizDupInput'); if(el) el.focus(); }, 50);
}
async function kizDupHandleScan(raw){
  const norm = normalizeKizInput(fromRuLayout(raw));
  const kiz = norm.code;
  if(!kiz) return;
  if(kiz.length < MIN_KIZ_LENGTH){ playBeep('error'); toast(`Код слишком короткий (${kiz.length} симв.) — отсканируйте ещё раз`); return; }
  const copies = Math.max(1, Math.min(50, parseInt(document.getElementById('kizDupCopies').value)||1));
  const note = document.getElementById('kizDupNote').value.trim();
  kizDupLast = { kiz, copies, note, gs: norm.gsCount, restored: norm.restored };
  try{ await kizDupLoadLib(); }catch(e){ toast(e.message); return; }
  kizDupRenderPreview();
  if(document.getElementById('kizDupAuto').checked){
    const ok = await kizDupPrint(kiz, copies, note);
    if(ok){ playBeep('ok'); kizDupAddHistory(kiz, note); }
    else playBeep('error');
  } else {
    playBeep('ok');
  }
  const el = document.getElementById('kizDupInput'); if(el) el.focus();
}
function kizDupAddHistory(kiz, note){
  kizDupHistory.unshift({ kiz, note, time: new Date().toLocaleTimeString('ru-RU', {hour:'2-digit', minute:'2-digit'}) });
  kizDupHistory = kizDupHistory.slice(0, 10);
  kizDupRenderHistory();
}
function kizDupRenderPreview(){
  const box = document.getElementById('kizDupPreview');
  if(!box || !kizDupLast) return;
  const { kiz, note, gs, restored } = kizDupLast;
  const g = kizDupGeom(!!note);
  const matrix = kizDupMatrix(kiz, Math.round(g.size / 25.4 * 203));
  box.innerHTML = `<div class="eyebrow" style="margin-bottom:8px">Предпросмотр этикетки</div>
    <div style="display:inline-block;border:1px dashed var(--line);background:#fff;width:${g.boxW}mm;height:${g.boxH}mm;max-width:100%">${kizDupLabelHtml(kiz, note, (mm)=>mm+'mm', matrix, g.size)}</div>
    <div style="font-size:12px;color:var(--ink-faint);margin-top:6px">Разделителей GS в коде: ${gs}${restored ? ' (восстановлены автоматически)' : ''}</div>
    ${document.getElementById('kizDupAuto').checked ? '' : `<div style="margin-top:10px"><button class="btn btn-accent" onclick="kizDupPrintLast()">🖨 Печать</button></div>`}`;
}
async function kizDupPrintLast(){
  if(!kizDupLast) return;
  const copies = Math.max(1, Math.min(50, parseInt(document.getElementById('kizDupCopies').value)||1));
  const note = document.getElementById('kizDupNote').value.trim();
  const ok = await kizDupPrint(kizDupLast.kiz, copies, note);
  if(ok){ playBeep('ok'); kizDupAddHistory(kizDupLast.kiz, note); }
}
async function kizDupReprint(i){
  const h = kizDupHistory[i]; if(!h) return;
  const copies = Math.max(1, Math.min(50, parseInt(document.getElementById('kizDupCopies').value)||1));
  await kizDupPrint(h.kiz, copies, h.note);
}
function kizDupRenderHistory(){
  const box = document.getElementById('kizDupHistory');
  if(!box) return;
  if(!kizDupHistory.length){ box.innerHTML = ''; return; }
  box.innerHTML = `<div class="eyebrow" style="margin-bottom:8px">Напечатано в этом сеансе</div>` + kizDupHistory.map((h,i)=>`
    <div class="panel" style="padding:10px 14px;margin-bottom:6px;display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap">
      <div style="min-width:0"><div class="mono" style="font-size:12px;word-break:break-all">${escapeHtml(kizDupReadable(h.kiz).join(' '))}</div><div style="font-size:11px;color:var(--ink-faint)">${h.time}${h.note ? ' · ' + escapeHtml(h.note) : ''}</div></div>
      <button class="btn btn-ghost" style="padding:5px 12px" onclick="kizDupReprint(${i})">🖨 Ещё раз</button>
    </div>`).join('');
}
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', kizDupInjectDom); else kizDupInjectDom();

// ==================== СПРАВОЧНИК ====================
// Инструкции для сотрудников: настройка рабочего места, печать, частые вопросы. Статьи — просто список ниже, новые добавляются сюда.
const HELP_ARTICLES = [
  { id:'qz', title:'🖨 Печать на термопринтер: установка и настройка QZ Tray', html: `
    <p>QZ Tray — небольшая программа, которая позволяет сайту печатать этикетки прямо на термопринтер. Ставится на каждый компьютер, где печатаете.</p>
    <h4>Что понадобится</h4>
    <ul><li>Термопринтер с поддержкой TSPL (TSC, Xprinter и похожие), подключённый к компьютеру, и его драйвер.</li><li>Браузер Chrome, Edge или Firefox. В Safari на Mac печать через QZ Tray не работает.</li></ul>
    <h4>Установка</h4>
    <ol>
      <li>Скачайте QZ Tray с официального сайта: <a href="https://qz.io/download/" target="_blank" rel="noopener">qz.io/download</a>. Версия 2.2.x под вашу систему (Windows / macOS / Linux). Java отдельно ставить не нужно.</li>
      <li>Установите и запустите. Рядом с часами появится значок QZ Tray — программа должна быть запущена всё время, пока печатаете.</li>
      <li>Убедитесь, что принтер виден в системе («Принтеры и сканеры») и печатает тестовую страницу.</li>
    </ol>
    <h4>Первое подключение</h4>
    <ol>
      <li>Откройте нашу программу и нажмите печать на принтер (например, «🖨 На принтер (QZ Tray)» в Заказах FBS или разделе «Дубль КИЗ»).</li>
      <li>Появится окно QZ Tray с вопросом, разрешить ли сайту печатать (в Windows оно может открыться позади браузера — посмотрите на панели задач). Поставьте галочку <b>Remember this decision</b> и нажмите <b>Allow</b>. Больше на этом компьютере вопрос не появится.</li>
      <li>Программа предложит выбрать принтер — выберите нужный. Выбор запомнится на этом компьютере. Сменить: «⚙️ Сменить принтер» в Заказах FBS.</li>
      <li>В «⚙️ Настройки этикетки» проверьте размер и повороты, если печать идёт повёрнутой или со сдвигом. Настройки хранятся отдельно на каждом компьютере.</li>
    </ol>
    <h4>Сертификат ТелеПак</h4>
    <p>Программа подписывает запросы к QZ Tray собственным сертификатом. Если вопрос «Разрешить?» появляется постоянно, откройте QZ Tray (правый клик по значку → Advanced → Site Manager) и добавьте этот сертификат как доверенный:</p>
    <p><button class="btn btn-ghost" onclick="helpDownloadQzCert()">⬇ Скачать сертификат teleshop-qz.crt</button></p>
    <h4>Если не работает</h4>
    <ul><li><b>«Не удалось подключиться к QZ Tray»</b> — QZ Tray не запущен. Запустите из меню «Пуск» и обновите страницу (Ctrl+F5).</li><li>Нет окна разрешения — проверьте панель задач, оно могло открыться позади браузера.</li><li>Печатать с телефона через QZ Tray нельзя — только с компьютера, где он установлен.</li></ul>` },
  { id:'api', title:'🔑 Подключение клиента по API: Wildberries и Ozon', html: `
    <p>Чтобы программа сама получала заказы, остатки и передавала поставки, у каждого клиента нужно подключить API-ключи его кабинетов. Ключи создаёт <b>владелец кабинета</b> (клиент или его сотрудник с доступом) — вы просто вставляете их в карточку клиента.</p>
    <h4>Шаг 0. Карточка клиента</h4>
    <ol>
      <li>Меню «Клиенты» → «+ Новый клиент» (если клиента ещё нет). Откройте его карточку.</li>
      <li>Ниже находятся блоки «Интеграция · Wildberries» и «Интеграция · Ozon» — туда вставляются ключи.</li>
    </ol>

    <h4>Wildberries — получить ключ</h4>
    <ol>
      <li>Зайдите в личный кабинет продавца WB: <a href="https://seller.wildberries.ru" target="_blank" rel="noopener">seller.wildberries.ru</a> (нужен вход под владельцем кабинета).</li>
      <li>Профиль (правый верхний угол) → <b>Настройки</b> → <b>Доступ к API</b> (в новом кабинете может называться «Интеграции по API» / «API-токены»).</li>
      <li>Нажмите <b>«Создать токен»</b>, тип — <b>«Базовый»</b>. Название любое, например «ТелеПак».</li>
      <li>Отметьте категории доступа: <b>Контент</b>, <b>Маркетплейс</b>. Если планируете смотреть аналитику и цены, можно добавить «Статистика» и «Цены и скидки» — для работы склада они не обязательны.</li>
      <li>Права <b>не «только на чтение»</b>: программе нужно менять остатки, собирать поставки и прикреплять КИЗ. Галочку «Только чтение» не ставьте.</li>
      <li>Создайте токен и <b>сразу скопируйте</b> — повторно его показать нельзя (придётся создавать новый).</li>
    </ol>
    <p><b>Срок жизни токена WB — 180 дней.</b> По истечении заказы и остатки перестанут обновляться — создайте новый токен и замените им старый в карточке клиента.</p>

    <h4>Wildberries — вставить в программу</h4>
    <ol>
      <li>В карточке клиента, блок «Интеграция · Wildberries»: вставьте токен в поле и нажмите <b>«Сохранить ключ»</b>. Должна появиться отметка «Ключ сохранён».</li>
      <li>Нажмите «↓ Загрузить карточки товаров». Если список пришёл — токен рабочий. Дальше «+ Добавить все в остатки» или «+ Добавить выбранные».</li>
      <li>Ниже, в блоке «Синхронизация остатков»: «📋 Получить список складов» → выберите склад продавца → «Использовать этот склад». Это склад FBS клиента, куда отгружается товар.</li>
      <li>Включите «🔄 Автосинхронизация» — остатки будут уходить на WB сами после каждого изменения.</li>
    </ol>

    <h4>Ozon — получить ключ</h4>
    <ol>
      <li>Зайдите в личный кабинет продавца Ozon: <a href="https://seller.ozon.ru" target="_blank" rel="noopener">seller.ozon.ru</a> (вход под владельцем кабинета).</li>
      <li>Меню → <b>Настройки</b> → <b>API-ключи</b> (в некоторых кабинетах: «Настройки» → «Seller API»). Нажмите <b>«Сгенерировать ключ»</b>.</li>
      <li>Вкладка «Настройки»: <b>Название ключа</b> — например «Телепак»; <b>Цель использования ключа</b> — «Для внешнего сервиса, приложения»; <b>Название сервиса</b> — например «Телепак ФФ».</li>
      <li>В списке <b>«Типы токена»</b> отметьте галочками ровно эти роли (список длинный, прокрутите его вниз — роли отсортированы по числу методов):
        <ul>
          <li><b>Posting FBS</b> (101 метод) — заказы FBS: получение, сборка, этикетки, отмена, маркировка;</li>
          <li><b>Product</b> (62 метода) — отправка остатков на Ozon;</li>
          <li><b>Warehouse</b> (42 метода) — список складов клиента;</li>
          <li><b>Stocks</b> (8 методов) — остатки, на всякий случай (лишних прав не даёт).</li>
        </ul>
        После отметки вверху должно быть «Выбрано: 4».
      </li>
      <li><b>Не отмечайте</b> «Admin» и «Admin read only» — это доступ ко всему кабинету, он не нужен. «Admin read only» к тому же не подойдёт: программе нужно менять остатки и подтверждать сборку. Роли только для чтения (Posting FBS read-only и подобные) тоже не подходят. Остальные роли (Chat, Review, Returns, FBP, Supply order, Posting FBO и др.) не нужны.</li>
      <li>Вкладку <b>«Разрешённые сети»</b> не трогайте — оставьте пустой. Если ограничить ключ по IP, он перестанет работать: адреса наших серверов меняются.</li>
      <li>Нажмите <b>«Сгенерировать»</b>. Скопируйте <b>API-ключ</b> сразу — Ozon показывает его один раз. <b>Client-Id</b> (число) виден на странице «API-ключи» и в кабинете.</li>
    </ol>
    <p><b>Срок жизни ключа Ozon — 3 месяца</b> (так написано при генерации). После этого заказы и остатки Ozon перестанут обновляться, пока клиент не создаст новый ключ. Запишите дату создания и напомните клиенту перевыпустить ключ примерно за неделю до окончания, затем замените ключ в карточке клиента. Ключ также перестаёт работать, если его удалить в кабинете.</p>

    <h4>Ozon — вставить в программу</h4>
    <ol>
      <li>В карточке клиента, блок «Интеграция · Ozon»: в первое поле введите <b>Client-Id</b>, во второе — <b>API-ключ</b>, нажмите <b>«Сохранить ключ»</b>. Появится «Ключ сохранён».</li>
      <li>Нажмите «📋 Получить список складов», выберите склад клиента и нажмите «Использовать этот склад». <b>Без выбранного склада программа подтягивает заказы со всех складов продавца</b> — получатся лишние заказы.</li>
      <li><b>Автосинхронизацию остатков Ozon на первом запуске выключите</b>, пока не проверите, что артикулы в программе совпадают с артикулами (offer_id) в кабинете Ozon. Отправка остатков заменяет значения в Ozon: если артикулы не совпадут, остатки живых товаров могут стать неверными. Сверьте артикулы, отправьте остатки вручную («Обновить сейчас»), посмотрите в кабинете Ozon один-два товара — и только потом включайте автосинхронизацию.</li>
    </ol>

    <h4>Проверка, что всё работает</h4>
    <ul>
      <li>В разделе «FBS WB» нажмите обновление — должны подтянуться новые заказы клиента.</li>
      <li>В карточке клиента, в блоке «Синхронизация остатков», нет пометки «⚠ ошибка последней отправки» — после «🔄 Обновить сейчас» там пишется, что остатки на WB обновлены.</li>
    </ul>

    <h4>Если что-то не получается</h4>
    <ul>
      <li><b>401 / «Unauthorized»</b> — ключ скопирован не полностью, лишний пробел или ключ просрочен (WB — через 180 дней, Ozon — через 3 месяца).</li>
      <li><b>403 / «нет доступа»</b> — у токена не хватает категорий или стоит «только чтение». Создайте новый токен с «Контент» и «Маркетплейс» (WB) или ключ Ozon с ролями Posting FBS, Product, Warehouse и Stocks.</li>
      <li><b>Пустой список складов</b> — у клиента не заведён склад FBS в кабинете маркетплейса. Пусть создаст его в кабинете, затем повторите.</li>
      <li><b>Приходят чужие или лишние заказы Ozon</b> — не выбран склад, см. шаг выше.</li>
      <li>Ключ можно в любой момент заменить: вставьте новый и нажмите «Сохранить ключ», либо «Отключить» — чтобы убрать подключение.</li>
    </ul>
    <p style="font-size:13px;color:var(--ink-soft)"><b>Безопасность:</b> просите клиента передавать ключи в защищённом мессенджере, а не в общих чатах и почте. Ключ хранится в базе и не виден в коде страницы. Если ключ утёк — клиент удаляет его в кабинете и создаёт новый.</p>` },
  { id:'kizdup', title:'▦ Дубль КИЗ: как напечатать этикетку-дубль', html: `
    <p>Дубль нужен, чтобы клеить код «Честного знака» снаружи упаковки: склад маркетплейса считает его, не вскрывая товар.</p>
    <ol>
      <li>Откройте раздел «Дубль КИЗ» в меню.</li>
      <li>Отсканируйте КИЗ с товара. Раскладка ввода переключится на английскую сама; Caps Lock должен быть выключен.</li>
      <li>Если включено «Печатать сразу после скана» — этикетка напечатается сама. Если выключено — проверьте предпросмотр и нажмите «🖨 Печать».</li>
    </ol>
    <ul><li>Число копий и дополнительный текст (артикул, название) задаются над предпросмотром.</li><li>Печать: термопринтер через QZ Tray (см. статью выше) или окно печати браузера.</li><li>Последние 10 напечатанных этикеток видны в списке, их можно напечатать «Ещё раз». Коды хранятся только пока страница открыта.</li></ul>` },
  { id:'assembly', title:'🚀 Сборка FBS: режим сборки, КИЗ и отгрузка', html: `
    <ol>
      <li><b>Новые → На сборке.</b> Заказ уходит на сборку, и товар сразу списывается с остатка.</li>
      <li><b>Режим сборки</b> или <b>«Найти заказ по скану»</b> — сканируйте штрихкод товара, затем КИЗ, если он нужен. Если забыли отметить, что товару нужен КИЗ, откройте «🏷 Внести КИЗ» у заказа в поставке.</li>
      <li><b>Статус КИЗ у WB:</b> «КИЗ добавлен — маркировка без проверки» (filled) — нормально, WB проверит и введёт код в оборот позже. Ошибкой считается только «WB не подтвердил КИЗ».</li>
      <li><b>Отгрузка поставки:</b> нажмите «Отгрузка поставки…», выберите пункт и дату, при необходимости создайте грузоместа и передайте в доставку.</li>
    </ol>
    <h4>Перенос заказов между поставками</h4>
    <p>Отметьте галочками заказы одного клиента и нажмите «🔀 Перенести заказы» — в основную или в отдельную (отложенную) поставку.</p>
    <p><b>Внимание:</b> если перед отгрузкой отмечены галочками не все заказы, остальные будут перенесены в отдельную поставку. Программа об этом спросит. Чтобы отгрузить всё, снимите галочки («Выбрать все» два раза).</p>` },
  { id:'stock', title:'📦 Остатки, склады и инвентаризация', html: `
    <ul>
      <li>Кнопки «−» и «+» в Остатках меняют количество именно той строки (склада), на которой нажаты.</li>
      <li>«Удалить» удаляет карточку только на выбранном складе.</li>
      <li>В Остатках у товара показано «в резерве» (заказы WB/Ozon, ещё не собранные) и «доступно».</li>
      <li>В инвентаризации сканер принимает и основной, и дополнительные штрихкоды товара.</li>
      <li>На WB уходит: физический остаток минус резерв под новые заказы минус страховой запас. После нового заказа остаток обновляется сразу.</li>
    </ul>` },
  { id:'faq', title:'❓ Частые вопросы', html: `
    <ul>
      <li><b>Не вижу изменений после обновления файлов.</b> Нажмите Ctrl+F5. Файлы должны лежать в папке <code>js</code> на GitHub, а не в корне.</li>
      <li><b>Режим сборки «вылетает».</b> Обновите страницу и убедитесь, что загружен свежий <code>05-fbs.js</code>.</li>
      <li><b>В меню на iPhone не видно нижних пунктов.</b> Список меню прокручивается пальцем.</li>
    </ul>` },
];
function helpDownloadQzCert(){
  try{
    const blob = new Blob([QZ_CERT_PEM.trim() + '\n'], {type:'application/x-x509-ca-cert'});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'teleshop-qz.crt';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href), 2000);
  }catch(e){ toast('Не удалось скачать сертификат'); }
}
function helpInjectDom(){
  if(document.getElementById('tab-help')) return;
  const after = document.getElementById('tab-kizdup') || document.getElementById('tab-packing');
  if(!after) return;
  const navAfter = document.querySelector('.nav-item[data-tab="kizdup"]') || document.querySelector('.nav-item[data-tab="packing"]');
  if(navAfter){
    const el = document.createElement('a');
    el.className = 'nav-item'; el.dataset.tab = 'help'; el.href = '#view=help';
    el.innerHTML = '<svg class="nav-icon" aria-hidden="true" focusable="false"><use href="#nav-icon-help"></use></svg><span class="nav-label">Справочник</span>';
    navAfter.after(el);
  }
  const s = document.createElement('section');
  s.className = 'section'; s.id = 'tab-help';
  s.innerHTML = `<div class="page-head"><div><h1>Справочник</h1><p>Инструкции по настройке рабочего места и работе в программе.</p></div></div>
    <style>
      #helpBody details{background:#fff;border:1px solid var(--line);border-radius:12px;margin-bottom:10px;max-width:860px}
      #helpBody summary{cursor:pointer;padding:14px 18px;font-weight:600;font-size:15px;list-style:none}
      #helpBody summary::-webkit-details-marker{display:none}
      #helpBody .help-c{padding:0 18px 16px;font-size:14px;line-height:1.6}
      #helpBody .help-c h4{margin:16px 0 6px;font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--ink-soft)}
      #helpBody .help-c ol,#helpBody .help-c ul{margin:6px 0 6px 20px;padding:0}
      #helpBody .help-c li{margin-bottom:5px}
      #helpBody .help-c code{background:var(--paper,#f1ede4);padding:1px 5px;border-radius:4px}
    </style>
    <div id="helpBody">${HELP_ARTICLES.map((a,i)=>`<details ${i===0?'open':''}><summary>${a.title}</summary><div class="help-c">${a.html}</div></details>`).join('')}</div>`;
  after.after(s);
}
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', helpInjectDom); else helpInjectDom();

// ==================== НАСТРОЙКИ ПЕЧАТИ (раздел «Настройки») ====================
// Все параметры печати в одном месте. Хранятся в этом браузере (на каждом компьютере свои).
function prSettingsInjectDom(){
  if(document.getElementById('tab-prsettings')) return;
  const after = document.getElementById('tab-help') || document.getElementById('tab-kizdup') || document.getElementById('tab-packing');
  if(!after) return;
  const navAfter = document.querySelector('.nav-item[data-tab="help"]') || document.querySelector('.nav-item[data-tab="kizdup"]') || document.querySelector('.nav-item[data-tab="packing"]');
  if(navAfter){
    const el = document.createElement('a');
    el.className = 'nav-item'; el.dataset.tab = 'prsettings'; el.href = '#view=prsettings';
    el.innerHTML = '<svg class="nav-icon" aria-hidden="true" focusable="false"><use href="#nav-icon-printer"></use></svg><span class="nav-label">Настройки печати</span>';
    navAfter.after(el);
  }
  const s = document.createElement('section');
  s.className = 'section'; s.id = 'tab-prsettings';
  s.innerHTML = `<div class="page-head"><div><h1>Настройки печати</h1><p>Принтер, размер этикетки и повороты. Настройки хранятся в этом браузере — на каждом компьютере задаются отдельно.</p></div></div><div id="prSettingsBody" style="max-width:760px"></div>`;
  after.after(s);
}
function prSettingsRender(){
  prSettingsInjectDom();
  const box = document.getElementById('prSettingsBody');
  if(!box) return;
  const s = getLabelSettings();
  let printer = '', matrixMm = 30, mode = 'qz', auto = true, shipDef = null;
  try{ printer = localStorage.getItem('teleshop_qz_printer_name') || ''; }catch(e){}
  try{ matrixMm = parseFloat(localStorage.getItem('kizdup_matrix_mm')) || 30; }catch(e){}
  const kst = kizDupSettings(); mode = kst.mode; auto = kst.auto;
  try{ shipDef = shipGetDefault(); }catch(e){}
  const lbl = (t)=>`<div style="font-size:11px;color:var(--ink-faint);margin-bottom:4px">${t}</div>`;
  const rotOpts = (cur)=>[0,90,180,270].map(d=>`<option value="${d}" ${cur===d?'selected':''}>${d}°</option>`).join('');
  box.innerHTML = `
    <div class="panel" style="padding:20px;margin-bottom:16px">
      <div class="eyebrow" style="margin-bottom:10px">Принтер (QZ Tray)</div>
      <div style="font-size:14px;margin-bottom:10px">Выбран: <b id="prPrinterName">${printer ? escapeHtml(printer) : 'не выбран'}</b></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-primary" onclick="prChoosePrinter()">Выбрать принтер</button>
        <button class="btn btn-ghost" onclick="prForgetPrinter()">Сбросить выбор</button>
      </div>
      <div style="font-size:12px;color:var(--ink-faint);margin-top:8px">Для выбора должен быть запущен QZ Tray. Инструкция по установке — в разделе «Справочник».</div>
    </div>

    <div class="panel" style="padding:20px;margin-bottom:16px">
      <div class="eyebrow" style="margin-bottom:10px">Этикетка</div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:12px">
        <div style="flex:1;min-width:140px">${lbl('Ширина рулона, мм')}<input class="search" type="number" step="0.5" id="prWidth" value="${s.widthMm}" style="width:100%"></div>
        <div style="flex:1;min-width:140px">${lbl('Длина этикетки (по ходу печати), мм')}<input class="search" type="number" step="0.5" id="prHeight" value="${s.heightMm}" style="width:100%"></div>
      </div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:14px">
        <div style="flex:1;min-width:140px">${lbl('Поворот QR-этикетки WB')}<select class="search" id="prQrRot" style="width:100%">${rotOpts(s.qrRotation)}</select></div>
        <div style="flex:1;min-width:140px">${lbl('Поворот текстовых этикеток (карточка товара, дубль КИЗ)')}<select class="search" id="prTextRot" style="width:100%">${rotOpts(s.textRotation)}</select></div>
      </div>
      <div style="font-size:12px;color:var(--ink-faint);margin-bottom:12px;line-height:1.5">Ширина — поперёк рулона, высота — длина этикетки по ходу печати. Для наших этикеток 40×58 мм: ширина 40, высота 58, повороты 90° (макет верстается лежа и поворачивается на этикетку). Если текст получился вверх ногами — 270°. Если печатает «на две этикетки» или обрезает край — размер указан неверно: сверьте с рулоном и откалибруйте принтер (удерживайте кнопку подачи).</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-primary" onclick="prSaveLabel()">Сохранить</button>
        <button class="btn btn-ghost" onclick="prTestPrint()">🖨 Пробная этикетка с рамкой</button>
        <button class="btn btn-ghost" onclick="prResetLabel()">Вернуть стандартные</button>
      </div>
      <div style="font-size:12px;color:var(--ink-faint);margin-top:8px">«Пробная этикетка» печатает рамку по краям: сразу видно, ровно ли ложится печать и не уходит ли на соседнюю этикетку. Кнопка сначала сохраняет настройки.</div>
    </div>

    <div class="panel" style="padding:20px;margin-bottom:16px">
      <div class="eyebrow" style="margin-bottom:10px">Дубль КИЗ</div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:12px;align-items:end">
        <div style="min-width:160px">${lbl('Размер матрицы DataMatrix, мм')}<input class="search" type="number" step="1" min="10" max="60" id="prMatrixMm" value="${matrixMm}" style="width:100%"></div>
        <div style="min-width:240px">${lbl('Положение макета на этикетке')}<select class="search" id="prKizRot" style="width:100%">${[[0,'Вертикально: матрица сверху, текст снизу (0°)'],[180,'Вертикально, вверх ногами (180°)'],[90,'Лёжа, как QR WB (90°)'],[270,'Лёжа, наоборот (270°)']].map(([d,t])=>`<option value="${d}" ${kizDupRotation()===d?'selected':''}>${t}</option>`).join('')}</select></div>
        <div style="min-width:220px">${lbl('Куда печатать')}<select class="search" id="prKizMode" style="width:100%"><option value="qz" ${mode==='qz'?'selected':''}>Термопринтер (QZ Tray)</option><option value="browser" ${mode==='browser'?'selected':''}>Окно печати браузера</option></select></div>
      </div>
      <label style="display:flex;gap:8px;align-items:center;font-size:13px;cursor:pointer;margin-bottom:12px"><input type="checkbox" id="prKizAuto" ${auto?'checked':''}> Печатать сразу после скана</label>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-primary" onclick="prSaveKiz()">Сохранить</button>
        <button class="btn btn-ghost" onclick="prTestKiz()">🖨 Пробный дубль КИЗ</button>
      </div>
    </div>

    <div class="panel" style="padding:20px;margin-bottom:16px">
      <div class="eyebrow" style="margin-bottom:10px">Отгрузка FBS</div>
      <div style="font-size:14px;margin-bottom:10px">Точка отгрузки по умолчанию: <b>${shipDef ? escapeHtml(shipDef.address || shipDef.name || shipDef.id) : 'не задана'}</b></div>
      ${shipDef ? `<button class="btn btn-ghost" onclick="shipClearDefault();prSettingsRender()">Сбросить</button>` : `<div style="font-size:12px;color:var(--ink-faint)">Задаётся в окне «Отгрузка поставки» — звёздочкой у нужного пункта.</div>`}
    </div>`;
}
function prReadLabel(){
  return {
    widthMm: parseFloat(document.getElementById('prWidth').value) || 40,
    heightMm: parseFloat(document.getElementById('prHeight').value) || 58,
    qrRotation: parseInt(document.getElementById('prQrRot').value) || 0,
    textRotation: parseInt(document.getElementById('prTextRot').value) || 0,
  };
}
function prSaveLabel(){ saveLabelSettings(prReadLabel()); toast('Настройки этикетки сохранены'); }
function prResetLabel(){
  try{ localStorage.removeItem('teleshop_label_settings'); }catch(e){}
  prSettingsRender(); toast('Возвращены стандартные настройки этикетки');
}
async function prChoosePrinter(){
  try{ localStorage.removeItem('teleshop_qz_printer_name'); }catch(e){}
  if(!await connectThermalPrinter()) return;
  const name = await getQzPrinterName();
  if(name) toast('Принтер выбран: ' + name);
  prSettingsRender();
}
function prForgetPrinter(){
  try{ localStorage.removeItem('teleshop_qz_printer_name'); }catch(e){}
  toast('Выбор принтера сброшен');
  prSettingsRender();
}
function prSaveKiz(){
  const mm = Math.max(10, Math.min(60, parseFloat(document.getElementById('prMatrixMm').value) || 30));
  kizDupSet('kizdup_rot', document.getElementById('prKizRot').value);
  kizDupSet('kizdup_matrix_mm', String(mm));
  kizDupSet('kizdup_mode', document.getElementById('prKizMode').value);
  kizDupSet('kizdup_auto', document.getElementById('prKizAuto').checked ? '1' : '0');
  toast('Настройки дубля КИЗ сохранены');
  // если раздел «Дубль КИЗ» уже построен — синхронизируем его элементы
  const m = document.getElementById('kizDupMode'); if(m) m.value = document.getElementById('prKizMode').value;
  const a = document.getElementById('kizDupAuto'); if(a) a.checked = document.getElementById('prKizAuto').checked;
}
async function prTestPrint(){
  const t = prReadLabel();
  saveLabelSettings(t);
  if(!await connectThermalPrinter()) return;
  const mmPx = (mm)=> Math.round(mm / 25.4 * 203);
  const html = `<div style="width:100%;height:100%;box-sizing:border-box;border:${mmPx(0.8)}px solid #000;padding:${mmPx(2)}px;font-family:Arial,sans-serif;position:relative">
      <div style="font-size:${mmPx(4)}px;font-weight:700">ТЕСТ ${t.widthMm}×${t.heightMm} мм · пов. ${t.textRotation}°</div>
      <div style="font-size:${mmPx(3)}px;margin-top:${mmPx(1)}px">Рамка по краям этикетки. Стрелка → направление печати</div>
      <div style="position:absolute;right:${mmPx(2)}px;bottom:${mmPx(1)}px;font-size:${mmPx(7)}px;font-weight:700">→</div>
      <div style="position:absolute;left:${mmPx(2)}px;bottom:${mmPx(1)}px;font-size:${mmPx(3)}px">нижний левый угол</div>
    </div>`;
  try{
    const bitmap = await htmlToMonoBitmap(html, t.widthMm, t.heightMm);
    const ok = await printBitmapOnThermalPrinter(t.widthMm, t.heightMm, bitmap);
    if(!ok) toast('Печать не удалась — проверьте принтер');
  }catch(e){ console.error(e); toast('Не удалось подготовить пробную этикетку'); }
}
async function prTestKiz(){
  prSaveKiz();
  try{ await kizDupLoadLib(); }catch(e){ toast(e.message); return; }
  const gs = String.fromCharCode(29);
  const demo = '0104650123456787' + '21abcDEF12345' + gs + '91EE06' + gs + '92' + 'A'.repeat(44);
  await kizDupPrint(demo, 1, 'ТЕСТ');
}
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', prSettingsInjectDom); else prSettingsInjectDom();
