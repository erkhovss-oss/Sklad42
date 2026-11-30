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
  fboOpenSupply = null;
  if(fboById('fboDialog').open) fboById('fboDialog').close();
  for(const id of ['fboList','fboDetailBody','fboDetailClient','fboDetailTitle','fboListInfo']){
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
    openFboSupply(clientId,page[Number(button.dataset.fboRow)]);
  }));
}

function openFboSupply(clientId, row){
  const ref = fboSupplyRef(row);
  if(!ref) return;
  fboOpenSupply = { ...ref, clientId, row, tab:'details', sections:{} };
  renderFboSupply();
  fboById('fboDialog').showModal();
  void loadFboSupplySection();
}
async function loadFboSupplySection(append = false){
  const supply = fboOpenSupply;
  const tab = supply.tab;
  const section = supply.sections[tab] ||= { rows:[], nextOffset:null };
  if(section.loading || (append && section.nextOffset===null)) return;
  section.loading = true;
  section.error = '';
  section.retryAppend = append;
  renderFboSupply();
  try{
    const {clientId,id,isPreorderID} = supply;
    const data = await fboRequest({ action:tab, clientId, id, isPreorderID, offset:append?section.nextOffset:0 });
    if(tab==='details') section.detail = data.detail;
    else section.rows = append ? [...section.rows,...data.rows] : data.rows;
    section.nextOffset = data.nextOffset ?? null;
    section.ready = true;
  }catch(error){
    section.error = error.message;
  }finally{
    section.loading = false;
    if(fboOpenSupply===supply) renderFboSupply();
  }
}
function renderFboSupply(){
  const supply = fboOpenSupply;
  if(!supply) return;
  const details = supply.sections.details?.detail;
  const section = supply.sections[supply.tab];
  fboById('fboDetailTitle').textContent = `${supply.isPreorderID?'Заявка':'Поставка'} №${supply.id}`;
  fboById('fboDetailClient').textContent = clients.find(client=>client.id===supply.clientId)?.name || '';
  fboById('fboDetailStatus').innerHTML = fboStatusBadge(details?.statusID ?? supply.row.statusID);
  fboById('fboPackageTab').hidden = supply.isPreorderID;
  fboById('fboDialog').querySelectorAll('[data-fbo-section]').forEach(button=>{
    button.setAttribute('aria-pressed',String(button.dataset.fboSection===supply.tab));
  });
  const content = fboById('fboDetailBody');
  const error = section?.error
    ? `<div class="fbo-message" role="alert">${escapeHtml(section.error)} <button class="btn btn-ghost" data-fbo-detail="retry">Повторить</button></div>` : '';
  const loading = section?.loading ? '<p class="fbo-message" role="status">Загрузка данных WB…</p>' : '';
  let sectionHtml = '';
  if(section?.ready){
    if(supply.tab==='details') sectionHtml = renderFboSupplyDetails(section.detail);
    else if(supply.tab==='goods') sectionHtml = renderFboSupplyGoods(section);
    else sectionHtml = renderFboSupplyPackages(section.rows);
  }
  content.innerHTML = sectionHtml + error + loading;
}
function renderFboSupplyDetails(detail){
  const dates = [
    ['Создана', fboFormatDate(detail.createDate, fboDateTime)],
    ['Плановая отгрузка', fboFormatDate(detail.supplyDate)],
    ['Фактическая отгрузка', fboFormatDate(detail.factDate, fboDateTime)],
    ['Статус обновлён', fboFormatDate(detail.updatedDate, fboDateTime)]
  ];
  const warehouses = [
    ['Склад назначения', detail.warehouseName],
    ['Фактический склад', detail.actualWarehouseName],
    ['Транзитный склад', detail.transitWarehouseName]
  ];
  const counters = [
    ['Заявлено', detail.quantity], ['Выгружено', detail.unloadingQuantity],
    ['Принято', detail.acceptedQuantity], ['Готово к продаже',detail.readyForSaleQuantity],
    ['Расхождения',detail.discrepancies], ['Обезличено',detail.depersonalizedQuantity]
  ];
  return `
    <div class="fbo-metrics">${counters.map(([label,value])=>`<div><span>${label}</span><strong>${fboCount(value)}</strong></div>`).join('')}</div>
    <dl class="fbo-fields">${[...warehouses,...dates].map(([label,value])=>`<div><dt>${label}</dt><dd>${escapeHtml(String(value||'—'))}</dd></div>`).join('')}</dl>
    ${detail.rejectReason ? `<p class="fbo-message" role="status">Причина отказа: ${escapeHtml(String(detail.rejectReason))}</p>` : ''}`;
}
function renderFboSupplyGoods(section){
  if(!section.rows.length) return '<p class="fbo-message">WB пока не передал список товаров.</p>';
  return `<div class="fbo-table-wrap"><table class="fbo-table">
    <thead><tr><th>Артикул</th><th>Штрихкод</th><th>КИЗ</th><th>Заявлено</th><th>Выгружено</th><th>Принято</th><th>К продаже</th></tr></thead>
    <tbody>${section.rows.map(good=>`<tr>
      <td><strong>${escapeHtml(String(good.vendorCode||'—'))}</strong>
        <div class="fbo-muted">${escapeHtml([good.nmID,good.techSize,good.color].filter(Boolean).join(' · '))}</div></td>
      <td class="mono">${escapeHtml(String(good.barcode||'—'))}</td>
      <td>${good.needKiz===true?'Требуется':good.needKiz===false?'Нет':'—'}</td>
      <td>${fboCount(good.quantity)}</td><td>${fboCount(good.unloadingQuantity)}</td>
      <td>${fboCount(good.acceptedQuantity)}</td><td>${fboCount(good.readyForSaleQuantity)}</td>
    </tr>`).join('')}</tbody></table></div>
    ${section.nextOffset!==null ? `<div class="fbo-list-footer"><button class="btn btn-ghost" data-fbo-detail="more" ${section.loading?'disabled':''}>Загрузить ещё товары</button></div>` : ''}`;
}
function renderFboSupplyPackages(rows){
  if(!rows.length) return '<p class="fbo-message">WB пока не передал данные об упаковке.</p>';
  return rows.map(box=>`<details class="fbo-package"><summary>
    <strong>${box.packageId?'Грузоместо №'+escapeHtml(String(box.packageId)):'Грузоместо'}</strong>
    <span class="mono">${escapeHtml(String(box.packageCode||''))}</span><span>${fboCount(box.quantity)} шт.</span>
  </summary>${box.barcodes.length ? `<ul>${box.barcodes.map(row=>`<li><span class="mono">${escapeHtml(String(row.barcode||'—'))}</span> · ${fboCount(row.quantity)} шт.</li>`).join('')}</ul>` : '<p>Состав упаковки отсутствует.</p>'}</details>`).join('');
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
fboById('fboDialog').addEventListener('click',event=>{
  const tab = event.target.closest('[data-fbo-section]')?.dataset.fboSection;
  if(tab && fboOpenSupply){
    fboOpenSupply.tab = tab;
    renderFboSupply();
    const section = fboOpenSupply.sections[tab];
    if(!section?.ready && !section?.loading) void loadFboSupplySection();
  }
  const action = event.target.closest('[data-fbo-detail]')?.dataset.fboDetail;
  if(action && fboOpenSupply){
    const section = fboOpenSupply.sections[fboOpenSupply.tab];
    void loadFboSupplySection(action==='more' || section?.retryAppend);
  }
});
fboById('fboDialog').addEventListener('close',()=>{ fboOpenSupply = null; });
