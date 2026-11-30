// Поставки ФБО — данные из кабинета WB по выбранному клиенту.
const fboStatuses = {
  1: ['Не запланировано', 'shipped'],
  2: ['Запланировано', 'planned'],
  3: ['Отгрузка разрешена', 'printed'],
  4: ['Идёт приёмка', 'assembling'],
  5: ['Принято', 'assembled'],
  6: ['Отгружено на воротах', 'planned']
};
const fboDate = new Intl.DateTimeFormat('ru-RU', { timeZone:'Europe/Moscow', dateStyle:'short' });
const fboDateTime = new Intl.DateTimeFormat('ru-RU', { timeZone:'Europe/Moscow', dateStyle:'short', timeStyle:'short' });
const fboDayKey = new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Moscow', day:'2-digit', month:'2-digit', year:'numeric' });
const fboNumber = new Intl.NumberFormat('ru-RU');
const fboById = id => document.getElementById(id);
const fboListCache = new Map();
const fboPageSize = 25;
let fboPage = 0;
let fboOpenSupply = null;

function clearFboTab(){
  fboListCache.clear();
  fboPage = 0;
  closeFboSupply();
  for(const id of ['fboList','fboDetailBody','fboDetailOverview','fboDetailClient','fboDetailTitle','fboDetailStatus','fboListInfo']){
    fboById(id).textContent = '';
  }
}
function fboFormatDate(value, formatter = fboDate){
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? formatter.format(timestamp) : '—';
}
function fboCount(value){
  return Number.isSafeInteger(value) ? fboNumber.format(value) : '—';
}
function fboStatusBadge(id){
  const [label, style] = Object.hasOwn(fboStatuses,id) ? fboStatuses[id] : ['Статус неизвестен', 'shipped'];
  return `<span class="status ${style}">${label}</span>`;
}
function fboSupplyRef(row){
  if(Number.isSafeInteger(row.supplyID) && row.supplyID>0) return { id:row.supplyID, isPreorderID:false };
  if(Number.isSafeInteger(row.preorderID) && row.preorderID>0) return { id:row.preorderID, isPreorderID:true };
  return null;
}
async function fboRequest(body){
  const {data, error} = await sb.functions.invoke('wb-fbo-supplies-ts', { body });
  if(error) throw new Error(await extractFnErrorMessage(error));
  if(!data || data.error) throw new Error(data?.error || 'Сервер не вернул данные');
  return data;
}
function renderFboTab(){
  if(fboOpenSupply) return;
  const select = fboById('fboClient');
  const previous = select.value;
  select.replaceChildren(...clients.filter(client=>client.wbConnected)
    .sort((a,b)=>a.name.localeCompare(b.name,'ru'))
    .map(client=>new Option(client.name,client.id)));
  if(Array.from(select.options).some(option=>option.value===previous)) select.value = previous;
  if(previous!==select.value) fboPage = 0;
  renderFboList();
  const saved = fboListCache.get(select.value);
  if(select.value && !saved?.loading && (!saved || (!saved.error && Date.now()-saved.updatedAt>60000))) {
    void loadFboList();
  }
}
async function loadFboList(append = false){
  const clientId = fboById('fboClient').value;
  if(!clientId) return;
  const current = fboListCache.get(clientId) || { rows:[], nextOffset:null, updatedAt:0 };
  if(current.loading || (append && current.nextOffset===null)) return;
  const state = { ...current, loading:true, error:'', retryAppend:append };
  fboListCache.set(clientId,state);
  renderFboList();
  try{
    const offset = append ? state.nextOffset : 0;
    const {rows, nextOffset} = await fboRequest({ action:'list', clientId, offset });
    const merged = new Map();
    for(const row of [...(append ? state.rows : []), ...rows]){
      const ref = fboSupplyRef(row);
      if(!ref) continue;
      const key = row.preorderID>0 ? 'preorder:'+row.preorderID : 'supply:'+ref.id;
      merged.set(key,row);
    }
    state.rows = [...merged.values()].sort((a,b)=>(Date.parse(b.createDate)||0)-(Date.parse(a.createDate)||0));
    state.nextOffset = nextOffset;
    state.updatedAt = Date.now();
    if(!append && fboById('fboClient').value===clientId) fboPage = 0;
  }catch(error){
    state.error = error.message;
  }finally{
    state.loading = false;
    if(fboListCache.get(clientId)===state && fboById('fboClient').value===clientId) renderFboList();
  }
}
function renderFboList(){
  const clientId = fboById('fboClient').value;
  const list = fboById('fboList');
  const info = fboById('fboListInfo');
  const state = fboListCache.get(clientId);
  fboById('fboRefresh').disabled = !clientId || !!state?.loading;
  fboById('fboRefresh').textContent = state?.loading ? 'Загрузка…' : 'Обновить из WB';
  info.textContent = state?.updatedAt ? 'Обновлено '+fboFormatDate(new Date(state.updatedAt).toISOString(), fboDateTime)+' МСК' : '';
  if(!clientId){
    list.innerHTML = '<div class="panel empty">Подключите Wildberries в карточке клиента.</div>';
    return;
  }
  const query = fboById('fboSearch').value.trim().replace(/^№\s*/, '');
  const status = fboById('fboStatus').value;
  const from = fboById('fboFrom').value;
  const till = fboById('fboTill').value;
  const rows = (state?.rows || []).filter(row=>{
    if(query && ![row.supplyID,row.preorderID].some(id=>id!=null && String(id).includes(query))) return false;
    if(status && Number(status)!==row.statusID) return false;
    if(!from && !till) return true;
    const day = fboFormatDate(row.supplyDate, fboDayKey);
    return day!=='—' && (!from || day>=from) && (!till || day<=till);
  });
  fboPage = Math.min(fboPage, Math.max(0,Math.ceil(rows.length/fboPageSize)-1));
  const first = fboPage*fboPageSize;
  const page = rows.slice(first,first+fboPageSize);
  const error = state?.error
    ? `<div class="panel fbo-message" role="alert">${escapeHtml(state.error)} <button class="btn btn-ghost" data-fbo-list="retry">Повторить</button></div>` : '';
  const empty = state?.loading && !state.updatedAt ? 'Загружаем поставки…'
    : rows.length ? '' : state?.updatedAt ? 'Поставки по выбранным фильтрам не найдены' : '';
  const older = state?.nextOffset!=null
    ? `<button class="btn btn-ghost" data-fbo-list="older" ${state.loading?'disabled':''}>Загрузить более ранние</button>` : '';
  list.innerHTML = error + (empty ? `<div class="panel empty">${empty}</div>` : '') + (page.length ? `
    <div class="panel fbo-table-wrap">
      <table class="fbo-table">
        <thead><tr><th>Поставка</th><th>Статус WB</th><th>Создана, МСК</th><th>Плановая отгрузка</th><th>Фактическая отгрузка</th></tr></thead>
        <tbody>${page.map((row,index)=>{
          const ref = fboSupplyRef(row);
          return `<tr><td>
            <button class="fbo-link mono" data-fbo-row="${index}">${ref.isPreorderID?'Заявка':'Поставка'} №${ref.id}</button>
            ${!ref.isPreorderID && row.preorderID>0 ? `<div class="fbo-muted">Заявка №${escapeHtml(String(row.preorderID))}</div>` : ''}
          </td><td>${fboStatusBadge(row.statusID)}</td>
          <td>${fboFormatDate(row.createDate,fboDateTime)}</td><td>${fboFormatDate(row.supplyDate)}</td>
          <td>${fboFormatDate(row.factDate,fboDateTime)}</td></tr>`;
        }).join('')}</tbody>
      </table>
    </div>
    <div class="fbo-list-footer">
      <span>${first+1}–${first+page.length} из ${rows.length}${older ? ' загруженных по фильтрам' : ''}</span>
      <button class="btn btn-ghost" data-fbo-list="prev" ${first===0?'disabled':''}>Назад</button>
      <button class="btn btn-ghost" data-fbo-list="next" ${first+page.length>=rows.length?'disabled':''}>Далее</button>
      ${older}
    </div>` : older ? `<div class="fbo-list-footer">${older}</div>` : '');
  list.querySelectorAll('[data-fbo-row]').forEach(button=>button.addEventListener('click',()=>{
    openFboSupply(clientId,page[Number(button.dataset.fboRow)],button);
  }));
}

function openFboSupply(clientId, row, trigger){
  const ref = fboSupplyRef(row);
  if(!ref) return;
  fboOpenSupply = { ...ref, clientId, row, tab:'goods', sections:{}, selectedPackages:new Set(), trigger };
  fboPacking.open(fboOpenSupply);
  fboById('fboGoodsSearch').value = '';
  fboById('fboPackageSearch').value = '';
  fboById('fboListView').hidden = true;
  fboById('fboSupplyView').hidden = false;
  const title = fboById('fboDetailTitle');
  title.textContent = `${ref.isPreorderID?'Заявка':'Поставка'} №${ref.id}`;
  fboById('fboDetailClient').textContent = clients.find(client=>client.id===clientId)?.name || '';
  title.focus();
  void loadFboSupplySection('details');
  selectFboSupplyTab('goods');
}
function closeFboSupply(restoreFocus = false){
  const trigger = fboOpenSupply?.trigger;
  fboOpenSupply = null;
  fboPacking.close();
  fboById('fboSupplyView').hidden = true;
  fboById('fboListView').hidden = false;
  if(restoreFocus){
    if(trigger?.isConnected) trigger.focus();
    else fboById('fboSearch').focus();
  }
}
function selectFboSupplyTab(tab){
  const supply = fboOpenSupply;
  supply.tab = tab;
  fboById('fboSupplyView').querySelectorAll('[data-fbo-section]').forEach(button=>{
    button.setAttribute('aria-pressed',String(button.dataset.fboSection===tab));
  });
  const section = supply.sections[tab];
  if((tab==='goods' || (tab==='package' && !supply.isPreorderID)) && !section?.ready && !section?.loading){
    void loadFboSupplySection(tab);
  }else renderFboSupplyPanel();
}
async function loadFboSupplySection(tab, append = false){
  const supply = fboOpenSupply;
  if(!supply) return;
  const section = supply.sections[tab] ||= { rows:[], nextOffset:null };
  if(section.loading || (append && section.nextOffset===null)) return;
  section.loading = true;
  section.error = '';
  section.retryAppend = append;
  const render = tab==='details' ? renderFboSupplyOverview : renderFboSupplyPanel;
  render();
  try{
    const {clientId,id,isPreorderID} = supply;
    const data = await fboRequest({ action:tab, clientId, id, isPreorderID, offset:append?section.nextOffset:0 });
    if(tab==='details') section.detail = data.detail;
    else section.rows = append ? [...section.rows,...data.rows] : data.rows;
    if(tab==='package') supply.selectedPackages.clear();
    section.nextOffset = data.nextOffset ?? null;
    section.ready = true;
  }catch(error){
    section.error = error.message;
  }finally{
    section.loading = false;
    if(fboOpenSupply===supply){
      if(tab==='details' || tab===supply.tab) render();
      else if(tab==='goods' && supply.tab==='package') fboPacking.render(supply);
    }
  }
}
function fboLoadFeedback(section, tab){
  if(section?.error){
    return `<div class="fbo-message" role="alert">${escapeHtml(section.error)}
      <button class="btn btn-ghost" data-fbo-retry="${tab}">Повторить</button></div>`;
  }
  return section?.loading ? '<p class="fbo-message" role="status">Загрузка данных WB…</p>' : '';
}
function renderFboSupplyOverview(){
  const {row,sections} = fboOpenSupply;
  const section = sections.details;
  const detail = {...row,...section?.detail};
  fboById('fboDetailStatus').innerHTML = fboStatusBadge(detail.statusID ?? row.statusID);
  const planned = fboFormatDate(detail.supplyDate, fboDayKey);
  const today = fboDayKey.format(new Date());
  const missed = [2,3].includes(detail.statusID) && !detail.factDate && planned!=='—' && planned<today;
  const notices = [
    detail.rejectReason ? 'Причина отказа: '+String(detail.rejectReason) : '',
    missed ? 'Плановая дата прошла. Проверьте дату отгрузки в кабинете WB.' : ''
  ].filter(Boolean);
  const counters = [
    ['Заявлено',detail.quantity],['Выгружено',detail.unloadingQuantity],
    ['Принято',detail.acceptedQuantity],['К продаже',detail.readyForSaleQuantity],
    ['Расхождения',detail.discrepancies],['Обезличено',detail.depersonalizedQuantity]
  ];
  const fields = [
    ['Плановая отгрузка',fboFormatDate(detail.supplyDate)],
    ['Фактическая отгрузка, МСК',fboFormatDate(detail.factDate,fboDateTime)],
    ['Создана, МСК',fboFormatDate(detail.createDate,fboDateTime)],
    ['Обновлена, МСК',fboFormatDate(detail.updatedDate,fboDateTime)],
    ['Склад назначения',detail.warehouseName],['Фактический склад',detail.actualWarehouseName],
    ['Транзитный склад',detail.transitWarehouseName]
  ];
  for(const [name,value] of [['Доставка',detail.deliveryCoef],['Хранение',detail.storageCoef]]){
    if(value!=null && /^\d+(?:\.\d+)?$/.test(String(value))) fields.push([name,String(value)+'%']);
  }
  fboById('fboDetailOverview').innerHTML = `
    ${notices.map(notice=>`<p class="fbo-supply-note" role="status">${escapeHtml(notice)}</p>`).join('')}
    ${section?.ready ? `<div class="fbo-metrics">${counters.map(([label,value])=>`<div><span>${label}</span><strong>${fboCount(value)}</strong></div>`).join('')}</div>` : ''}
    <dl class="fbo-fields">${fields.map(([label,value])=>`<div><dt>${label}</dt><dd>${escapeHtml(String(value||'—'))}</dd></div>`).join('')}</dl>
    ${fboLoadFeedback(section,'details')}`;
}
function renderFboSupplyPanel(){
  const supply = fboOpenSupply;
  const section = supply.sections[supply.tab];
  fboById('fboGoodsTools').hidden = supply.tab!=='goods';
  fboById('fboPackageTools').hidden = supply.tab!=='package' || supply.isPreorderID;
  fboById('fboPackageRefresh').disabled = !!supply.sections.package?.loading;
  fboById('fboGoodsExport').disabled = !supply.sections.goods?.rows.length;
  let html = '';
  if(supply.tab==='pass' || supply.tab==='declarations'){
    const isPass = supply.tab==='pass';
    const title = isPass ? 'Пропуск на склад' : 'Декларация на товары (ДТ)';
    const instruction = isPass ? 'how-to-order-warehouse-pass' : 'cargo-customs-declaration';
    const note = isPass
      ? 'Оформите пропуск и скачайте QR-код поставки в кабинете продавца WB.'
      : 'Проверьте или загрузите номера деклараций во вкладке «ДТ» этой поставки в кабинете продавца WB.';
    html = `<h2>${title}</h2><p>${note}</p>
      <p>Откройте «Поставки и заказы → Поставки (FBW)» и найдите №${supply.id}.</p>
      <div class="fbo-supply-tools">
        <a class="btn btn-accent" href="https://seller.wildberries.ru/" target="_blank" rel="noopener noreferrer">Открыть кабинет WB</a>
        <a class="btn btn-ghost" href="https://seller.wildberries.ru/instructions/ru/ru/material/${instruction}" target="_blank" rel="noopener noreferrer">Инструкция WB</a>
      </div>`;
  }else if(supply.tab==='package' && supply.isPreorderID){
    html = '<p class="fbo-message">Упаковка доступна после присвоения номера поставки Wildberries.</p>';
  }else if(section?.ready){
    html = supply.tab==='goods' ? renderFboSupplyGoods(section) : renderFboSupplyPackages(supply, section.rows);
  }
  fboById('fboDetailBody').innerHTML = html + fboLoadFeedback(section,supply.tab);
  if(supply.tab==='package') updateFboPackageSelection();
  fboPacking.render(supply);
}
function renderFboSupplyGoods(section){
  if(!section.rows.length) return '<p class="fbo-message">WB пока не передал список товаров.</p>';
  const query = fboById('fboGoodsSearch').value.trim().toLocaleLowerCase('ru');
  const rows = section.rows.filter(good=>!query || [good.barcode,good.nmID,good.vendorCode]
    .some(value=>String(value??'').toLocaleLowerCase('ru').includes(query)));
  const list = rows.length ? `<div class="fbo-table-wrap"><table class="fbo-table">
    <thead><tr><th>Товар</th><th>Штрихкод</th><th>КИЗ</th><th>ТН ВЭД</th><th>Заявлено</th><th>Выгружено</th><th>Принято</th><th>К продаже</th></tr></thead>
    <tbody>${rows.map(good=>`<tr>
      <td><strong>${escapeHtml(String(good.vendorCode||'—'))}</strong>
        <div class="fbo-muted">${escapeHtml([good.nmID,good.techSize,good.color].filter(Boolean).join(' · '))}</div></td>
      <td class="mono">${escapeHtml(String(good.barcode||'—'))}</td>
      <td>${good.needKiz===true?'Требуется':good.needKiz===false?'Нет':'—'}</td>
      <td class="mono">${escapeHtml(String(good.tnved||'—'))}</td>
      <td>${fboCount(good.quantity)}</td><td>${fboCount(good.unloadingQuantity)}</td>
      <td>${fboCount(good.acceptedQuantity)}</td><td>${fboCount(good.readyForSaleQuantity)}</td>
    </tr>`).join('')}</tbody></table></div>` : '<p class="fbo-message">Среди загруженных товаров совпадений нет.</p>';
  return list + (section.nextOffset!==null ? `<div class="fbo-list-footer">
    <button class="btn btn-ghost" data-fbo-detail="more" ${section.loading?'disabled':''}>Загрузить ещё товары</button></div>` : '');
}
function exportFboGoods(){
  const supply = fboOpenSupply;
  const rows = supply?.sections.goods?.rows;
  if(!rows?.length) return;
  if(typeof XLSX==='undefined'){ toast('Не удалось загрузить Excel. Обновите страницу.'); return; }
  const headers = ['Артикул продавца','Артикул WB','Штрихкод','ТН ВЭД','КИЗ','Заявлено','Выгружено','Принято','К продаже'];
  const sheet = XLSX.utils.aoa_to_sheet([headers,...rows.map(row=>[
    row.vendorCode??'',row.nmID??'',String(row.barcode??''),String(row.tnved??''),
    row.needKiz===true?'Да':row.needKiz===false?'Нет':'',
    row.quantity,row.unloadingQuantity,row.acceptedQuantity,row.readyForSaleQuantity
  ])]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook,sheet,'Товары');
  XLSX.writeFile(workbook,`WB-ФБО-${supply.id}-товары.xlsx`);
}
function canPrintFboPackage(box){
  return typeof box?.packageCode==='string' && box.packageCode.trim().length>0;
}
function renderFboSupplyPackages(supply, rows){
  if(!rows.length){
    return `<p class="fbo-message">WB пока не передал короба для поставки №${supply.id}.
      В кабинете WB откройте «Упаковка и печать ШК», добавьте короба и нажмите здесь «Обновить короба».</p>`;
  }
  const query = fboById('fboPackageSearch').value.trim().toLocaleLowerCase('ru');
  const matches = value => String(value??'').toLocaleLowerCase('ru').includes(query);
  const goodsBarcodes = new Set(query ? (supply.sections.goods?.rows || [])
    .filter(good=>matches(good.vendorCode) || matches(good.nmID)).map(good=>good.barcode).filter(Boolean) : []);
  const visible = rows.map((box,index)=>({box,index})).filter(({box})=>
    !query || matches(box.packageId) || matches(box.packageCode) ||
    box.barcodes.some(item=>matches(item.barcode) || goodsBarcodes.has(item.barcode)));
  const packedByBox = rows.map(box=>{
    if(Number.isSafeInteger(box.quantity) && box.quantity>=0) return box.quantity;
    return box.barcodes.length && box.barcodes.every(item=>Number.isSafeInteger(item.quantity) && item.quantity>=0)
      ? box.barcodes.reduce((sum,item)=>sum+item.quantity,0) : null;
  });
  const packed = packedByBox.every(Number.isSafeInteger) ? packedByBox.reduce((sum,count)=>sum+count,0) : null;
  const planned = supply.sections.details?.detail?.quantity;
  const packedLabel = packed===null ? '' : `Упаковано ${fboCount(packed)}${Number.isSafeInteger(planned) ? ' из '+fboCount(planned) : ''} шт.`;
  return `<div class="fbo-package-list-head">
    ${visible.some(({box})=>canPrintFboPackage(box)) ? '<label><input type="checkbox" id="fboSelectVisibleBoxes">Все найденные с QR</label>' : ''}
    <strong>Короба WB · ${fboCount(rows.length)}${query ? ' · найдено '+fboCount(visible.length) : ''}</strong>
    ${packedLabel ? `<span>${packedLabel}</span>` : ''}
    <button class="btn btn-ghost" id="fboPrintSelectedBoxes" data-fbo-print="selected" disabled>Печать выбранных</button>
    ${rows.some(canPrintFboPackage) ? '<button class="btn btn-ghost" data-fbo-print="all">Печать всех QR</button>' : ''}
  </div>` + (visible.length ? visible.map(({box,index})=>`
    <div class="fbo-package-row">
      ${canPrintFboPackage(box) ? `<label class="fbo-package-choice"><input type="checkbox" data-fbo-box="${index}"
        aria-label="Выбрать короб ${escapeHtml(String(box.packageId || index+1))}" ${supply.selectedPackages.has(index)?'checked':''}></label>` : ''}
      <details class="fbo-package"><summary>
        <strong>${box.packageId?'Короб №'+escapeHtml(String(box.packageId)):'Короб без номера'}</strong>
        <span>${fboCount(packedByBox[index])} шт.</span>
      </summary>
      ${canPrintFboPackage(box) ? `<p>Код для QR <span class="mono">${escapeHtml(box.packageCode)}</span></p>` : ''}
      ${box.barcodes.length ? `<ul>${box.barcodes.map(item=>`<li><span class="mono">${escapeHtml(String(item.barcode||'—'))}</span> · ${fboCount(item.quantity)} шт.</li>`).join('')}</ul>` : '<p>Состав упаковки отсутствует.</p>'}
      </details>
      ${canPrintFboPackage(box) ? `<button class="btn btn-ghost" data-fbo-print="${index}">Печать QR</button>` : ''}
    </div>`).join('') : '<p class="fbo-message">По запросу ничего не найдено.</p>');
}
function updateFboPackageSelection(){
  const visible = [...fboById('fboDetailBody').querySelectorAll('[data-fbo-box]')];
  const checked = visible.filter(input=>input.checked).length;
  const master = fboById('fboSelectVisibleBoxes');
  if(master){
    master.checked = checked===visible.length;
    master.indeterminate = checked>0 && checked<visible.length;
  }
  const print = fboById('fboPrintSelectedBoxes');
  if(print){
    const count = fboOpenSupply.selectedPackages.size;
    print.disabled = count===0;
    print.textContent = count ? `Печать выбранных (${count})` : 'Печать выбранных';
  }
}
function printFboPackageLabels(selection){
  const supply = fboOpenSupply;
  const boxes = supply?.sections.package?.rows || [];
  const selected = (selection==='all' ? boxes
    : selection==='selected' ? boxes.filter((box,index)=>supply.selectedPackages.has(index))
    : [boxes[Number(selection)]]).filter(canPrintFboPackage);
  if(!selected.length) return;
  if(typeof QRCode!=='function'){ toast('Не удалось загрузить печать QR. Обновите страницу.'); return; }
  const win = window.open('','_blank','width=620,height=760');
  if(!win){ toast('Разрешите открывать окна для печати QR.'); return; }
  try{
    win.opener = null;
    const printDoc = win.document;
    printDoc.title = `QR грузомест · Поставка №${supply.id}`;
    const style = printDoc.createElement('style');
    style.textContent = 'body{font:14px sans-serif;margin:0;color:#000}section{text-align:center;padding:4mm;break-after:page;page-break-after:always}section:last-child{break-after:auto;page-break-after:auto}canvas{width:40mm;height:40mm;image-rendering:pixelated}p{margin:2mm 0;overflow-wrap:anywhere}button{margin:12px}@media print{button{display:none}}';
    printDoc.head.append(style);
    const button = printDoc.createElement('button');
    button.type = 'button';
    button.textContent = 'Печать';
    button.addEventListener('click',()=>win.print());
    printDoc.body.append(button);
    for(const box of selected){
      const label = printDoc.createElement('section');
      const qr = printDoc.createElement('div');
      new QRCode(qr,{text:box.packageCode,width:320,height:320});
      const canvas = qr.querySelector('canvas');
      if(!canvas) throw new Error('QR не сформирован');
      const copy = printDoc.createElement('canvas');
      copy.width = canvas.width;
      copy.height = canvas.height;
      copy.getContext('2d').drawImage(canvas,0,0);
      const caption = printDoc.createElement('p');
      caption.textContent = 'Поставка №'+supply.id+(box.packageId?' · Грузоместо №'+box.packageId:'');
      label.append(copy,caption);
      printDoc.body.append(label);
    }
    win.focus();
    win.print();
  }catch(error){
    win.close();
    toast('Не удалось сформировать QR-этикетку. Проверьте код в кабинете WB.');
  }
}

fboById('fboClient').addEventListener('change',()=>{
  fboPage = 0;
  renderFboList();
  if(!fboListCache.has(fboById('fboClient').value)) void loadFboList();
});
fboById('fboRefresh').addEventListener('click',()=>loadFboList());
for(const id of ['fboSearch','fboStatus','fboFrom','fboTill']){
  fboById(id).addEventListener('input',()=>{ fboPage = 0; renderFboList(); });
}
fboById('fboList').addEventListener('click',event=>{
  const action = event.target.closest('[data-fbo-list]')?.dataset.fboList;
  if(action==='older' || action==='retry'){
    const state = fboListCache.get(fboById('fboClient').value);
    void loadFboList(action==='older' || state?.retryAppend);
  }else if(action==='prev' || action==='next'){
    fboPage += action==='prev' ? -1 : 1;
    renderFboList();
  }
});
fboById('fboBack').addEventListener('click',()=>closeFboSupply(true));
fboById('fboGoodsSearch').addEventListener('input',renderFboSupplyPanel);
fboById('fboGoodsExport').addEventListener('click',exportFboGoods);
fboById('fboPackageSearch').addEventListener('input',renderFboSupplyPanel);
fboById('fboPackageRefresh').addEventListener('click',()=>{
  if(fboOpenSupply && !fboOpenSupply.isPreorderID) void loadFboSupplySection('package');
});
fboById('fboDetailBody').addEventListener('change',event=>{
  if(fboOpenSupply?.tab!=='package') return;
  const input = event.target;
  const isMaster = input.id==='fboSelectVisibleBoxes';
  if(!isMaster && input.dataset.fboBox===undefined) return;
  const rows = isMaster ? fboById('fboDetailBody').querySelectorAll('[data-fbo-box]') : [input];
  const selected = fboOpenSupply.selectedPackages;
  for(const box of rows){
    box.checked = input.checked;
    const index = Number(box.dataset.fboBox);
    if(box.checked) selected.add(index);
    else selected.delete(index);
  }
  updateFboPackageSelection();
});
fboById('fboSupplyView').addEventListener('click',event=>{
  if(!fboOpenSupply) return;
  const tab = event.target.closest('[data-fbo-section]')?.dataset.fboSection;
  if(tab && tab!==fboOpenSupply.tab) selectFboSupplyTab(tab);
  const retry = event.target.closest('[data-fbo-retry]')?.dataset.fboRetry;
  if(retry) void loadFboSupplySection(retry,fboOpenSupply.sections[retry]?.retryAppend);
  if(event.target.closest('[data-fbo-detail="more"]')) void loadFboSupplySection('goods',true);
  const print = event.target.closest('[data-fbo-print]')?.dataset.fboPrint;
  if(print!==undefined) printFboPackageLabels(print);
});
