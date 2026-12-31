// ---------- INVENTORY ----------
let currentInventoryView = 'stock';
function setInventoryView(view){
  currentInventoryView = view;
  document.getElementById('viewStockBtn').className = 'btn ' + (view==='stock' ? 'btn-accent' : 'btn-ghost');
  document.getElementById('viewWriteoffsBtn').className = 'btn ' + (view==='writeoffs' ? 'btn-accent' : 'btn-ghost');
  document.getElementById('inventoryStockView').style.display = view==='stock' ? 'block' : 'none';
  document.getElementById('inventoryWriteoffsView').style.display = view==='writeoffs' ? 'block' : 'none';
  if(view==='writeoffs') renderWriteoffsView();
}
function renderWriteoffsView(){
  const wrap = document.getElementById('writeoffsTableWrap');
  const searchInput = document.getElementById('writeoffSearch');
  const reasonSelect = document.getElementById('writeoffReasonFilter');
  const q = (searchInput.value || '').toLowerCase();
  const reasonFilter = reasonSelect.value;

  const filtered = writeOffLog.filter(w =>
    (!q || w.sku.toLowerCase().includes(q) || w.name.toLowerCase().includes(q) || inventory.some(i=>i.sku===w.sku && (i.barcode||'').toLowerCase().includes(q))) &&
    (!reasonFilter || w.reason === reasonFilter)
  );
  const totalQty = filtered.reduce((s,w)=>s+w.qty,0);

  document.getElementById('writeoffStats').innerHTML = `
    <div class="stat"><div class="val">${filtered.length}</div><div class="lbl">Операций списания</div></div>
    <div class="stat"><div class="val" style="color:var(--warn)">${totalQty}</div><div class="lbl">Единиц списано</div></div>
  `;

  wrap.innerHTML = `
    <div class="panel">
      <table class="card-table">
        <thead><tr><th>Дата и время</th><th>Артикул</th><th>Товар</th><th>Кол-во</th><th>Причина</th><th>Сотрудник</th></tr></thead>
        <tbody>
          ${filtered.length ? filtered.slice().reverse().map(w=>`
            <tr>
              <td data-label="Дата и время" class="mono" style="font-size:12px;color:var(--ink-soft)">${w.time}</td>
              <td data-label="Артикул" class="mono">${w.sku}</td>
              <td data-label="Товар">${w.name}</td>
              <td data-label="Кол-во" style="color:var(--warn);font-weight:600">−${w.qty} шт</td>
              <td data-label="Причина">${w.reason}</td>
              <td data-label="Сотрудник" style="font-size:12px;color:var(--ink-soft)">${escapeHtml(w.employeeName||'—')}</td>
            </tr>
          `).join('') : `<tr><td colspan="6" class="empty">Списаний не найдено</td></tr>`}
        </tbody>
      </table>
    </div>
  `;
}
document.getElementById('writeoffSearch').addEventListener('input', renderWriteoffsView);
document.getElementById('writeoffReasonFilter').addEventListener('change', renderWriteoffsView);

function itemKey(item){
  return item.sku + '~~' + (item.client||'') + '~~' + (item.size||'') + '~~' + (item.warehouseId||'MAIN');
}
function parseItemKey(key){
  const parts = key.split('~~');
  return {sku:parts[0], client:parts[1], size:parts[2], warehouseId:parts[3]||'MAIN'};
}
let invPage = 1;
let invPageSize = parseInt(localStorage.getItem('sklad42_inv_page_size')) || 50;
function resetInventoryPageAndRender(){ invPage = 1; renderInventory(); }
function goInvPage(delta){ invPage += delta; renderInventory(); }
function changeInvPageSize(val){
  invPageSize = parseInt(val) || 50;
  try{ localStorage.setItem('sklad42_inv_page_size', invPageSize); }catch(e){}
  invPage = 1;
  renderInventory();
}
// Резерв распределяется по строкам остатков, сначала по основному складу.
function buildReserveMap(){
  const wb = new Map(), oz = new Map();
  const rows = inventory.filter(i=>(i.warehouseId||'MAIN')!=='BRAK').sort((a,b)=>
    Number((b.warehouseId||'MAIN')==='MAIN')-Number((a.warehouseId||'MAIN')==='MAIN') ||
    (a.warehouseId||'MAIN').localeCompare(b.warehouseId||'MAIN') || (a.size||'').localeCompare(b.size||''));
  const allocate = (group, qty, map)=>{
    for(const [index, item] of group.entries()){
      const key = itemKey(item);
      const free = availableInventoryRow(item,{wb,oz});
      const take = index===group.length-1 ? qty : Math.min(qty,free);
      if(!take) continue;
      map.set(key,(map.get(key)||0)+take);
      qty -= take;
      if(item.isKit && item.kitMode!=='assembled'){
        for(const part of getKitComponents(item)){
          const component = findInventoryItem(part.componentSku,item.client,part.componentSize,item.warehouseId);
          if(component){
            const componentKey = itemKey(component);
            map.set(componentKey,(map.get(componentKey)||0)+take*part.qtyNeeded);
          }
        }
      }
      if(!qty) break;
    }
  };
  const sameProduct = (a,b)=>a.client===b.client && a.sku===b.sku && (a.size||'')===(b.size||'');
  for(const order of fbsOrders){
    if(order.supplierStatus!=='new' || order.stockDeducted || ['canceled','canceled_by_client','declined_by_client'].includes(order.wbStatus) || !order.barcode) continue;
    const code = normalizeInventoryBarcode(order.barcode);
    const match = rows.find(i=>i.client===order.clientName && normalizeInventoryBarcode(i.barcode)===code)
      || inventoryBarcodes.find(i=>i.clientName===order.clientName && normalizeInventoryBarcode(i.barcode)===code);
    if(match) allocate(rows.filter(i=>sameProduct(i,{...match,client:order.clientName})),1,wb);
  }
  for(const order of ozonOrders){
    if(order.status!=='awaiting_packaging' || !order.article) continue;
    const link = typeof ozonLinkFor==='function' ? ozonLinkFor(order.clientName,order.article) : null;
    const match = rows.find(i=>i.client===order.clientName && i.sku===(link?.invSku||order.article) &&
      (!link?.invSku || (i.size||'')===(link.invSize||'')));
    if(match) allocate(rows.filter(i=>sameProduct(i,match)),order.qty||1,oz);
  }
  return {wb, oz};
}
function availableInventoryRow(item,map){
  const unreserved = row=>{
    const key = itemKey(row);
    return Math.max(0, row.qty-(map.wb.get(key)||0)-(map.oz.get(key)||0));
  };
  if(!item.isKit || item.kitMode==='assembled') return unreserved(item);
  const quantities = new Map();
  for(const part of getKitComponents(item)){
    if(part.qtyNeeded<=0) return 0;
    const component = findInventoryItem(part.componentSku,item.client,part.componentSize,item.warehouseId);
    if(!component || component.isKit && component.kitMode!=='assembled') return 0;
    quantities.set(component,(quantities.get(component)||0)+part.qtyNeeded);
  }
  return quantities.size ? Math.min(...Array.from(quantities,([row,qty])=>Math.floor(unreserved(row)/qty))) : 0;
}
function reserveHtml(item, map){
  if(item.warehouseId==='BRAK') return '';
  const key = itemKey(item);
  const wb = map.wb.get(key)||0, oz = map.oz.get(key)||0;
  const free = availableInventoryRow(item,map);
  return `<div style="font-size:11px;margin-top:2px;color:var(--oz,#7a5af8)">В резерве: ${wb+oz} · доступно: ${free}</div>`;
}
let invDuplicatesOnly = false;
function inventoryDuplicateKey(item){
  const norm = v=>String(v||'').trim().toLowerCase().replace(/ё/g,'е').replace(/\s+/g,' ');
  const size = norm(item.size);
  return JSON.stringify([item.client,item.warehouseId||'MAIN',size==='0'?'':size]);
}
function findInventoryDuplicateGroups(items){
  const buckets = new Map(), matches = new Map();
  for(const item of items){
    if(!item.client || item.isKit || (item.warehouseId||'MAIN')==='BRAK') continue;
    const bucket = inventoryDuplicateKey(item);
    if(!buckets.has(bucket)) buckets.set(bucket,[]);
    buckets.get(bucket).push(item);
  }
  const norm = v=>String(v||'').trim().toLowerCase().replace(/ё/g,'е').replace(/\s+/g,' ');
  for(const bucket of buckets.values()){
    for(let i=0;i<bucket.length;i++) for(let j=i+1;j<bucket.length;j++){
      const a=bucket[i], b=bucket[j];
      if(norm(a.color)&&norm(b.color)&&norm(a.color)!==norm(b.color)) continue;
      const sameSku=norm(a.sku)&&norm(a.sku)===norm(b.sku);
      const sameName=norm(a.name)&&norm(a.name)===norm(b.name);
      const sameCode=a.barcode&&b.barcode&&normalizeInventoryBarcode(a.barcode)===normalizeInventoryBarcode(b.barcode);
      if(!sameSku&&!sameName&&!sameCode) continue;
      for(const [x,y] of [[a,b],[b,a]]){
        const k=itemKey(x);
        if(!matches.has(k)) matches.set(k,[]);
        matches.get(k).push(y);
      }
    }
  }
  return matches;
}
function toggleInventoryDuplicates(){
  invDuplicatesOnly=!invDuplicatesOnly;
  resetInventoryPageAndRender();
}

let inventoryMergeBusy=false;
function openInventoryMerge(key){
  if(clientViewMode || inventoryMergeBusy) return;
  const a=inventory.find(i=>itemKey(i)===key);
  const others=findInventoryDuplicateGroups(inventory).get(key)||[];
  if(!a||!others.length){toast('Похожие карточки не найдены');return;}
  document.getElementById('inventoryMergeDialog')?.remove();
  const dlg=document.createElement('dialog');
  dlg.id='inventoryMergeDialog';
  dlg.style.cssText='max-width:min(540px,95vw);width:100%;padding:20px;border:1px solid var(--line);border-radius:12px;background:var(--bg);color:var(--ink)';
  dlg.innerHTML=`<h3>Объединение товаров</h3><div style="margin:8px 0">Вторая карточка</div><select class="search" id="mergePair" style="width:100%">${others.map((x,j)=>`<option value="${j}">${escapeHtml(x.sku+' · '+x.name+' · '+(x.barcode||'—')+' · '+x.qty+' шт · яч. '+(x.cell||'—'))}</option>`).join('')}</select>
  <div style="margin:8px 0">Какую карточку оставить?</div><select class="search" id="mergeTarget" style="width:100%"></select>
  <div style="margin:8px 0">Итоговый остаток</div><select class="search" id="mergeMode" style="width:100%"><option value="sum">Сложить остатки</option><option value="keep">Оставить остаток основной</option><option value="other">Оставить остаток второй</option><option value="manual">Указать вручную</option></select>
  <input class="search" id="mergeManual" type="number" min="0" step="1" style="display:none;width:100%;margin-top:8px">
  <div style="margin:8px 0">Ячейка хранения</div><select class="search" id="mergeCell" style="width:100%"></select>
  <div id="mergePreview" style="margin:12px 0;white-space:pre-wrap"></div><div style="display:flex;gap:8px"><button class="btn btn-primary" id="mergeSubmit">Объединить</button><button class="btn btn-ghost" id="mergeCancel">Отмена</button></div><div id="mergeError" style="color:var(--warn);margin-top:8px"></div>`;
  document.body.appendChild(dlg);
  const el=id=>dlg.querySelector('#'+id);
  const pair=()=>others[Number(el('mergePair').value)];
  const chosen=()=>el('mergeTarget').value==='a'?[a,pair()]:[pair(),a];
  const qty=()=>{const [t,f]=chosen();return ({sum:t.qty+f.qty,keep:t.qty,other:f.qty,manual:Number(el('mergeManual').value)})[el('mergeMode').value];};
  function preview(){const [t,f]=chosen();const q=qty();el('mergeManual').style.display=el('mergeMode').value==='manual'?'block':'none';el('mergePreview').textContent='Останется: '+t.sku+' — '+t.name+'\nОсновной ШК: '+(t.barcode||'—')+'\nДоп. ШК: '+(f.barcode||'—')+'\nИтого: '+q+' шт.\nКорректировка: '+(q-t.qty-f.qty)+' шт.';}
  function resetPair(){const b=pair();el('mergeTarget').innerHTML=[a,b].map((x,j)=>`<option value="${j?'b':'a'}">${escapeHtml(x.sku+' · '+x.name+' · '+(x.barcode||'—')+' · '+x.qty+' шт')}</option>`).join('');el('mergeTarget').value=b.vendorCode&&!a.vendorCode?'b':'a';el('mergeCell').innerHTML=[...new Set([a.cell??null,b.cell??null])].map(c=>`<option value="${c??''}">${c??'Без ячейки'}</option>`).join('');el('mergeCell').value=String((a.qty>=b.qty?a.cell:b.cell)??'');el('mergeManual').value=a.qty+b.qty;preview();}
  el('mergePair').onchange=resetPair;el('mergeTarget').onchange=preview;el('mergeMode').onchange=preview;el('mergeManual').oninput=preview;
  el('mergeCancel').onclick=()=>{if(!inventoryMergeBusy)dlg.close();};dlg.onclose=()=>dlg.remove();dlg.oncancel=e=>{if(inventoryMergeBusy)e.preventDefault();};
  el('mergeSubmit').onclick=async()=>{
    if(inventoryMergeBusy)return;
    const [t,f]=chosen(),q=qty(),mode=el('mergeMode').value,cell=el('mergeCell').value;
    if(!Number.isSafeInteger(q)||q<0||(mode==='manual'&&!el('mergeManual').value.trim())){el('mergeError').textContent='Укажите целое неотрицательное количество';return;}
    if(!window.confirm('Объединить '+f.sku+' в '+t.sku+'? Итог: '+q+' шт. Корректировка: '+(q-t.qty-f.qty)+' шт.'))return;
    inventoryMergeBusy=true;el('mergeSubmit').disabled=true;el('mergeError').textContent='';
    try{
      const {data,error}=await sb.rpc('merge_inventory_cards',{p_client:t.client,p_warehouse:t.warehouseId||'MAIN',p_target_sku:t.sku,p_target_size:t.size||'',p_source_sku:f.sku,p_source_size:f.size||'',p_target_qty:t.qty,p_source_qty:f.qty,p_mode:mode,p_manual_qty:mode==='manual'?q:null,p_cell:cell===''?null:Number(cell)});
      if(error||!data?.ok)throw new Error(error?.message||'Объединение не подтверждено');
      // Merge is committed; update the visible list immediately without reloading the application.
      const sourceKey=itemKey(f), targetKey=itemKey(t);
      const oldCodes=inventoryBarcodes.filter(b=>b.clientName===f.client&&b.sku===f.sku&&(b.size||'')===(f.size||''));
      const mergedCodes=[...new Set([f.barcode,...oldCodes.map(b=>b.barcode)].filter(Boolean))].filter(b=>b!==t.barcode);
      inventory=inventory.filter(i=>itemKey(i)!==sourceKey).map(i=>itemKey(i)===targetKey?{...i,qty:Number(data.qty),cell:cell===''?null:Number(cell),requiresKiz:!!(t.requiresKiz||f.requiresKiz),dims:t.dims??f.dims,color:t.color||f.color}:i);
      inventoryBarcodes=inventoryBarcodes.filter(b=>!(b.clientName===f.client&&b.sku===f.sku&&(b.size||'')===(f.size||'')));
      for(const barcode of mergedCodes) if(!inventoryBarcodes.some(b=>b.clientName===t.client&&b.barcode===barcode)) inventoryBarcodes.push({barcode,sku:t.sku,clientName:t.client,size:t.size||''});
      dlg.close();
      renderInventory();
      toast('Карточки объединены — '+data.qty+' шт.');
      // Refresh authoritative data before enabling the next merge; keep the current page and filters.
      try{await Promise.all([loadInventory(),loadInventoryBarcodes(),loadMovementLog()]);renderInventory();}
      catch(refreshError){console.error(refreshError);toast('Объединение сохранено. Не удалось обновить данные склада.');}
    }catch(e){el('mergeError').textContent=e.message||String(e);}
    finally{inventoryMergeBusy=false;el('mergeSubmit').disabled=false;}
  };
  resetPair();dlg.showModal();
}
// Общая выборка для таблицы и Excel: пагинация применяется только при отображении.
function filteredInventoryRows(q, clientFilter, cellFilter, warehouseFilter, readOnly, duplicateMatches){
  return inventory.filter(i =>
    (!invDuplicatesOnly || readOnly || duplicateMatches.has(itemKey(i))) &&
    (i.name.toLowerCase().includes(q) || i.sku.toLowerCase().includes(q) || (i.barcode||'').toLowerCase().includes(q)) &&
    (readOnly ? i.client === clientViewMode.name : (!clientFilter || i.client === clientFilter)) &&
    (!cellFilter || String(i.cell)===cellFilter) &&
    (!warehouseFilter || (i.warehouseId||'MAIN')===warehouseFilter)
  ).sort((a,b)=>{
    if(a.sku !== b.sku) return a.sku < b.sku ? -1 : 1;
    return (a.size||'').localeCompare(b.size||'');
  }).sort((a,b)=>{
    if(!a.cell && !b.cell) return 0;
    if(!a.cell) return 1;
    if(!b.cell) return -1;
    return a.cell - b.cell;
  });
}

function exportInventoryExcel(){
  if(clientViewMode || !hasPermission('inventory')) return;
  if(typeof XLSX === 'undefined'){
    toast('Excel пока не загрузился. Обновите страницу и повторите.');
    return;
  }
  const clientFilter = document.getElementById('invClientFilter').value;
  const cellFilter = document.getElementById('invCellFilter').value;
  const warehouseFilter = hasFullWarehouseAccess()
    ? document.getElementById('invWarehouseFilter').value : myWarehouseId();
  const q = (document.getElementById('invSearch').value || '').toLowerCase();
  const duplicates = invDuplicatesOnly
    ? findInventoryDuplicateGroups(inventory.filter(i=>(!warehouseFilter || (i.warehouseId||'MAIN')===warehouseFilter) && (!clientFilter || i.client===clientFilter)))
    : new Map();
  const rows = filteredInventoryRows(q, clientFilter, cellFilter, warehouseFilter, false, duplicates);
  if(!rows.length){ toast('Нет остатков для выгрузки по выбранным фильтрам'); return; }
  try{
    const reserveMap = buildReserveMap();
    const num = value => Number(value)||0;
    const str = value => String(value??'');
    const data = [['Клиент','Артикул','Товар','Размер','Цвет','Штрихкод','Склад','Ячейка','Тип товара','Фактический остаток, шт','Карантин, шт','Без карантина, шт','В резерве WB, шт','В резерве Ozon, шт','Доступно к сборке, шт']];
    for(const i of rows){
      const virtual = i.isKit && i.kitMode!=='assembled';
      const brak = (i.warehouseId||'MAIN')==='BRAK';
      const key = itemKey(i);
      data.push([
        str(i.client),str(i.sku),str(i.name),str(i.size),str(i.color),str(i.barcode),
        str(warehouseName(i.warehouseId||'MAIN')),str(i.cell),
        virtual?'Виртуальный набор':i.isKit?'Собранный набор':'Товар',
        virtual?0:num(i.qty)+num(i.heldQty),virtual?0:num(i.heldQty),virtual?0:num(i.qty),
        brak?0:num(reserveMap.wb.get(key)),brak?0:num(reserveMap.oz.get(key)),
        brak?0:availableInventoryRow(i,reserveMap)
      ]);
    }
    const sheet = XLSX.utils.aoa_to_sheet(data);
    sheet['!cols'] = [26,22,44,15,14,22,23,12,23,24,17,22,22,23,25].map(wch=>({wch}));
    sheet['!autofilter'] = {ref:sheet['!ref']};
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book,sheet,'Остатки');
    const date = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(new Date());
    const client = (clientFilter||'Все клиенты').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,100);
    XLSX.writeFile(book,'Остатки — '+client+' — '+date+'.xlsx');
    toast('Excel сформирован: '+rows.length+' поз.');
  }catch(error){
    console.error('Inventory Excel export',error);
    toast('Не удалось сформировать Excel. Повторите выгрузку.');
  }
}

function renderInventory(){
  const q = (document.getElementById('invSearch').value || '').toLowerCase();
  const pageSizeSelect = document.getElementById('invPageSize');
  if(pageSizeSelect) pageSizeSelect.value = String(invPageSize);
  const clientFilter = document.getElementById('invClientFilter').value;
  const cellFilter = document.getElementById('invCellFilter').value;
  const warehouseFilter = hasFullWarehouseAccess()
    ? (document.getElementById('invWarehouseFilter') ? document.getElementById('invWarehouseFilter').value : '')
    : myWarehouseId();
  const body = document.getElementById('invBody');
  const readOnly = !!clientViewMode;
  const exportBtn = document.getElementById('invExportExcel');
  if(exportBtn) exportBtn.style.display = readOnly || !hasPermission('inventory') ? 'none' : '';

  const clientNames = [...new Set(inventory.map(i=>i.client).filter(Boolean))].sort();
  const filterSelect = document.getElementById('invClientFilter');
  const prevValue = filterSelect.value;
  filterSelect.innerHTML = `<option value="">Все клиенты</option>` + clientNames.map(c=>`<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  filterSelect.value = clientNames.includes(prevValue) ? prevValue : '';

  const cellNumbers = [...new Set(inventory.map(i=>i.cell).filter(Boolean))].sort((a,b)=>a-b);
  const cellSelect = document.getElementById('invCellFilter');
  const prevCellValue = cellSelect.value;
  cellSelect.innerHTML = `<option value="">Все ячейки</option>` + cellNumbers.map(c=>`<option value="${c}">Ячейка ${c}</option>`).join('');
  cellSelect.value = cellNumbers.map(String).includes(prevCellValue) ? prevCellValue : '';

  const warehouseSelect = document.getElementById('invWarehouseFilter');
  if(warehouseSelect){
    if(!hasFullWarehouseAccess()){
      warehouseSelect.innerHTML = `<option value="${myWarehouseId()}">${escapeHtml(warehouseName(myWarehouseId()))}</option>`;
      warehouseSelect.value = myWarehouseId();
      warehouseSelect.disabled = true;
    } else {
      const prevWh = warehouseSelect.value;
      warehouseSelect.innerHTML = `<option value="">Все склады</option>` + warehouses.map(w=>`<option value="${w.id}">${escapeHtml(w.name)}</option>`).join('');
      warehouseSelect.value = warehouses.some(w=>w.id===prevWh) ? prevWh : '';
    }
  }

  const duplicateMatches = readOnly ? new Map() : findInventoryDuplicateGroups(inventory.filter(i=>(!warehouseFilter || (i.warehouseId||'MAIN')===warehouseFilter) && (!clientFilter || i.client===clientFilter)));
  const rows = filteredInventoryRows(q, clientFilter, cellFilter, warehouseFilter, readOnly, duplicateMatches);

  const totalItems = rows.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / invPageSize));
  if(invPage > totalPages) invPage = totalPages;
  if(invPage < 1) invPage = 1;
  const pageRows = rows.slice((invPage-1)*invPageSize, invPage*invPageSize);

  const reserveMap = readOnly ? null : buildReserveMap();
  const splitModeClients = new Set(clients.filter(c=>c.stockAllocationMode==='split').map(c=>c.name));

  body.innerHTML = pageRows.map(i => {
    const key = itemKey(i);
    if(!readOnly && editingSku === key){
      return `<tr>
        <td class="mono" style="vertical-align:top;padding-top:14px">${i.sku}</td>
        <td colspan="6" style="max-width:1px">
          <div style="max-width:640px">
          <div style="margin-bottom:8px">
            <input class="search" style="width:100%" id="editName-${escapeHtml(key)}" value="${escapeHtml(i.name)}" placeholder="Название">
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
            <input class="search" style="width:100px" id="editSize-${escapeHtml(key)}" value="${escapeHtml(i.size||'')}" placeholder="Размер">
            <input class="search" style="width:130px" id="editColor-${escapeHtml(key)}" value="${escapeHtml(i.color||'')}" placeholder="Цвет">
            <input class="search mono" style="width:160px" id="editBarcode-${escapeHtml(key)}" value="${escapeHtml(i.barcode||'')}" placeholder="Штрихкод" autocomplete="off">
            <input class="search" style="flex:1;min-width:140px" id="editClient-${escapeHtml(key)}" value="${escapeHtml(i.client||'')}" placeholder="Клиент">
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
            <div style="flex:1;min-width:160px"><div style="font-size:11px;color:var(--ink-faint);margin-bottom:2px">Склад</div>
              <select class="search" id="editWarehouse-${escapeHtml(key)}" style="width:100%">
                ${warehouses.map(w=>`<option value="${w.id}" ${(i.warehouseId||'MAIN')===w.id?'selected':''}>${escapeHtml(w.name)}</option>`).join('')}
              </select>
            </div>
            <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--ink-soft);cursor:pointer;align-self:flex-end;padding-bottom:8px;flex-wrap:wrap">
              <input type="checkbox" id="editRequiresKiz-${escapeHtml(key)}" ${i.requiresKiz?'checked':''}>
              Требует КИЗ (Честный Знак)
            </label>
            <a href="https://xn--80ajghhoc2aj1c8b.xn--p1ai/business/projects/" target="_blank" rel="noopener" style="font-size:11px;color:var(--accent);align-self:flex-end;padding-bottom:10px;white-space:nowrap">проверить категорию →</a>
          </div>
          <div style="margin-bottom:8px">
            <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--ink-soft);cursor:pointer;flex-wrap:wrap">
              <input type="checkbox" id="editIsKit-${escapeHtml(key)}" ${i.isKit?'checked':''} onchange="toggleKitEditor('${escapeHtml(key)}')">
              🧩 Это набор/комплект
            </label>
            <div id="kitEditor-${escapeHtml(key)}" style="display:${i.isKit?'block':'none'};margin-top:8px;padding:12px;background:var(--bg);border-radius:8px">
              <div style="display:flex;gap:16px;margin-bottom:10px;flex-wrap:wrap">
                <label style="display:flex;align-items:center;gap:4px;font-size:12px;flex-wrap:wrap">
                  <input type="radio" name="kitMode-${escapeHtml(key)}" value="virtual" ${i.kitMode!=='assembled'?'checked':''}> Виртуальный (считать по составляющим)
                </label>
                <label style="display:flex;align-items:center;gap:4px;font-size:12px;flex-wrap:wrap">
                  <input type="radio" name="kitMode-${escapeHtml(key)}" value="assembled" ${i.kitMode==='assembled'?'checked':''}> Собран заранее (свой остаток)
                </label>
              </div>
              <div style="font-size:11px;color:var(--ink-faint);margin-bottom:6px">Состав набора:</div>
              <div id="kitComponentsList-${escapeHtml(key)}" style="margin-bottom:8px">
                ${getKitComponents(i).map(c=>{
                  const compItem = findInventoryItem(c.componentSku, i.client, c.componentSize, i.warehouseId);
                  return `<div class="kit-component-row" data-sku="${escapeHtml(c.componentSku)}" data-size="${escapeHtml(c.componentSize||'')}" style="display:flex;gap:8px;align-items:center;margin-bottom:4px;flex-wrap:wrap">
                    <span style="flex:1;font-size:12px">${escapeHtml(kitComponentLabel(c.componentSku, compItem?.name, c.componentSize))}</span>
                    <input class="search mono kit-comp-qty" type="number" min="0.01" step="0.01" value="${c.qtyNeeded}" style="width:70px">
                    <span style="font-size:11px;color:var(--ink-faint)">шт/набор</span>
                    <button class="btn btn-ghost" style="padding:2px 8px" onclick="this.parentElement.remove()">✕</button>
                  </div>`;
                }).join('')}
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <input class="search" type="search" aria-label="Поиск компонента" placeholder="Артикул или название" autocomplete="off" style="flex:1 1 180px;font-size:12px"
                  oninput="filterKitComponentOptions('${escapeHtml(key)}', this.value)"
                  onkeydown="if(event.key==='Enter' && !event.isComposing){event.preventDefault();addKitComponentFromSelect('${escapeHtml(key)}','${escapeHtml(i.client||'')}','${escapeHtml(i.warehouseId||'MAIN')}');}">
                <select class="search" id="kitAddComponentSelect-${escapeHtml(key)}" aria-label="Компонент комплекта" style="flex:2 1 250px;min-width:0;font-size:12px">
                  <option value="">— добавить составляющую —</option>
                  ${inventory.filter(x=>x.client===i.client && (x.warehouseId||'MAIN')===(i.warehouseId||'MAIN') && !(x.sku===i.sku && (x.size||'')===(i.size||'')) && !x.isKit).map(x=>`<option value="${escapeHtml(x.sku+'~~'+(x.size||''))}">${escapeHtml(kitComponentLabel(x.sku, x.name, x.size))}</option>`).join('')}
                </select>
                <button class="btn btn-ghost" onclick="addKitComponentFromSelect('${escapeHtml(key)}','${escapeHtml(i.client||'')}','${escapeHtml(i.warehouseId||'MAIN')}')">+ Добавить</button>
              </div>
              <p style="font-size:11px;color:var(--ink-faint);margin-top:8px">Виртуальный набор — остаток считается сам по тому, что реально есть в составляющих (поле «Кол-во» ниже станет нередактируемым). Собранный заранее — обычный товар со своим остатком, состав только для справки.</p>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
            <div><div style="font-size:11px;color:var(--ink-faint);margin-bottom:2px">Кол-во без карантина</div><input class="search" type="number" min="0" style="width:90px" id="editQty-${escapeHtml(key)}" value="${i.isKit && i.kitMode!=='assembled' ? computeKitAvailability(i).available : i.qty}" ${i.isKit && i.kitMode!=='assembled' ? 'disabled title="Виртуальный набор — считается по составляющим"' : ''}></div>
            <div><div style="font-size:11px;color:var(--ink-faint);margin-bottom:2px">Ячейка</div><input class="search mono" type="number" min="1" style="width:90px" id="editCell-${escapeHtml(key)}" value="${i.cell||''}"></div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px;flex-wrap:wrap">
            <span style="font-size:12px;color:var(--ink-soft);white-space:nowrap">Габариты, см:</span>
            <input class="search mono" type="number" min="0" step="0.1" style="width:64px" id="editDimsL-${escapeHtml(key)}" value="${i.dims&&i.dims.l||''}" placeholder="Д">
            <span style="color:var(--ink-faint)">×</span>
            <input class="search mono" type="number" min="0" step="0.1" style="width:64px" id="editDimsW-${escapeHtml(key)}" value="${i.dims&&i.dims.w||''}" placeholder="Ш">
            <span style="color:var(--ink-faint)">×</span>
            <input class="search mono" type="number" min="0" step="0.1" style="width:64px" id="editDimsH-${escapeHtml(key)}" value="${i.dims&&i.dims.h||''}" placeholder="В">
            <span style="font-size:11px;color:var(--ink-faint)">нужно для расчёта хранения</span>
          </div>
          <div style="display:flex;gap:8px;align-items:center;margin-bottom:12px;flex-wrap:wrap">
            <span style="font-size:12px;color:var(--ink-soft);white-space:nowrap">Доп. штрихкоды:</span>
            ${inventoryBarcodes.filter(b=>b.sku===i.sku && (b.clientName||'')===(i.client||'') && (b.size||'')===(i.size||'')).map(b=>`
              <span class="mono" style="font-size:12px;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:3px 8px;display:inline-flex;align-items:center;gap:6px">${escapeHtml(b.barcode)}<span class="inv-act" style="cursor:pointer;color:var(--warn);font-weight:700" data-act="removeExtraBarcode" data-key="${escapeHtml(key)}" data-barcode="${escapeHtml(b.barcode)}">✕</span></span>
            `).join('') || '<span style="font-size:12px;color:var(--ink-faint)">пока нет</span>'}
            <input class="search mono" style="width:150px" id="newExtraBarcode-${escapeHtml(key)}" placeholder="ещё один ШК" autocomplete="off">
            <button class="btn btn-ghost inv-act" style="padding:5px 10px" data-act="addExtraBarcode" data-key="${escapeHtml(key)}">+ Добавить</button>
          </div>
          <div style="display:flex;justify-content:flex-start;gap:8px;padding-top:8px;border-top:1px solid var(--line);flex-wrap:wrap">
            <button class="btn btn-primary inv-act" style="padding:6px 14px" data-act="saveEdit" data-key="${escapeHtml(key)}">Сохранить</button>
            <button class="btn btn-ghost" style="padding:6px 14px" onclick="cancelEdit()">Отмена</button>
          </div>
          </div>
        </td>
      </tr>`;
    }
    if(!readOnly && writeOffSku === key){
      return `<tr>
        <td class="mono">${i.sku}</td>
        <td colspan="5">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <span style="font-size:13px;color:var(--ink-soft)">Списать</span>
            <input class="search" type="number" min="1" max="${i.qty}" value="1" id="woQty-${escapeHtml(key)}" style="width:70px;padding:6px 10px">
            <span style="font-size:13px;color:var(--ink-soft)">шт из ${i.qty}, причина:</span>
            <select class="search" id="woReason-${escapeHtml(key)}" style="width:170px;padding:6px 10px">
              <option>Брак</option>
              <option>Порча при хранении</option>
              <option>Утеря</option>
              <option>Пересортица</option>
              <option>Другое</option>
            </select>
          </div>
        </td>
        <td style="text-align:right;white-space:nowrap">
          <button class="btn btn-accent inv-act" style="padding:5px 10px" data-act="confirmWriteOff" data-key="${escapeHtml(key)}">Списать</button>
          <button class="btn btn-ghost" style="padding:5px 10px" onclick="cancelWriteOff()">Отмена</button>
        </td>
      </tr>`;
    }
    if(!readOnly && allocatingSku === key){
      return `<tr>
        <td class="mono">${i.sku}</td>
        <td colspan="5">
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
            <span style="font-size:13px;color:var(--ink-soft)">Без карантина: ${i.qty} шт ·</span>
            <span style="font-size:12px">WB:</span>
            <input class="search mono" type="number" min="0" value="${i.wbAllocatedQty||0}" id="allocWb-${escapeHtml(key)}" style="width:70px;padding:6px 10px">
            <span style="font-size:12px">Ozon:</span>
            <input class="search mono" type="number" min="0" value="${i.ozonAllocatedQty||0}" id="allocOzon-${escapeHtml(key)}" style="width:70px;padding:6px 10px">
            <span style="font-size:12px">Резерв (не показывать нигде):</span>
            <input class="search mono" type="number" min="0" value="${i.safetyBuffer||0}" id="allocBuffer-${escapeHtml(key)}" style="width:70px;padding:6px 10px">
          </div>
        </td>
        <td style="text-align:right;white-space:nowrap">
          <button class="btn btn-accent inv-act" style="padding:5px 10px" data-act="saveAllocate" data-key="${escapeHtml(key)}">Сохранить</button>
          <button class="btn btn-ghost" style="padding:5px 10px" onclick="cancelAllocate()">Отмена</button>
        </td>
      </tr>`;
    }
    if(!readOnly && deletingSku === key){
      return `<tr>
        <td class="mono">${i.sku}</td>
        <td colspan="6">
          <div style="display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap">
            <span style="font-size:13px;color:var(--warn)">Удалить «${escapeHtml(i.name)}»${i.size?` (размер ${escapeHtml(i.size)})`:''} из остатков без возможности восстановить?</span>
            <div style="white-space:nowrap">
              <button class="btn btn-accent inv-act" style="padding:5px 10px" data-act="confirmDelete" data-key="${escapeHtml(key)}">Да, удалить</button>
              <button class="btn btn-ghost" style="padding:5px 10px" onclick="cancelDelete()">Отмена</button>
            </div>
          </div>
        </td>
      </tr>`;
    }
    let rowsHtml = `<tr>
      <td class="mono" data-label="Артикул">${i.sku}</td>
      <td data-label="Товар">${i.name}${duplicateMatches.has(key)?`<div style="font-size:11px;color:var(--warn);margin-top:4px">Возможный дубль: ${duplicateMatches.get(key).map(x=>escapeHtml(x.sku+' · '+(x.barcode||'без ШК')+' · '+x.qty+' шт · яч. '+(x.cell||'—'))).join('<br>')}<br><button class="btn btn-ghost" data-merge-key="${escapeHtml(key)}" onclick="openInventoryMerge(this.dataset.mergeKey)">Объединить</button></div>`:''}</td>
      <td data-label="Размер">${i.size||'—'}</td>
      <td class="mono" data-label="Штрихкод">${i.barcode||'—'}${i.barcode?`<div style="color:var(--ink-faint);font-size:11px">яч. ${i.cell||'—'}</div>`:''}</td>
      <td data-label="Клиент">${i.client||'—'}</td>
      <td data-label="Склад">${escapeHtml(warehouseName(i.warehouseId))}</td>
      <td data-label="Остаток" class="${(i.isKit&&i.kitMode!=='assembled'?computeKitAvailability(i).available:i.qty)<=3?'qty-low':''}">${
        i.isKit && i.kitMode!=='assembled'
          ? (()=>{ const av=computeKitAvailability(i); return `${av.available} шт <span style="font-size:10px;color:var(--accent)">🧩 виртуальный</span>${av.bottleneck?`<div style="color:var(--ink-faint);font-size:10px">лимит: ${escapeHtml(av.bottleneck.name)} (${av.bottleneck.have} шт)</div>`:''}`; })()
          : `${i.heldQty?`<strong>Фактически ${physicalQty(i)} шт</strong><div style="color:#a34809;font-size:13px;font-weight:700">Карантин ${i.heldQty} шт</div><div>${reserveMap?'Без карантина':'Допущено к продаже'} ${i.qty} шт</div>`:i.qty+' шт'}${i.isKit?' <span style="font-size:10px;color:var(--accent)">🧩 собран</span>':''}${i.dims&&i.dims.l&&i.dims.w&&i.dims.h ? `<span style="color:var(--ink-faint);font-size:11px"> · ${((i.dims.l*i.dims.w*i.dims.h/1000)*physicalQty(i)).toFixed(1)} л</span>` : ''}`
      }${reserveMap ? reserveHtml(i, reserveMap) : ''}${splitModeClients.has(i.client) ? `
        <div style="font-size:11px;color:var(--ink-faint);margin-top:2px">
          WB: ${i.wbAllocatedQty||0} · Ozon: ${i.ozonAllocatedQty||0}${(i.wbAllocatedQty||0)+(i.ozonAllocatedQty||0)<i.qty ? ` · <span title="Физически лежит на складе, но пока не выделено ни под одну площадку — не видно ни на WB, ни на Ozon, пока не распределите">в запасе: ${i.qty-(i.wbAllocatedQty||0)-(i.ozonAllocatedQty||0)}</span>` : ''}${i.safetyBuffer?` · <span title="Всегда придерживается про запас, не показывается ни на одной площадке — защита на случай, если синхронизация не успеет">резерв: ${i.safetyBuffer}</span>`:''}
          ${!readOnly ? `<span class="inv-act" style="cursor:pointer;color:var(--accent)" data-act="openAllocate" data-key="${escapeHtml(key)}"> · распределить</span>` : ''}
        </div>
      ` : ''}</td>
      <td style="text-align:right;white-space:nowrap">
        ${readOnly ? `
        <button class="btn btn-ghost inv-act" style="padding:5px 10px" data-act="openHistory" data-key="${escapeHtml(key)}">История</button>
        ` : `
        <button class="btn btn-ghost inv-act" style="padding:5px 10px" data-act="adjustQty" data-key="${escapeHtml(key)}" data-delta="-1">−</button>
        <button class="btn btn-ghost inv-act" style="padding:5px 10px" data-act="adjustQty" data-key="${escapeHtml(key)}" data-delta="1">+</button>
        <button class="btn btn-ghost inv-act" style="padding:5px 10px" data-act="openAllocate" data-key="${escapeHtml(key)}" title="Сколько товара показывать на Wildberries и на Ozon">WB / Ozon</button>
        <button class="btn btn-ghost inv-act" style="padding:5px 10px" data-act="startEdit" data-key="${escapeHtml(key)}">Изменить</button>
        <button class="btn btn-ghost inv-act" style="padding:5px 10px" data-act="openHistory" data-key="${escapeHtml(key)}">История</button>
        <button class="btn btn-ghost inv-act" style="padding:5px 10px;color:var(--warn)" data-act="openWriteOff" data-key="${escapeHtml(key)}">Списать</button>
        <button class="btn btn-ghost inv-act" style="padding:5px 10px;color:var(--warn)" data-act="openDelete" data-key="${escapeHtml(key)}">Удалить</button>
        `}
      </td>
    </tr>`;
    if(historySku === key){
      const moves = movementLog.filter(m=>m.sku===i.sku && (m.client||'')===(i.client||'') && (m.size||'')===(i.size||'')).slice().reverse().slice(0,20);
      rowsHtml += `<tr>
        <td colspan="7" style="padding:0">
          <div style="padding:14px 18px;background:var(--bg);border-top:1px solid var(--line)">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
              <div class="eyebrow">История движения — ${i.sku}${i.size?` (${i.size})`:''}</div>
              <button class="btn btn-ghost" style="padding:4px 10px" onclick="closeHistory()">Свернуть ▲</button>
            </div>
            ${moves.length ? moves.map(m=>`
              <div class="pick-row" style="background:transparent">
                <div><div class="sku-name" style="font-size:13px">${m.type}</div><div class="sku-code mono">${m.time}${m.employeeName?` · ${escapeHtml(m.employeeName)}`:''}</div></div>
                <div class="qty-need" style="color:${m.delta>=0?'var(--ok)':'var(--warn)'};font-weight:600">${m.delta>=0?'+':''}${m.delta} шт</div>
              </div>
            `).join('') : `<p style="font-size:13px;color:var(--ink-faint);margin:0">Движений пока не было</p>`}
          </div>
        </td>
      </tr>`;
    }
    return rowsHtml;
  }).join('') || `<tr><td colspan="7" class="empty">Ничего не найдено</td></tr>`;

  const statSource = (readOnly || clientFilter) ? rows : inventory;
  const total = statSource.reduce((s,i)=>s+physicalQty(i),0);
  const holdBox=document.getElementById('holdDetails');
  if(holdBox){
    const held=statSource.filter(i=>!warehouseFilter||i.warehouseId===warehouseFilter).reduce((a,i)=>a+(i.heldQty||0),0);
    holdBox.querySelector('summary').textContent='Карантин · '+held+' шт · Партии и история';
    const scope=JSON.stringify([clientViewMode?.id,currentUser?.id,clientFilter,warehouseFilter]);
    if(holdBox.dataset.scope!==scope){holdBox.dataset.scope=scope;holdGroups=[];holdGeneration++;document.getElementById('holdBody').textContent='';if(holdBox.open)loadHoldPanel()}
  }
  const low = statSource.filter(i=>i.qty<=3).length;
  document.getElementById('invStats').innerHTML = `
    <div class="stat"><div class="val">${statSource.length}</div><div class="lbl">Позиций на складе</div></div>
    ${!readOnly? `<div class="stat"><div class="val" style="color:var(--warn)">${duplicateMatches.size}</div><div class="lbl">Возможных дублей</div><button class="btn btn-ghost" onclick="toggleInventoryDuplicates()">${invDuplicatesOnly?'Показать все':'Показать похожие'}</button></div>`:''}
    <div class="stat"><div class="val">${total}</div><div class="lbl">Единиц товара всего</div></div>
    <div class="stat"><div class="val" style="color:${low?'var(--warn)':'var(--ink)'}">${low}</div><div class="lbl">Позиций заканчивается</div></div>
  `;

  const paginationEl = document.getElementById('invPagination');
  if(paginationEl){
    if(!totalItems){
      paginationEl.innerHTML = '';
    } else {
      const from = (invPage-1)*invPageSize + 1;
      const to = Math.min(invPage*invPageSize, totalItems);
      paginationEl.innerHTML = `
        <span style="font-size:13px;color:var(--ink-soft)">Показано ${from}–${to} из ${totalItems}</span>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <button class="btn btn-ghost" style="padding:5px 12px" onclick="goInvPage(-1)" ${invPage<=1?'disabled':''}>← Назад</button>
          <span style="font-size:13px;color:var(--ink-soft);white-space:nowrap">Стр. ${invPage} из ${totalPages}</span>
          <button class="btn btn-ghost" style="padding:5px 12px" onclick="goInvPage(1)" ${invPage>=totalPages?'disabled':''}>Вперёд →</button>
        </div>
      `;
    }
  }
}
function adjustQty(key, delta){
  const {sku, client, size, warehouseId} = parseItemKey(key);
  const item = findInventoryItem(sku, client, size, warehouseId);
  if(!item) return;
  const actualDelta = Math.max(0, item.qty + delta) - item.qty;
  item.qty = Math.max(0, item.qty + delta);
  if(actualDelta!==0) logMovement(sku, item.name, actualDelta, 'Ручная корректировка', item.client, item.size, item.warehouseId||'MAIN');
  renderInventory();
  const cl = clients.find(c=>c.name===item.client);
  if(cl && actualDelta!==0) recordStorageSnapshot(cl);
}
function startEdit(key){ editingSku = key; writeOffSku = null; deletingSku = null; historySku = null; renderInventory(); }
function cancelEdit(){ editingSku = null; renderInventory(); }
async function saveEdit(key){
  const {sku, client, size, warehouseId} = parseItemKey(key);
  const item = findInventoryItem(sku, client, size, warehouseId);
  const name = document.getElementById('editName-'+key).value.trim();
  const newSize = document.getElementById('editSize-'+key).value.trim();
  const barcode = document.getElementById('editBarcode-'+key).value.trim();
  const newClient = document.getElementById('editClient-'+key).value.trim();
  const newWarehouseId = document.getElementById('editWarehouse-'+key).value;
  const requiresKiz = document.getElementById('editRequiresKiz-'+key).checked;
  const color = document.getElementById('editColor-'+key).value.trim();
  const isKit = document.getElementById('editIsKit-'+key).checked;
  const kitModeRadio = Array.from(document.getElementsByName('kitMode-'+key)).find(r=>r.checked);
  const kitMode = kitModeRadio ? kitModeRadio.value : 'virtual';
  const qty = Math.max(0, parseInt(document.getElementById('editQty-'+key).value) || 0);
  const cellRaw = document.getElementById('editCell-'+key).value.trim();
  const newCell = cellRaw ? Math.max(1, parseInt(cellRaw) || 0) : null;
  const l = parseFloat(document.getElementById('editDimsL-'+key).value) || 0;
  const w = parseFloat(document.getElementById('editDimsW-'+key).value) || 0;
  const h = parseFloat(document.getElementById('editDimsH-'+key).value) || 0;
  if(!name){ toast('Название не может быть пустым'); return; }
  if(newCell !== null && newCell !== item.cell){
    const conflict = inventory.find(i=> i!==item && i.cell===newCell);
    if(conflict){
      toast(`Ячейка ${newCell} уже занята: «${conflict.name}»${conflict.client?` (${conflict.client})`:''}`);
      return;
    }
  }
  const qtyDelta = qty - item.qty;
  const oldSku = item.sku, oldClient = item.client, oldSize = item.size, oldWarehouseId = item.warehouseId||'MAIN';
  const hadCellBefore = !!item.cell;
  item.name = name;
  item.size = newSize || '';
  item.barcode = barcode || '';
  item.client = newClient || '—';
  item.warehouseId = newWarehouseId || 'MAIN';
  item.requiresKiz = requiresKiz;
  item.color = color;
  item.isKit = isKit;
  item.kitMode = isKit ? kitMode : null;
  item.qty = qty;
  item.dims = (l>0 && w>0 && h>0) ? {l, w, h, weight:(item.dims&&item.dims.weight)||0} : null;
  if(newCell !== null){
    item.cell = newCell;
    sb.rpc('bump_cell_sequence', { new_val: newCell }).then(({error})=>{ if(error) console.error(error); });
  } else if(cellRaw===''){
    item.cell = null;
  }
  if(!item.cell && !hadCellBefore) await ensureCellAssigned(item);
  if(newSize!==oldSize || newClient!==oldClient || item.warehouseId!==oldWarehouseId){
    sb.from('inventory').delete().eq('sku', oldSku).eq('client_name', oldClient||'').eq('size', oldSize||'').eq('warehouse_id', oldWarehouseId).then(({error})=>{
      if(error) console.error(error);
    });
  }
  syncInventoryRow(item.sku, item.client, item.size, item.warehouseId);
  if(isKit) await saveKitComponents(item, draftKitComponentRows());
  if(qtyDelta!==0 && !(isKit && kitMode!=='assembled')) logMovement(item.sku, name, qtyDelta, 'Изменение карточки', item.client, item.size, item.warehouseId||'MAIN');
  editingSku = null;
  toast('Изменения сохранены');
  renderInventory();
  const cl = clients.find(c=>c.name===item.client);
  if(cl) recordStorageSnapshot(cl);
}
function openWriteOff(key){ writeOffSku = key; editingSku = null; deletingSku = null; historySku = null; renderInventory(); }
function openAllocate(key){ openStockModal(key); }
function cancelAllocate(){ allocatingSku = null; renderInventory(); }
function saveAllocate(key){
  const {sku, client, size, warehouseId} = parseItemKey(key);
  const item = findInventoryItem(sku, client, size, warehouseId);
  if(!item) return;
  const wb = Math.max(0, parseInt(document.getElementById('allocWb-'+key).value) || 0);
  const ozon = Math.max(0, parseInt(document.getElementById('allocOzon-'+key).value) || 0);
  const buffer = Math.max(0, parseInt(document.getElementById('allocBuffer-'+key).value) || 0);
  if(wb + ozon > item.qty){
    toast(`Сумма WB + Ozon (${wb+ozon}) больше, чем есть физически (${item.qty}) — поправьте числа`);
    return;
  }
  item.wbAllocatedQty = wb;
  item.ozonAllocatedQty = ozon;
  item.safetyBuffer = buffer;
  allocatingSku = null;
  renderInventory();
  sb.from('inventory').update({wb_allocated_qty: wb, ozon_allocated_qty: ozon, safety_buffer: buffer})
    .eq('sku', item.sku).eq('client_name', item.client||'').eq('size', item.size||'').eq('warehouse_id', item.warehouseId||'MAIN')
    .then(({error})=>{
      if(error){ console.error(error); toast('Не удалось сохранить в базе'); return; }
      toast('Распределение сохранено');
      const cl = clients.find(c=>c.name===item.client);
      scheduleWbAutoSync(item.client);
      if(cl && cl.ozonConnected && cl.ozonAutoSync) pushStocksToOzon(cl.id);
    });
}
function cancelWriteOff(){ writeOffSku = null; renderInventory(); }
function confirmWriteOff(key){
  const {sku, client, size, warehouseId} = parseItemKey(key);
  const item = findInventoryItem(sku, client, size, warehouseId);
  const qty = Math.max(1, parseInt(document.getElementById('woQty-'+key).value) || 1);
  const reason = document.getElementById('woReason-'+key).value;
  if(qty > item.qty){ toast('Нельзя списать больше, чем есть на складе'); return; }
  item.qty -= qty;
  logWriteOff(item.sku, item.name, qty, reason, item.client, item.size, item.warehouseId||'MAIN');
  toast(`Списано: ${item.name} −${qty} шт (${reason})`);
  writeOffSku = null;
  renderInventory();
  const cl = clients.find(c=>c.name===item.client);
  if(cl) recordStorageSnapshot(cl);
}
function logWriteOff(sku, name, qty, reason, client, size, warehouseId){
  const now = new Date();
  const time = now.getHours().toString().padStart(2,'0')+':'+now.getMinutes().toString().padStart(2,'0');
  const dd = now.getDate().toString().padStart(2,'0');
  const mm = (now.getMonth()+1).toString().padStart(2,'0');
  writeOffLog.push({sku, name, qty, reason, time: `${dd}.${mm} ${time}`, employeeName: currentUser?currentUser.name:''});
  sb.from('write_off_log').insert({sku, name, qty, reason, employee_id: currentUser?currentUser.id:null, employee_name: currentUser?currentUser.name:null}).then(({error})=>{ if(error) console.error(error); });
  logMovement(sku, name, -qty, 'Списание: '+reason, client, size, warehouseId);
}
function openDelete(key){ deletingSku = key; editingSku = null; writeOffSku = null; historySku = null; renderInventory(); }
function cancelDelete(){ deletingSku = null; renderInventory(); }
function confirmDelete(key){
  const {sku, client, size, warehouseId} = parseItemKey(key);
  const item = findInventoryItem(sku, client, size, warehouseId);
  if(item?.heldQty)return toast('Карточку с карантином удалить нельзя');
  inventory = inventory.filter(i=>itemKey(i)!==key);
  deletingSku = null;
  if(item){
    sb.from('movement_log').insert({sku, name:item.name, delta:-item.qty, type:'Удаление карточки', client_name:item.client||null, size:item.size||null, employee_id: currentUser?currentUser.id:null, employee_name: currentUser?currentUser.name:null}).then(({error})=>{ if(error) console.error(error); });
  }
  sb.from('inventory').delete().eq('sku', sku).eq('client_name', client||'').eq('size', size||'').eq('warehouse_id', (item&&item.warehouseId)||warehouseId||'MAIN').then(({error})=>{ if(error){ console.error(error); toast('Не удалось удалить в базе'); } });
  toast(`Карточка «${item ? item.name : sku}» удалена`);
  renderInventory();
  const cl = item && clients.find(c=>c.name===item.client);
  if(cl) recordStorageSnapshot(cl);
  if(item) scheduleWbAutoSync(item.client);
}
function openHistory(key){ historySku = historySku===key ? null : key; editingSku=null; writeOffSku=null; deletingSku=null; renderInventory(); }
function closeHistory(){ historySku = null; renderInventory(); }
function findInventoryItem(sku, client, size, warehouseId){
  return inventory.find(i=>{
    if(i.sku!==sku) return false;
    if(client!==undefined && (i.client||'')!==(client||'')) return false;
    if(size!==undefined && (i.size||'')!==(size||'')) return false;
    if(warehouseId!==undefined && (i.warehouseId||'MAIN')!==(warehouseId||'MAIN')) return false;
    return true;
  });
}
let inventoryBarcodes = []; // {barcode, sku, clientName, size} — доп. штрихкоды сверх основного
function normalizeInventoryBarcode(value){
  const raw = String(value||'').trim();
  return /^\d+$/.test(raw) ? raw.replace(/^0+(?=\d)/,'') : raw;
}
function findInventoryItemByBarcode(barcode, client, warehouseId){
  if(!barcode) return null;
  const normalized = normalizeInventoryBarcode(barcode);
  const candidates = inventory.filter(i=>
    normalizeInventoryBarcode(i.barcode)===normalized &&
    (client===undefined || (i.client||'')===(client||'')) &&
    (warehouseId===undefined || (i.warehouseId||'MAIN')===(warehouseId||'MAIN'))
  );
  if(candidates.length){
    // При совпадении EAN-13/EAN-14 выбираем исходную WB-карточку с ведущим нулём
    // (обычно 14 цифр), а не создаём параллельную карточку из Excel поставщика.
    const maxLength = Math.max(...candidates.map(i=>String(i.barcode||'').length));
    const preferred = candidates.filter(i=>String(i.barcode||'').length===maxLength);
    if(preferred.length===1) return preferred[0];
    const exact = preferred.filter(i=>String(i.barcode||'')===String(barcode).trim());
    if(exact.length===1) return exact[0];
    return null; // неоднозначный штрихкод — не выбираем карточку наугад
  }
  const extra = inventoryBarcodes.find(b=>
    normalizeInventoryBarcode(b.barcode)===normalized &&
    (client===undefined || (b.clientName||'')===(client||''))
  );
  if(extra) return findInventoryItem(extra.sku, extra.clientName, extra.size, warehouseId);
  return null;
}
function resolveDraftItem(d, clientName, warehouseId){
  if(d.cell){
    const byCell = inventory.find(i=>i.cell===d.cell);
    if(byCell) return byCell;
  }
  if(d.barcode){
    const byBarcode = findInventoryItemByBarcode(d.barcode, clientName, warehouseId);
    if(byBarcode) return byBarcode;
  }
  return findInventoryItem(d.sku, clientName, d.size||'', warehouseId);
}
function logMovement(sku, name, delta, type, client, size, warehouseId){
  const now = new Date();
  const time = now.getHours().toString().padStart(2,'0')+':'+now.getMinutes().toString().padStart(2,'0');
  movementLog.push({sku, name, delta, type, time, client, size});
  sb.from('movement_log').insert({sku, name, delta, type, client_name: client||null, size: size||null, employee_id: currentUser?currentUser.id:null, employee_name: currentUser?currentUser.name:null})
    .then(({error})=>{ if(error) console.error(error); })
    .catch(e=>{ console.error(e); toast('Нет связи с базой — запись истории не сохранилась'); });
  applyInventoryDelta(sku, client, size, warehouseId, delta, type);
}
// Атомарно меняет остаток НА delta (может быть отрицательным) через серверную функцию —
// не «прочитал-изменил-записал» из браузера (это теряет параллельные изменения от
// других сотрудников), а «прибавь N к тому, что реально сейчас в базе». Итоговое
// значение из базы становится новым локальным qty — локальная копия не может
// разойтись с базой навсегда, даже если гонка случилась.
async function applyInventoryDelta(sku, client, size, warehouseId, delta, reason){
  const item = findInventoryItem(sku, client, size, warehouseId);
  if(!item) return;
  try{
    const addition = delta>0 && item.warehouseId!=='BRAK' && ['Приёмка','Ручная корректировка','Изменение карточки','Корректировка приёмки поставки'].includes(reason);
    const { data, error } = await sb.rpc(addition?'tp_add_stock':'apply_inventory_delta', {
      ...(addition?{p_reason:reason}:{}),
      p_sku: item.sku, p_client_name: item.client||'', p_size: item.size||'',
      p_warehouse_id: item.warehouseId||'MAIN', p_delta: delta,
      p_name: item.name, p_barcode: item.barcode||null
    });
    if(error){ console.error(error); toast(`Не удалось сохранить остаток «${item.name}» в базе — обновите страницу и проверьте количество`); return; }
    if(item.qty !== data){ item.qty = data; renderInventory(); }
    syncInventoryRow(item.sku, item.client, item.size, item.warehouseId);
  }catch(e){
    console.error(e);
    toast(`Нет связи с базой — остаток «${item.name}» не сохранился, проверьте интернет и повторите`);
  }
}
// Синхронизирует ВСЁ, КРОМЕ количества (имя, штрихкод, ячейка, габариты и т.д.) —
// эти поля не подвержены той же гонке (их не увеличивают/уменьшают на N, а просто
// задают), поэтому обычный upsert тут безопасен как и раньше.
async function syncInventoryRow(sku, client, size, warehouseId){
  const item = findInventoryItem(sku, client, size, warehouseId);
  if(!item) return;
  try{
    const { error } = await sb.from('inventory').upsert({
      sku: item.sku, name: item.name,
      client_name: item.client || '',
      size: item.size || '',
      warehouse_id: item.warehouseId || 'MAIN',
      requires_kiz: item.requiresKiz || false,
      color: item.color || null,
      is_kit: item.isKit || false,
      kit_mode: item.kitMode || null,
      vendor_code: item.vendorCode || null,
      barcode: item.barcode || null,
      dims: item.dims || null,
      cell: item.cell || null
    }, { onConflict: 'sku,client_name,size,warehouse_id', ignoreDuplicates: false });
    if(error){ console.error(error); toast(`Не сохранилось в базе: ${item.name} — повторите действие`); }
    else{ scheduleWbAutoSync(item.client); }
  }catch(e){
    console.error(e);
    toast(`Нет связи с базой — «${item.name}» не сохранился, проверьте интернет и повторите`);
  }
}
let wbAutoSyncTimers = {};
function scheduleWbAutoSync(clientName){
  if(!clientName) return;
  const client = clients.find(c=>c.name===clientName);
  if(!client || !client.wbConnected || !client.wbWarehouseId || !client.wbAutoSync) return;
  if(wbAutoSyncTimers[client.id]) clearTimeout(wbAutoSyncTimers[client.id]);
  wbAutoSyncTimers[client.id] = setTimeout(()=>{
    delete wbAutoSyncTimers[client.id];
    const current = clients.find(c=>c.id===client.id);
    if(current?.wbConnected && current.wbWarehouseId && current.wbAutoSync) pushStocksToWbSilent(client.id);
  }, 3000);
}
async function pushStocksToWbSilent(clientId){
  try{
    const { data, error } = await sb.functions.invoke('wb-sync-stocks-ts', { body: { clientId, action: 'push_stocks' } });
    if(error){ toast('WB (авто): ' + await extractFnErrorMessage(error)); return; }
    if(data && data.error){ toast('WB (авто): ' + data.error); return; }
    if(data?.sent) toast(`WB: остатки обновлены автоматически (${data.sent} поз.)`);
  }catch(e){ /* тихо игнорируем — не спамим, если сервер недоступен */ }
}
document.getElementById('invSearch').addEventListener('input', resetInventoryPageAndRender);
document.getElementById('invClientFilter').addEventListener('change', resetInventoryPageAndRender);
document.getElementById('invCellFilter').addEventListener('change', resetInventoryPageAndRender);
document.getElementById('invWarehouseFilter').addEventListener('change', resetInventoryPageAndRender);
document.getElementById('invPageSize').addEventListener('change', function(){ changeInvPageSize(this.value); });

// ---------- RECEIVING ----------
function renderReceiving(mode){
  currentReceivingMode = mode || currentReceivingMode || 'scan';
  const body = document.getElementById('receivingBody');
  const totalQty = receivingLog.reduce((s,r)=>s+r.qty,0);

  body.innerHTML = `
    <div class="assembly-layout">
      <div class="scan-box">
        <div class="eyebrow">Режим приёмки</div>
        <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
          <button class="btn ${currentReceivingMode==='scan'?'btn-accent':'btn-ghost'}" style="flex:1;justify-content:center;${currentReceivingMode!=='scan'?'color:#fff;border-color:#3A362D':''}" onclick="renderReceiving('scan')">Сканером</button>
          <button class="btn ${currentReceivingMode==='manual'?'btn-accent':'btn-ghost'}" style="flex:1;justify-content:center;${currentReceivingMode!=='manual'?'color:#fff;border-color:#3A362D':''}" onclick="renderReceiving('manual')">Вручную</button>
          <button class="btn btn-ghost sound-toggle" style="color:#fff;border-color:#3A362D;white-space:nowrap" onclick="toggleSound()">${soundEnabled?'🔊 Звук':'🔇 Звук'}</button>
          ${voiceRateSelectHtml(true)}
        </div>

        ${holdChoice(null)}
        ${currentReceivingMode==='scan' ? `
          <div class="eyebrow" style="margin-top:16px">Штрихкод</div>
          <input class="scan-input" id="receiveScanInput" placeholder="Штрихкод…" style="margin-top:6px" autocomplete="off">
          <div class="scan-hint">Сканируйте штрихкод — товар прибавится на складе, а голос назовёт номер ячейки цифрами. Новый штрихкод получает следующий свободный номер по порядку (1, 2, 3…) и запоминает его навсегда. Незнакомый штрихкод — система спросит название и артикул.</div>
        ` : `
          <div class="eyebrow" style="margin-top:16px">Товар</div>
          <select id="receiveSelect" class="scan-input" style="margin-top:6px">
            ${inventory.map(i=>`<option data-item="${escapeHtml(itemKey(i))}" value="${escapeHtml(i.sku)}">${escapeHtml([i.client,i.sku,i.name,i.size,i.warehouseId].filter(Boolean).join(" · "))}</option>`).join('')}
            <option value="__new__">+ Новый товар (создать)</option>
          </select>
          <div id="newSkuFields" style="display:none;margin-top:10px">
            <input class="scan-input" id="newSkuCode" placeholder="Новый артикул, напр. TK-5001">
            <input class="scan-input" id="newSkuName" placeholder="Название товара" style="margin-top:8px">
          </div>
          <div class="eyebrow" style="margin-top:14px">Количество</div>
          <input class="scan-input" id="receiveQty" type="number" min="1" value="1" style="margin-top:6px">
          <button class="btn btn-accent" style="margin-top:14px;width:100%;justify-content:center" onclick="submitManualReceipt()">Принять на склад</button>
        `}
      </div>

      <div class="panel" style="flex:1">
        <div style="padding:16px 18px;border-bottom:1px solid var(--line);display:flex;justify-content:space-between;align-items:center">
          <h3 style="font-size:15px;color:var(--ink-soft)">Принято за смену</h3>
          <div class="mono" style="font-size:13px;color:var(--ink-soft)">+${totalQty} шт · ${receivingLog.length} операций</div>
        </div>
        ${receivingLog.length ? receivingLog.slice().reverse().map(r=>{
          const invItem = inventory.find(i=>i.sku===r.sku);
          const cellInfo = invItem && invItem.cell ? ` · яч. ${invItem.cell}` : '';
          return `
          <div class="pick-row">
            <div>
              <div class="sku-name">${r.name}</div>
              <div class="sku-code mono">${r.sku} · ${r.time}${cellInfo}</div>
            </div>
            <div class="qty-need" style="color:var(--ok);font-weight:600">+${r.qty} шт</div>
          </div>
        `;}).join('') : `<div class="empty" style="padding:40px"><span class="eyebrow">Пока пусто</span>Первая приёмка появится здесь</div>`}
      </div>
    </div>
  `;

  if(currentReceivingMode==='scan'){
    const input = document.getElementById('receiveScanInput');
    input.focus();
    input.addEventListener('keydown', async (e)=>{
      if(e.key!=='Enter') return;
      const code = input.value.trim();
      input.value='';
      if(!code) return;
      if(quickHold){
        const found=inventory.filter(i=>i.barcode===code&&i.warehouseId!=='BRAK'&&(hasFullWarehouseAccess()||i.warehouseId===myWarehouseId()));
        if(found.length!==1)return toast('Выберите товар вручную или используйте плановую поставку');
        return receiveHeld(null,found[0],1);
      }
      const item = inventory.find(i=>i.barcode===code);
      if(item){
        item.qty += 1;
        logReceipt(item.sku, item.name, 1);
        playBeep('ok');
        const cell = await ensureCellAssigned(item);
        announceCell(cell);
        pushRecentAction({name:item.name, sku:item.sku, qty:1, cell});
        toast(`+1 шт: ${item.name} → Ячейка ${cell}`);
        renderReceiving('scan');
      } else {
        playBeep('warn');
        const name = prompt('Штрихкод '+code+' не найден. Название нового товара:');
        if(name){
          const sku = (prompt('Артикул для нового товара:') || ('SKU-'+Date.now())).trim().toUpperCase();
          const newItem = {sku, name, qty:1, barcode:code};
          inventory.push(newItem);
          const cell = await ensureCellAssigned(newItem);
          logReceipt(sku, name, 1);
          announceCell(cell);
          pushRecentAction({name, sku, qty:1, cell, note:'новый товар'});
          toast(`Новый товар добавлен: ${name} → Ячейка ${cell}`);
        }
        renderReceiving('scan');
      }
    });
  } else {
    const select = document.getElementById('receiveSelect');
    select.addEventListener('change', ()=>{
      document.getElementById('newSkuFields').style.display = select.value==='__new__' ? 'block' : 'none';
    });
  }
}

function submitManualReceipt(){
  const select = document.getElementById('receiveSelect');
  const qty = Math.max(1, parseInt(document.getElementById('receiveQty').value)||1);
  if(quickHold){
    const n=Number(document.getElementById('receiveQty').value);
    if(!Number.isInteger(n)||n<1)return toast('Введите целое положительное количество');
    const chosen=inventory.find(i=>itemKey(i)===select.selectedOptions[0]?.dataset.item);
    if(!chosen||chosen.sku!==select.value||select.value==='__new__')return toast('Для нового товара создайте плановую поставку');
    return receiveHeld(null,chosen,n);
  }
  if(select.value==='__new__'){
    const code = document.getElementById('newSkuCode').value.trim().toUpperCase();
    const name = document.getElementById('newSkuName').value.trim();
    if(!code || !name){ toast('Укажите артикул и название нового товара'); return; }
    if(inventory.find(i=>i.sku===code)){ toast('Такой артикул уже существует'); return; }
    inventory.push({sku:code, name, qty});
    logReceipt(code, name, qty);
    pushRecentAction({name, sku:code, qty, note:'новый товар, вручную'});
    toast(`Новый товар «${name}» принят: ${qty} шт`);
  } else {
    const item=inventory.find(i=>itemKey(i)===select.selectedOptions[0]?.dataset.item);
    if(!item)return toast('Обновите список товаров');
    item.qty += qty;
    logReceipt(item.sku, item.name, qty);
    pushRecentAction({name:item.name, sku:item.sku, qty, note:'вручную'});
    toast(`Принято: ${item.name} +${qty} шт`);
  }
  renderReceiving('manual');
}

function logReceipt(sku, name, qty, client, size, warehouseId){
  const now = new Date();
  const time = now.getHours().toString().padStart(2,'0')+':'+now.getMinutes().toString().padStart(2,'0');
  receivingLog.push({sku, name, qty, time});
  sb.from('receiving_log').insert({sku, name, qty, employee_id: currentUser?currentUser.id:null, employee_name: currentUser?currentUser.name:null})
    .then(({error})=>{ if(error) console.error(error); })
    .catch(e=>{ console.error(e); toast('Нет связи с базой — запись приёмки не сохранилась'); });
  logMovement(sku, name, qty, 'Приёмка', client, size, warehouseId);
  if(client){
    const cl = clients.find(c=>c.name===client);
    if(cl && cl.receivingPricePerUnit > 0){
      const amount = qty * cl.receivingPricePerUnit;
      const id = 'RECV-' + Date.now() + '-' + Math.random().toString(36).slice(2,7);
      const description = `Приёмка: ${name}${size?` (${size})`:''} × ${qty} шт`;
      const dateStr = new Date().toISOString().slice(0,10);
      const entry = {id, type:'income', category:'Приёмка', amount, description, clientId:cl.id, clientName:cl.name, date:dateStr, warehouseId:'MAIN', createdAt:new Date().toISOString()};
      ddsEntries.unshift(entry);
      sb.from('dds_entries').insert({id, type:'income', category:'Приёмка', amount, description, client_id:cl.id, client_name:cl.name, date:dateStr, warehouse_id:'MAIN', employee_id: currentUser?currentUser.id:null, employee_name: currentUser?currentUser.name:null}).then(({error})=>{
        if(error) console.error(error);
      });
    }
  }
}

// ---------- ОКНО «ОСТАТОК ПО ПЛОЩАДКАМ» (WB / Ozon) ----------
// Сколько штук этого товара показывать на каждой площадке. Числа применяются в режиме клиента «Раздельно по площадкам»;
// при режиме «Общий остаток» обе площадки видят весь доступный остаток, и окно предлагает перейти на раздельный режим.
let stockModal = null; // {key, tab, wb, ozon, buffer}
function openStockModal(key){
  const {sku, client, size, warehouseId} = parseItemKey(key);
  const item = findInventoryItem(sku, client, size, warehouseId);
  if(!item) return;
  stockModal = {key, tab:'wb', wb:item.wbAllocatedQty||0, ozon:item.ozonAllocatedQty||0, buffer:item.safetyBuffer||0};
  renderStockModal();
}
function closeStockModal(){
  const el = document.getElementById('stockModalOverlay'); if(el) el.remove();
  stockModal = null;
}
function stockModalSync(){
  if(!stockModal) return;
  const v = id=>{ const e=document.getElementById(id); return e ? Math.max(0, parseInt(e.value)||0) : null; };
  const a = v('stockModalAlloc'); if(a!==null) stockModal[stockModal.tab] = a;
  const b = v('stockModalBuffer'); if(b!==null) stockModal.buffer = b;
}
function stockModalTab(tab){ stockModalSync(); stockModal.tab = tab; renderStockModal(); }
function stockModalUpdateHint(){
  stockModalSync();
  const el = document.getElementById('stockModalHint'); if(el) el.innerHTML = stockModalHintHtml();
}
function stockModalCtx(){
  const {sku, client, size, warehouseId} = parseItemKey(stockModal.key);
  const item = findInventoryItem(sku, client, size, warehouseId);
  const m = buildReserveMap();
  const resW = item && item.barcode ? (m.wb.get(itemKey(item))||0) : 0;
  const resO = item ? (m.oz.get(itemKey(item))||0) : 0;
  const cl = item ? clients.find(c=>c.name===item.client) : null;
  return {item, resW, resO, cl, split: !!(cl && cl.stockAllocationMode==='split')};
}
function stockModalHintHtml(){
  const {item, resW, resO} = stockModalCtx();
  const st = stockModal;
  const rest = item.qty - st.wb - st.ozon;
  const shown = (alloc, res)=>Math.max(0, alloc - res - st.buffer);
  return `<div style="font-size:12px;color:var(--ink-soft);line-height:1.7">
    На WB будет показано: <b>${shown(st.wb,resW)}</b> · на Ozon: <b>${shown(st.ozon,resO)}</b><br>
    ${rest<0 ? `<span style="color:var(--warn)">Выделено больше, чем есть на складе (${item.qty}) — уменьшите на ${-rest}</span>` : `Не выделено ни под одну площадку (в запасе): <b>${rest}</b>`}
  </div>`;
}
function renderStockModal(){
  const st = stockModal; if(!st) return;
  const {item, resW, resO, cl, split} = stockModalCtx();
  if(!item){ closeStockModal(); return; }
  const old = document.getElementById('stockModalOverlay'); if(old) old.remove();
  const isWb = st.tab==='wb';
  const res = isWb ? resW : resO;
  const tabBtn = (k,l)=>`<button class="btn ${st.tab===k?'btn-accent':'btn-ghost'}" style="flex:1" onclick="stockModalTab('${k}')">${l}</button>`;
  const fld = 'width:100%;font-size:18px;padding:10px 12px;box-sizing:border-box';
  const overlay = document.createElement('div');
  overlay.id = 'stockModalOverlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px';
  overlay.innerHTML = `
    <div style="background:#fff;border-radius:16px;padding:22px;max-width:400px;width:100%;box-shadow:0 12px 40px rgba(0,0,0,.2)">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px">
        <div>
          <div style="font-size:19px;font-weight:700">Остаток по площадкам</div>
          <div style="font-size:12px;color:var(--ink-soft);margin-top:2px">${escapeHtml(item.name||item.sku)}${item.size?` · ${escapeHtml(item.size)}`:''} · <span class="mono">${escapeHtml(item.sku)}</span></div>
          <div style="font-size:12px;color:var(--ink-soft)">Без карантина: <b>${item.qty} шт</b></div>
        </div>
        <span style="cursor:pointer;font-size:20px;color:var(--ink-faint);line-height:1" onclick="closeStockModal()">×</span>
      </div>
      ${split ? '' : `<div style="margin-top:12px;padding:10px 12px;background:#fff7e6;border-radius:10px;font-size:12px;line-height:1.5">У клиента сейчас режим «Общий остаток»: обе площадки видят весь доступный остаток, и числа ниже не применяются. <a href="#" style="color:var(--accent)" onclick="event.preventDefault();stockModalGoSplit()">Перейти на раздельный режим</a></div>`}
      <div style="display:flex;gap:8px;margin:14px 0">${tabBtn('wb','Wildberries')}${tabBtn('ozon','Ozon')}</div>
      <div style="font-size:12px;color:var(--ink-faint);margin-bottom:4px">${isWb?'ФБС · Wildberries':'ФБС · Ozon'}</div>
      <label style="display:block;margin-bottom:12px">
        <span style="font-size:12px;color:var(--ink-soft)">Доступно к заказу (выделено под площадку)</span>
        <input class="search mono" type="number" min="0" id="stockModalAlloc" value="${st[st.tab]}" style="${fld}" oninput="stockModalUpdateHint()">
      </label>
      <label style="display:block;margin-bottom:12px">
        <span style="font-size:12px;color:var(--ink-soft)">🔒 Резерв под несобранные заказы</span>
        <input class="search mono" type="text" value="${res}" disabled style="${fld};background:var(--bg)">
      </label>
      <label style="display:block;margin-bottom:12px">
        <span style="font-size:12px;color:var(--ink-soft)">Страховой запас (не показывать нигде)</span>
        <input class="search mono" type="number" min="0" id="stockModalBuffer" value="${st.buffer}" style="${fld}" oninput="stockModalUpdateHint()">
      </label>
      <div id="stockModalHint" style="margin-bottom:14px">${stockModalHintHtml()}</div>
      <div style="display:flex;gap:8px">
        <button class="btn btn-accent" style="flex:1;padding:12px" onclick="saveStockModal()">Применить</button>
        <button class="btn btn-ghost" style="padding:12px 20px" onclick="closeStockModal()">Отмена</button>
      </div>
    </div>`;
  overlay.addEventListener('click', e=>{ if(e.target===overlay) closeStockModal(); });
  document.body.appendChild(overlay);
}
async function stockModalGoSplit(){
  stockModalSync();
  const {cl} = stockModalCtx();
  if(!cl) return;
  await setStockAllocationMode(cl.id, 'split');
  renderStockModal();
}
function saveStockModal(){
  stockModalSync();
  const st = stockModal; if(!st) return;
  const {sku, client, size, warehouseId} = parseItemKey(st.key);
  const item = findInventoryItem(sku, client, size, warehouseId);
  if(!item) return;
  if(st.wb + st.ozon > item.qty){
    toast(`Сумма WB + Ozon (${st.wb+st.ozon}) больше, чем есть физически (${item.qty}) — поправьте числа`);
    return;
  }
  item.wbAllocatedQty = st.wb; item.ozonAllocatedQty = st.ozon; item.safetyBuffer = st.buffer;
  const wb = st.wb, ozon = st.ozon, buffer = st.buffer;
  closeStockModal();
  renderInventory();
  sb.from('inventory').update({wb_allocated_qty: wb, ozon_allocated_qty: ozon, safety_buffer: buffer})
    .eq('sku', item.sku).eq('client_name', item.client||'').eq('size', item.size||'').eq('warehouse_id', item.warehouseId||'MAIN')
    .then(({error})=>{
      if(error){ console.error(error); toast('Не удалось сохранить в базе'); return; }
      const cl = clients.find(c=>c.name===item.client);
      toast(cl && cl.stockAllocationMode==='split' ? 'Остатки по площадкам сохранены' : 'Сохранено (применится при режиме «Раздельно по площадкам»)');
      scheduleWbAutoSync(item.client);
      if(cl && cl.ozonConnected && cl.ozonAutoSync) pushStocksToOzon(cl.id);
    });
}
