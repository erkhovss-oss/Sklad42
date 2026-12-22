// ---------- DDS (движение денежных средств) ----------
const MANUAL_DDS_PREFIX = 'DDS-';
const DDS_PAYROLL_CATEGORIES = new Set(['Зарплата сотрудникам', 'ФОТ склада', 'ФОТ администрации', 'ФОТ отдела продаж']);
let ddsExpenseLabels = new Map();
let ddsExpenseLabelsReady = false;
let ddsExpenseRenameBusy = false;
function ddsCategoryLabel(type, category){
  return (type==='expense' && ddsExpenseLabels.get(category)) || category || 'Без категории';
}
async function loadDdsExpenseLabels(){
  const user = currentUser;
  const {data,error} = await sb.from('dds_expense_category_labels').select('category,label');
  if(currentUser!==user) return;
  if(error){ console.error(error); ddsExpenseLabelsReady=false; return; }
  ddsExpenseLabels = new Map(data.map(row=>[row.category,row.label]));
  ddsExpenseLabelsReady = true;
}
function canRenameDdsExpense(category){
  return ddsExpenseLabelsReady && ddsExpenseLabels.has(category) && hasPermission('dds') && hasFullWarehouseAccess();
}
async function renameDdsExpenseCategory(rowIndex){
  const row = ddsMonthReport?.rows[rowIndex];
  const category = row?.category;
  if(row?.type!=='expense' || !canRenameDdsExpense(category) || ddsExpenseRenameBusy) return;
  const old = ddsCategoryLabel('expense',category);
  const input = prompt('Новое название статьи расходов (для всех периодов):',old);
  if(input===null) return;
  const label = input.trim();
  if(!label || label.length>120){ toast('Введите название от 1 до 120 символов'); return; }
  if(label===old) return;
  if([...ddsExpenseLabels].some(([key,value])=>key!==category && value.toLocaleLowerCase('ru')===label.toLocaleLowerCase('ru'))){
    toast('Статья с таким названием уже существует'); return;
  }
  ddsExpenseRenameBusy=true;
  const user = currentUser;
  try{
    const {data,error} = await sb.from('dds_expense_category_labels').update({label}).eq('category',category).eq('label',old).select('category,label').single();
    if(currentUser!==user) return;
    if(error || !data) throw error || new Error('Название не сохранено');
    ddsExpenseLabels.set(data.category,data.label);
    updateDdsCategoryOptions();
    renderDdsTable();
    renderDdsMonthGrid();
    toast('Название статьи сохранено');
  }catch(error){
    console.error(error);
    if(currentUser!==user) return;
    toast(error?.code==='23505' ? 'Статья с таким названием уже существует' : 'Не удалось сохранить название. Обновите страницу и попробуйте снова.');
    await loadDdsExpenseLabels();
    if(currentUser===user){ updateDdsCategoryOptions(); renderDdsTable(); renderDdsMonthGrid(); }
  }finally{ ddsExpenseRenameBusy=false; }
}
async function loadDdsEntries(){
  await loadDdsExpenseLabels();
  const { data, error } = await sb.from('dds_entries').select('*').order('date',{ascending:false}).limit(50000);
  if(error){ console.error(error); return; }
  ddsEntries = data.map(mapDdsEntry);
}
function mapDdsEntry(d){
  return {
    id:d.id, type:d.type, category:d.category, amount:Number(d.amount), description:d.description||'',
    clientId:d.client_id, clientName:d.client_name||'', date:d.date, warehouseId:d.warehouse_id||'MAIN', createdAt:d.created_at,
    employeeName:d.employee_name||'', payeeEmployeeId:d.payee_employee_id||null, payeeEmployeeName:d.payee_employee_name||''
  };
}
function updateDdsCategoryOptions(){
  const typeSelect = document.getElementById('ddsType');
  const catSelect = document.getElementById('ddsCategory');
  if(!typeSelect || !catSelect) return;
  const cats = DDS_CATEGORIES[typeSelect.value] || [];
  const previous = catSelect.value;
  catSelect.innerHTML = cats.map(c=>`<option value="${escapeHtml(c)}">${escapeHtml(ddsCategoryLabel(typeSelect.value,c))}</option>`).join('');
  if(cats.includes(previous)) catSelect.value=previous;
}
function renderDdsClientSelect(){
  const select = document.getElementById('ddsClient');
  if(!select) return;
  const prev = select.value;
  select.innerHTML = `<option value="">Без привязки к клиенту</option>` + clients.map(c=>`<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
  if(clients.find(c=>c.id===prev)) select.value = prev;
}
function ddsWarehouseOptions(selectedId='MAIN'){
  return warehouses.map(w=>`<option value="${escapeHtml(w.id)}" ${w.id===selectedId?'selected':''}>${escapeHtml(w.name)}</option>`).join('');
}
function renderDdsWarehouseSelect(){
  const select = document.getElementById('ddsWarehouse');
  if(!select) return;
  if(!hasFullWarehouseAccess()){
    select.innerHTML = `<option value="${myWarehouseId()}">${escapeHtml(warehouseName(myWarehouseId()))}</option>`;
    select.value = myWarehouseId();
    select.disabled = true;
  } else {
    const previousId = select.value;
    select.innerHTML = ddsWarehouseOptions(warehouses.some(w=>w.id===previousId) ? previousId : 'MAIN');
    select.disabled = false;
  }
}
function renderDds(){
  document.getElementById('ddsStorageIncomeBtn').disabled = staffSectionLoads?.storageHistory.pending === true;
  renderDdsClientSelect();
  renderDdsWarehouseSelect();
  updateDdsCategoryOptions();
  const dateInput = document.getElementById('ddsDate');
  if(dateInput && !dateInput.value) dateInput.value = new Date().toISOString().slice(0,10);
  const invoiceClientSelect = document.getElementById('invoiceClient');
  if(invoiceClientSelect){
    const prev = invoiceClientSelect.value;
    invoiceClientSelect.innerHTML = clients.map(c=>`<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
    if(clients.some(c=>c.id===prev)) invoiceClientSelect.value = prev;
  }
  setInvoicePeriod('month', true);
  document.getElementById('tochkaPanelWrap').innerHTML = renderTochkaPanel();
  renderDdsTable();
  if(!document.getElementById('ddsMonthView').hidden) void loadDdsMonth();
}
function renderTochkaPanel(){
  return `
    <div class="panel" style="padding:16px 20px;margin-bottom:18px">
      <div style="display:flex;justify-content:space-between;align-items:center;cursor:pointer" onclick="toggleTochkaSettings()">
        <div style="font-size:13px;font-weight:600">🏦 Точка Банк — подтянуть выписку</div>
        <span style="font-size:12px;color:var(--ink-faint)">${tochkaSettingsOpen?'▲':'▼'}</span>
      </div>
      ${tochkaSettingsOpen ? `
        <div style="margin-top:14px">
          <div style="font-size:12px;color:var(--ink-faint);margin-bottom:10px">Токен выпускается в личном кабинете Точки (JWT для личного использования). CustomerCode и AccountId — тоже оттуда, либо через методы Get Customers List / Get Accounts List.</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
            <input class="search" id="tochkaToken" type="password" placeholder="JWT-токен" style="flex:1;min-width:220px" value="${escapeHtml(tochkaSettings.token||'')}">
            <input class="search mono" id="tochkaCustomerCode" placeholder="CustomerCode" style="width:150px" value="${escapeHtml(tochkaSettings.customerCode||'')}">
            <input class="search mono" id="tochkaAccountId" placeholder="AccountId" style="width:220px" value="${escapeHtml(tochkaSettings.accountId||'')}">
          </div>
          <button class="btn btn-ghost" onclick="saveTochkaSettings()">Сохранить настройки</button>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;padding-top:14px;border-top:1px solid var(--line);align-items:flex-end">
            <div><div class="eyebrow" style="margin-bottom:6px">С даты</div><input class="search" id="tochkaDateFrom" type="date" style="width:160px"></div>
            <div><div class="eyebrow" style="margin-bottom:6px">По дату</div><input class="search" id="tochkaDateTo" type="date" style="width:160px"></div>
            <button class="btn btn-accent" onclick="fetchTochkaStatement()">📥 Подтянуть выписку</button>
          </div>
        </div>
      ` : ''}
    </div>
  `;
}
async function createDdsEntry(button){
  const type = document.getElementById('ddsType').value;
  const category = document.getElementById('ddsCategory').value;
  const amount = Math.max(0, parseFloat(document.getElementById('ddsAmount').value) || 0);
  const date = document.getElementById('ddsDate').value || new Date().toISOString().slice(0,10);
  const clientId = document.getElementById('ddsClient').value;
  const warehouseId = document.getElementById('ddsWarehouse').value || myWarehouseId() || 'MAIN';
  const description = document.getElementById('ddsDescription').value.trim();
  if(!Number.isFinite(amount) || !amount){ toast('Укажите сумму'); return; }
  button.disabled = true;
  try{
    await saveDdsEntry({type,category,amount,date,clientId,warehouseId,description});
    if(document.getElementById('ddsAmount').valueAsNumber===amount) document.getElementById('ddsAmount').value = '';
    if(document.getElementById('ddsDescription').value.trim()===description) document.getElementById('ddsDescription').value = '';
  }catch(error){ console.error(error); toast('Не удалось сохранить операцию в базе'); }
  finally{ button.disabled = false; }
}
async function saveDdsEntry({type,category,amount,date,clientId,warehouseId,description,payee}){
  const client = clients.find(c=>c.id===clientId);
  const row = {id:MANUAL_DDS_PREFIX+crypto.randomUUID(),type,category,amount,description,client_id:client?.id||null,client_name:client?.name||null,
    date,warehouse_id:myWarehouseId()||warehouseId||'MAIN',employee_id:currentUser?.id||null,employee_name:currentUser?.name||null,...payee};
  const {error} = await sb.from('dds_entries').insert(row);
  if(error) throw error;
  const entry = mapDdsEntry({...row,created_at:new Date().toISOString()});
  ddsEntries.unshift(entry);
  renderDdsTable();
  toast(`${type==='income'?'Приход':'Расход'} добавлен: ${amount.toFixed(2)} ₽`);
  return entry;
}
async function writeDdsManualEntry(query, entry, checkPayee=false){
  if(!hasPermission('dds') || !entry.id.startsWith(MANUAL_DDS_PREFIX) || (myWarehouseId() && entry.warehouseId!==myWarehouseId())){
    throw new Error('Операция недоступна');
  }
  query = query.eq('id',entry.id).eq('amount',entry.amount).eq('category',entry.category).eq('date',entry.date);
  query = entry.warehouseId==='MAIN' ? query.or('warehouse_id.eq.MAIN,warehouse_id.is.null') : query.eq('warehouse_id',entry.warehouseId);
  query = entry.description ? query.eq('description',entry.description) : query.or('description.is.null,description.eq.');
  if(checkPayee || entry.payeeEmployeeId){
    query = entry.payeeEmployeeId ? query.eq('payee_employee_id',entry.payeeEmployeeId) : query.is('payee_employee_id',null);
  }
  const {data,error} = await query.select('id').maybeSingle();
  if(error) throw error;
  if(!data) throw new Error('Операция изменилась. Закройте окно и обновите таблицу');
}
async function updateDdsManualEntry(entry, changes, payee){
  await writeDdsManualEntry(sb.from('dds_entries').update({...changes,...payee}),entry,!!payee);
  const updated = {...entry,...changes};
  if(payee){
    updated.payeeEmployeeId = payee.payee_employee_id;
    updated.payeeEmployeeName = payee.payee_employee_name || '';
  }
  const index = ddsEntries.findIndex(row=>row.id===entry.id);
  if(index>=0) ddsEntries[index] = updated;
  else ddsEntries.unshift(updated);
  renderDdsTable();
  toast('Операция обновлена');
  return updated;
}
async function deleteDdsEntry(id){
  if(!await customConfirm('Удалить эту операцию?')) return;
  ddsEntries = ddsEntries.filter(d=>d.id!==id);
  toast('Операция удалена');
  renderDdsTable();
  sb.from('dds_entries').delete().eq('id', id).then(({error})=>{
    if(error){ console.error(error); toast('Не удалось удалить в базе'); }
  });
}
async function loadTochkaSettings(){
  const { data, error } = await sb.from('bank_settings').select('*').eq('id','tochka').maybeSingle();
  if(error){ console.error(error); return; }
  if(data) tochkaSettings = { token:data.token||'', customerCode:data.customer_code||'', accountId:data.account_id||'' };
}
function toggleTochkaSettings(){
  tochkaSettingsOpen = !tochkaSettingsOpen;
  renderDds();
}
function saveTochkaSettings(){
  const token = document.getElementById('tochkaToken').value.trim();
  const customerCode = document.getElementById('tochkaCustomerCode').value.trim();
  const accountId = document.getElementById('tochkaAccountId').value.trim();
  tochkaSettings = { token, customerCode, accountId };
  toast('Настройки Точка Банка сохранены');
  sb.from('bank_settings').upsert({id:'tochka', token, customer_code:customerCode, account_id:accountId}).then(({error})=>{
    if(error){ console.error(error); toast('Не удалось сохранить настройки в базе'); }
  });
}
async function fetchTochkaStatement(){
  if(!tochkaSettings.token || !tochkaSettings.accountId){ toast('Сначала сохраните токен и AccountId'); return; }
  const dateFrom = document.getElementById('tochkaDateFrom').value;
  const dateTo = document.getElementById('tochkaDateTo').value;
  if(!dateFrom || !dateTo){ toast('Укажите период выписки'); return; }
  toast('Запрашиваем выписку у Точка Банка… это может занять до 10-15 секунд');
  try{
    const { data, error } = await sb.functions.invoke('tochka-bank-ts', { body: { dateFrom, dateTo } });
    if(error){ toast('Точка: ' + await extractFnErrorMessage(error)); return; }
    if(data && data.error){ toast('Точка: ' + data.error); return; }
    const transactions = data.transactions || [];
    let created = 0, skipped = 0;
    transactions.forEach(t=>{
      const id = 'BANK-' + t.id;
      if(ddsEntries.find(d=>d.id===id)){ skipped++; return; }
      const entry = {
        id, type: t.isCredit ? 'income' : 'expense',
        category: t.isCredit ? 'Банк (не разобрано)' : 'Прочие расходы',
        amount: t.amount, description: t.description || t.counterparty || '',
        clientId: null, clientName: t.counterparty || '', date: t.date, createdAt: new Date().toISOString()
      };
      ddsEntries.unshift(entry);
      created++;
      sb.from('dds_entries').insert({id, type:entry.type, category:entry.category, amount:entry.amount, description:entry.description, client_id:null, client_name:entry.clientName||null, date:entry.date, employee_id: currentUser?currentUser.id:null, employee_name: currentUser?currentUser.name:null}).then(({error})=>{
        if(error) console.error(error);
      });
    });
    toast(`Загружено из банка: ${created} новых операций${skipped?`, уже было ${skipped}`:''}`);
    renderDdsTable();
  }catch(e){
    toast('Не удалось вызвать серверную функцию — она развёрнута в Supabase?');
  }
}
function editDdsCategory(id){
  const entry = ddsEntries.find(d=>d.id===id);
  if(!entry) return;
  const cats = DDS_CATEGORIES[entry.type] || [];
  const options = cats.map((c,i)=>`${i+1}. ${ddsCategoryLabel(entry.type,c)}`).join('\n');
  const choice = prompt(`Выберите новую категорию для «${entry.description||ddsCategoryLabel(entry.type,entry.category)}»:\n${options}\n\nВведите номер:`, '');
  const idx = parseInt(choice) - 1;
  if(idx>=0 && idx<cats.length){
    entry.category = cats[idx];
    renderDdsTable();
    sb.from('dds_entries').update({category:entry.category}).eq('id', id).then(({error})=>{
      if(error){ console.error(error); toast('Не удалось сохранить в базе'); }
    });
  }
}

// Быстрые периоды для счёта и «Хранения». Возвращает {from,to} в формате YYYY-MM-DD (локальная дата, без сдвига по UTC)
function periodRange(kind){
  const ymd = d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  const now = new Date(); const y = now.getFullYear(), m = now.getMonth();
  if(kind==='week' || kind==='prevweek'){
    const dow = (now.getDay()+6)%7; // понедельник = 0
    const mon = new Date(y, m, now.getDate()-dow-(kind==='prevweek'?7:0));
    const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate()+6);
    return {from:ymd(mon), to:ymd(sun)};
  }
  if(kind==='h1') return {from:ymd(new Date(y,m,1)), to:ymd(new Date(y,m,15))};
  if(kind==='h2') return {from:ymd(new Date(y,m,16)), to:ymd(new Date(y,m+1,0))};
  if(kind==='prevmonth') return {from:ymd(new Date(y,m-1,1)), to:ymd(new Date(y,m,0))};
  return {from:ymd(new Date(y,m,1)), to:ymd(new Date(y,m+1,0))};
}
function setInvoicePeriod(kind, onlyIfEmpty){
  const f = document.getElementById('invoiceFrom'), t = document.getElementById('invoiceTo');
  if(!f || !t) return;
  if(onlyIfEmpty && f.value && t.value) return;
  const r = periodRange(kind); f.value = r.from; t.value = r.to;
}
function generateClientInvoice(){
  const clientId = document.getElementById('invoiceClient').value;
  const periodStart = document.getElementById('invoiceFrom').value;
  const periodEnd = document.getElementById('invoiceTo').value;
  if(!periodStart || !periodEnd){ toast('Укажите период: с какой и по какую дату'); return; }
  if(periodStart > periodEnd){ toast('Дата «с» позже даты «по»'); return; }
  const client = clients.find(c=>c.id===clientId);
  if(!client){ toast('Клиент не найден'); return; }
  const rows = ddsEntries.filter(d=>d.type==='income' && d.clientId===clientId && d.date>=periodStart && d.date<=periodEnd);
  if(!rows.length){ toast('За этот период по клиенту нет ни одной операции прихода'); return; }

  const byCategory = {};
  rows.forEach(r=>{ byCategory[r.category] = (byCategory[r.category]||0) + r.amount; });
  const total = rows.reduce((s,r)=>s+r.amount,0);

  let wh = getWarehouseInfo();
  if(!wh.name){
    editWarehouseInfo();
    wh = getWarehouseInfo();
    if(!wh.name) wh.name = 'ТелеПак';
  }

  const fmtD = x=>new Date(x+'T00:00:00').toLocaleDateString('ru-RU');
  const monthName = periodStart===periodEnd ? fmtD(periodStart) : `период ${fmtD(periodStart)} — ${fmtD(periodEnd)}`;
  const today = new Date();
  const dateStr = today.toLocaleDateString('ru-RU', {day:'2-digit', month:'long', year:'numeric'});

  const win = window.open('', '_blank');
  if(!win){ toast('Браузер заблокировал открытие окна — разрешите всплывающие окна для этого сайта и попробуйте снова'); return; }
  win.document.write(`
    <!DOCTYPE html><html><head><meta charset="utf-8"><title>Счёт — ${monthName}</title>
    <style>
      body{font-family:Arial,sans-serif;padding:40px;color:#111;max-width:850px;margin:0 auto;line-height:1.5}
      h1{text-align:center;font-size:18px;margin-bottom:4px}
      .sub{text-align:center;color:#555;margin-bottom:24px}
      table{width:100%;border-collapse:collapse;margin-top:16px}
      th,td{border:1px solid #333;padding:7px;font-size:13px;text-align:left}
      th{background:#f2f2f2}
      td.num,th.num{text-align:right}
      tr.total td{font-weight:bold;background:#f7f7f7}
      .sign{margin-top:60px;display:flex;justify-content:space-between;gap:40px}
      .sign > div{width:100%}
      .line{border-bottom:1px solid #333;margin-top:44px;margin-bottom:4px}
      .small{font-size:11px;color:#666}
      @media print{ body{padding:20px} }
    </style></head><body>
      <h1>СЧЁТ ЗА УСЛУГИ ФУЛФИЛМЕНТА</h1>
      <div class="sub">${monthName} · составлен ${dateStr}</div>
      <p><b>Исполнитель:</b> ${wh.name}${companySettings.inn?` (ИНН ${companySettings.inn}${companySettings.kpp?`, КПП ${companySettings.kpp}`:''})`:''}</p>
      ${companySettings.legalAddress?`<p style="margin-top:-10px"><span class="small">${companySettings.legalAddress}</span></p>`:''}
      ${companySettings.bankDetails?`<p style="margin-top:-10px"><span class="small">${companySettings.bankDetails.replace(/\n/g,'<br>')}</span></p>`:''}
      <p><b>Заказчик:</b> ${client.name}${client.inn?` (ИНН ${client.inn}${client.kpp?`, КПП ${client.kpp}`:''})`:''}</p>
      ${client.legalAddress?`<p style="margin-top:-10px"><span class="small">${client.legalAddress}</span></p>`:''}
      <table>
        <thead><tr><th>№</th><th>Статья</th><th class="num">Сумма, ₽</th></tr></thead>
        <tbody>
          ${Object.entries(byCategory).map(([cat,sum],idx)=>`
            <tr><td>${idx+1}</td><td>${cat}</td><td class="num">${sum.toFixed(2)}</td></tr>
          `).join('')}
          <tr class="total"><td colspan="2">Итого к оплате</td><td class="num">${total.toFixed(2)} ₽</td></tr>
        </tbody>
      </table>
      <div class="sign">
        <div>
          <div class="line"></div>
          <div class="small">Исполнитель ${companySettings.directorName?`(${companySettings.directorName})`:''}</div>
        </div>
        <div>
          <div class="line"></div>
          <div class="small">Заказчик ${client.directorName?`(${client.directorName})`:''}</div>
        </div>
      </div>
    </body></html>
  `);
  win.document.close();
}
function generateStorageIncome(){
  let created = 0, updated = 0, skipped = 0;
  storageHistoryRows.forEach(row=>{
    const cost = Number(row.cost) || 0;
    if(cost <= 0){ skipped++; return; }
    const id = `STORAGE-${row.client_id}-${row.day}`;
    const client = clients.find(c=>c.id===row.client_id);
    const existing = ddsEntries.find(d=>d.id===id);
    if(existing){
      if(Math.abs(existing.amount - cost) > 0.01){
        existing.amount = cost;
        updated++;
        sb.from('dds_entries').update({amount:cost}).eq('id', id).then(({error})=>{ if(error) console.error(error); });
      }
    } else {
      const description = `Автоматически из «Хранения» за ${new Date(row.day).toLocaleDateString('ru-RU')}`;
      const entry = {id, type:'income', category:'Хранение', amount:cost, description, clientId:row.client_id, clientName: client?client.name:'', date: row.day, createdAt:new Date().toISOString()};
      ddsEntries.push(entry);
      created++;
      sb.from('dds_entries').insert({id, type:'income', category:'Хранение', amount:cost, description, client_id:row.client_id, client_name: client?client.name:null, date: row.day}).then(({error})=>{
        if(error) console.error(error);
      });
    }
  });
  toast(`Приход по хранению: создано ${created}, обновлено ${updated}${skipped?`, пропущено (нулевая стоимость) ${skipped}`:''}`);
  renderDdsTable();
}
function renderDdsTable(){
  const q = (document.getElementById('ddsSearch').value || '').toLowerCase();
  const typeFilter = document.getElementById('ddsFilterType').value;
  const visibleDds = hasFullWarehouseAccess() ? ddsEntries : ddsEntries.filter(d=>(d.warehouseId||'MAIN')===myWarehouseId());
  const rows = visibleDds.filter(d=>
    (!typeFilter || d.type===typeFilter) &&
    (!q || ddsCategoryLabel(d.type,d.category).toLowerCase().includes(q) || (d.category||'').toLowerCase().includes(q) || d.description.toLowerCase().includes(q) || (d.clientName||'').toLowerCase().includes(q))
  );
  const income = rows.filter(d=>d.type==='income').reduce((a,d)=>a+d.amount,0);
  const expense = rows.filter(d=>d.type==='expense').reduce((a,d)=>a+d.amount,0);
  document.getElementById('ddsStats').innerHTML = `
    <div class="stat"><div class="val" style="color:var(--ok)">+${income.toFixed(0)} ₽</div><div class="lbl">Приход</div></div>
    <div class="stat"><div class="val" style="color:var(--warn)">−${expense.toFixed(0)} ₽</div><div class="lbl">Расход</div></div>
    <div class="stat"><div class="val" style="color:${(income-expense)>=0?'var(--ok)':'var(--warn)'}">${(income-expense).toFixed(0)} ₽</div><div class="lbl">Баланс</div></div>
  `;
  const wrap = document.getElementById('ddsTableWrap');
  if(!rows.length){
    wrap.innerHTML = `<div class="panel empty">Операций пока нет</div>`;
    return;
  }
  const visibleIds = rows.map(d=>d.id);
  ddsSelected = ddsSelected.filter(id=>visibleIds.includes(id));
  const allSelected = ddsSelected.length>0 && visibleIds.every(id=>ddsSelected.includes(id));
  wrap.innerHTML = `
    ${ddsSelected.length ? `
      <div class="panel" style="padding:10px 16px;margin-bottom:10px;display:flex;align-items:center;gap:12px;background:var(--warn-bg);flex-wrap:wrap">
        <span style="font-size:13px;font-weight:600">Выбрано: ${ddsSelected.length}</span>
        <button class="btn btn-ghost" style="color:var(--warn)" onclick="deleteSelectedDdsEntries()">Удалить выбранные</button>
        <button class="btn btn-ghost" onclick="clearDdsSelection()">Снять выделение</button>
      </div>
    ` : ''}
    <div class="panel">
      <table class="card-table">
        <thead><tr>
          <th style="width:30px"><input type="checkbox" ${allSelected?'checked':''} onchange="toggleAllDdsSelected(this.checked)"></th>
          <th>Дата</th><th>Тип</th><th>Категория</th><th>Клиент</th><th>Комментарий</th><th>Сотрудник</th><th>Сумма</th><th></th>
        </tr></thead>
        <tbody>
          ${rows.map(d=>`
            <tr>
              <td data-label="Выбрано"><input type="checkbox" ${ddsSelected.includes(d.id)?'checked':''} onchange="toggleDdsSelected('${escapeHtml(d.id)}', this.checked)"></td>
              <td class="mono" data-label="Дата" style="font-size:12px">${new Date(d.date).toLocaleDateString('ru-RU')}</td>
              <td data-label="Тип"><span class="status ${d.type==='income'?'assembled':'overdue'}">${d.type==='income'?'Приход':'Расход'}</span></td>
              <td data-label="Категория" style="cursor:pointer;text-decoration:underline dotted;text-underline-offset:3px" title="Нажмите, чтобы изменить категорию" onclick="editDdsCategory('${escapeHtml(d.id)}')">${escapeHtml(ddsCategoryLabel(d.type,d.category))}</td>
              <td data-label="Клиент">${d.clientName?escapeHtml(d.clientName):'—'}</td>
              <td data-label="Комментарий" style="color:var(--ink-soft);font-size:13px">${escapeHtml(d.description)||'—'}</td>
              <td data-label="Сотрудник" style="color:var(--ink-soft);font-size:12px">${d.employeeName?escapeHtml(d.employeeName):'—'}</td>
              <td class="mono" data-label="Сумма" style="font-weight:600;color:${d.type==='income'?'var(--ok)':'var(--warn)'}">${d.type==='income'?'+':'−'}${d.amount.toFixed(2)} ₽</td>
              <td style="text-align:right"><button class="btn btn-ghost" style="padding:4px 10px" onclick="deleteDdsEntry('${d.id}')">Удалить</button></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
}
function toggleDdsSelected(id, checked){
  if(checked){ if(!ddsSelected.includes(id)) ddsSelected.push(id); }
  else{ ddsSelected = ddsSelected.filter(x=>x!==id); }
  renderDdsTable();
}
function toggleAllDdsSelected(checked){
  const q = (document.getElementById('ddsSearch').value || '').toLowerCase();
  const typeFilter = document.getElementById('ddsFilterType').value;
  const visibleDds = hasFullWarehouseAccess() ? ddsEntries : ddsEntries.filter(d=>(d.warehouseId||'MAIN')===myWarehouseId());
  const rows = visibleDds.filter(d=>
    (!typeFilter || d.type===typeFilter) &&
    (!q || ddsCategoryLabel(d.type,d.category).toLowerCase().includes(q) || (d.category||'').toLowerCase().includes(q) || d.description.toLowerCase().includes(q) || (d.clientName||'').toLowerCase().includes(q))
  );
  ddsSelected = checked ? rows.map(d=>d.id) : [];
  renderDdsTable();
}
function clearDdsSelection(){ ddsSelected = []; renderDdsTable(); }
async function deleteSelectedDdsEntries(){
  if(!ddsSelected.length) return;
  if(!await customConfirm(`Удалить выбранные операции (${ddsSelected.length})? Отменить нельзя.`)) return;
  const idsToDelete = [...ddsSelected];
  ddsEntries = ddsEntries.filter(d=>!idsToDelete.includes(d.id));
  ddsSelected = [];
  toast(`Удалено операций: ${idsToDelete.length}`);
  renderDdsTable();
  sb.from('dds_entries').delete().in('id', idsToDelete).then(({error})=>{
    if(error){ console.error(error); toast('Не удалось удалить часть операций в базе'); }
  });
}
document.getElementById('ddsType').addEventListener('change', updateDdsCategoryOptions);
document.getElementById('ddsSearch').addEventListener('input', renderDdsTable);
document.getElementById('ddsFilterType').addEventListener('change', renderDdsTable);

let ddsMonthReport = null;
let ddsMonthRequest = 0;
const expandedDdsMonthClients = new Set();
const ddsMonthAmount = new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
const ddsMonthPercent = new Intl.NumberFormat('ru-RU',{style:'percent',minimumFractionDigits:2,maximumFractionDigits:2});

function setDdsView(view){
  const showMonth = view==='month';
  document.getElementById('ddsOperationsView').hidden = showMonth;
  document.getElementById('ddsMonthView').hidden = !showMonth;
  for(const [id,active] of [['ddsOperationsTab',!showMonth],['ddsMonthTab',showMonth]]){
    const button = document.getElementById(id);
    button.classList.toggle('btn-accent', active);
    button.classList.toggle('btn-ghost', !active);
    button.setAttribute('aria-pressed', String(active));
  }
  if(showMonth) void loadDdsMonth();
}

async function loadDdsMonth(){
  const request = ++ddsMonthRequest;
  const monthInput = document.getElementById('ddsMonth');
  const grid = document.getElementById('ddsMonthGrid');
  if(!monthInput.value && !ddsMonthReport){
    monthInput.value = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit'}).format(new Date());
  }
  const month = monthInput.value;
  ddsMonthReport = null;
  if(!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month) || !hasPermission('dds')){
    grid.innerHTML = '<div class="panel empty">Выберите месяц</div>';
    return;
  }
  grid.innerHTML = '<div class="panel empty" role="status">Загружаем операции…</div>';
  const [year,monthNumber] = month.split('-').map(Number);
  const days = new Date(Date.UTC(year,monthNumber,0)).getUTCDate();
  const warehouse = myWarehouseId();
  const entries = [];
  const pageSize = 500;
  try{
    await loadDdsExpenseLabels();
    if(request!==ddsMonthRequest) return;
    for(let offset=0;;offset+=pageSize){
      let query = sb.from('dds_entries').select('*').like('id',MANUAL_DDS_PREFIX+'%')
        .gte('date',month+'-01').lte('date',month+'-'+days).order('id');
      if(warehouse==='MAIN') query = query.or('warehouse_id.eq.MAIN,warehouse_id.is.null');
      else if(warehouse) query = query.eq('warehouse_id',warehouse);
      const {data,error} = await query.range(offset,offset+pageSize-1);
      if(request!==ddsMonthRequest) return;
      if(error) throw error;
      entries.push(...data.map(mapDdsEntry));
      if(data.length<pageSize) break;
    }
  }catch(error){
    if(request!==ddsMonthRequest) return;
    console.error(error);
    grid.innerHTML = '<div class="panel empty">Не удалось загрузить операции за месяц</div>';
    return;
  }
  ddsMonthReport = {month,days,entries};
  renderDdsMonthGrid();
}

function ddsMonthRows(entries, byClient, days){
  const activeByName = new Map(clients.map(client=>[client.name,client.id]));
  const namesById = new Map(clients.map(client=>[client.id,client.name]));
  const groups = {income:new Map(),expense:new Map()};
  const addRow = (type,key,label,clientId,category,canAdd=true)=>{
    const row = {type,label,clientId,category,canAdd,byClient,amounts:Array(days).fill(0),entries:Array.from({length:days},()=>[])};
    groups[type].set(key,row);
    return row;
  };
  for(const type of ['income','expense']){
    if(byClient){
      for(const client of clients) addRow(type,client.id,client.name,client.id,'');
      addRow(type,'','Без клиента','','');
    }else{
      for(const category of DDS_CATEGORIES[type]) addRow(type,category,ddsCategoryLabel(type,category),'',category);
    }
  }
  for(const entry of entries){
    const {type,category,clientName} = entry;
    if(type!=='income' && type!=='expense') continue;
    const clientId = entry.clientId || activeByName.get(clientName) || '';
    const key = byClient ? (clientId || (clientName ? 'name:'+clientName : '')) : category;
    const knownClient = namesById.has(clientId);
    const group = groups[type].get(key) || (byClient
      ? addRow(type,key,namesById.get(clientId) || clientName || 'Клиент удалён',clientId,'',knownClient)
      : addRow(type,key,ddsCategoryLabel(type,category),'',category));
    const day = Number(entry.date.slice(-2))-1;
    group.amounts[day] += Math.round(entry.amount*100);
    group.entries[day].push(entry);
  }
  return groups;
}

function toggleDdsMonthClient(button){
  const key = button.dataset.clientKey;
  if(expandedDdsMonthClients.has(key)) expandedDdsMonthClients.delete(key);
  else expandedDdsMonthClients.add(key);
  renderDdsMonthGrid();
  document.querySelectorAll('#ddsMonthGrid [data-client-key]').forEach(control=>{
    if(control.dataset.clientKey===key) control.focus({preventScroll:true});
  });
}

function renderDdsMonthGrid(){
  const report = ddsMonthReport;
  if(!report) return;
  const {month,days,entries} = report;
  const grid = document.getElementById('ddsMonthGrid');
  const scrollLeft = grid.querySelector('.dds-month-scroll')?.scrollLeft || 0;
  const scrollTop = grid.querySelector('.dds-month-scroll')?.scrollTop || 0;
  const byClient = document.getElementById('ddsMonthGroup').value==='client';
  const categories = ddsMonthRows(entries,false,days);
  const incomeRows = [...categories.income.values()];
  const expenseRows = [...categories.expense.values()];
  report.rows = [];
  const sum = amounts=>amounts.reduce((total,amount)=>total+amount,0);
  const totals = rows=>Array.from({length:days},(_,i)=>sum(rows.map(row=>row.amounts[i])));
  const income = totals(incomeRows);
  const expense = totals(expenseRows);
  const taxPaid = categories.expense.get('Налоги')?.amounts ?? income.map(()=>0);
  const taxAccrued = income.map(()=>0);
  for(const entry of entries){
    if(entry.type!=='income') continue;
    const kopeks = Math.round(Math.abs(entry.amount)*100);
    taxAccrued[Number(entry.date.slice(-2))-1] += Math.sign(entry.amount)*Math.round(kopeks*7/100);
  }
  const balance = income.map((amount,i)=>amount-expense[i]);
  const balanceWithTax = balance.map((amount,i)=>amount+taxPaid[i]-taxAccrued[i]);
  const incomeTotal = sum(income);
  const money = amount=>amount ? ddsMonthAmount.format(amount/100) : '—';
  const endCells = amounts=>{
    const total = sum(amounts);
    return `<td><b>${money(total)}</b></td><td>${incomeTotal ? ddsMonthPercent.format(total/incomeTotal) : '—'}</td>`;
  };
  const summary = (label,amounts,kind)=>`<tr class="dds-month-${kind}"><th scope="row">${escapeHtml(label)}</th>${amounts.map(amount=>`<td><b>${money(amount)}</b></td>`).join('')}${endCells(amounts)}</tr>`;
  const detail = (row,childLabel='')=>{
    const index = report.rows.push(row)-1;
    const rename = row.type==='expense' && !row.byClient && canRenameDdsExpense(row.category)
      ? ` <button type="button" class="btn btn-ghost" style="padding:3px 6px;min-height:28px;display:inline-flex;vertical-align:middle" title="Переименовать статью" aria-label="${escapeHtml('Переименовать '+row.label)}" onclick="renameDdsExpenseCategory(${index})">✎</button>` : '';
    return `<tr class="dds-month-detail-${row.type}${childLabel?' dds-month-client-detail':''}"><th scope="row">${escapeHtml(childLabel || row.label)}${rename}</th>
    ${row.amounts.map((amount,i)=>`<td><button type="button" class="dds-month-cell${amount?'':' dds-month-cell-empty'}" onclick="openDdsMonthCell(${index},${i})"
      aria-label="${escapeHtml((row.type==='income'?'Приход':'Расход')+' · '+row.label+' · '+(i+1)+'.'+month.slice(5)+' · '+(amount?money(amount)+' ₽':'нет суммы'))}">${money(amount)}</button></td>`).join('')}${endCells(row.amounts)}</tr>`;
  };
  const clientRows = ()=>{
    const groups = ddsMonthRows(entries,true,days);
    return [...new Set([...groups.income.keys(),...groups.expense.keys()])].map(key=>{
      const received = groups.income.get(key);
      const spent = groups.expense.get(key);
      const client = received || spent;
      const expanded = expandedDdsMonthClients.has(key);
      const net = income.map((_,i)=>(received?.amounts[i]||0)-(spent?.amounts[i]||0));
      const index = report.rows.push({...client,type:null,
        entries:net.map((_,i)=>[...(received?.entries[i]||[]), ...(spent?.entries[i]||[])])})-1;
      const header = `<button type="button" class="dds-month-client-toggle" data-client-key="${escapeHtml(key)}"
        aria-expanded="${expanded}" onclick="toggleDdsMonthClient(this)"><span aria-hidden="true">${expanded?'▾':'▸'}</span>${escapeHtml(client.label)}</button>`;
      return `<tr class="dds-month-client"><th scope="row">${header}</th>${net.map((amount,i)=>`<td><button type="button" class="dds-month-cell${amount?'':' dds-month-cell-empty'}" aria-label="${escapeHtml('Операции · '+client.label+' · '+(i+1)+'.'+month.slice(5)+' · '+(amount?money(amount)+' ₽':'нет суммы'))}" onclick="openDdsMonthCell(${index},${i})">${money(amount)}</button></td>`).join('')}${endCells(net)}</tr>` + (expanded
        ? [['income',received,'Приход'],['expense',spent,'Расход']].map(([type,row,childLabel])=>
            detail(row || {...client,type,amounts:income.map(()=>0),entries:income.map(()=>[])},childLabel)).join('')
        : '');
    }).join('');
  };
  grid.innerHTML = `<div class="panel dds-month-scroll" tabindex="0" role="region" aria-label="ДДС по дням за ${month}">
    <table class="dds-month-grid" aria-label="Операции за месяц в рублях">
      <thead><tr><th scope="col">${byClient?'Клиент':'Категория'}</th>${income.map((_,i)=>`<th scope="col">${String(i+1).padStart(2,'0')}.${month.slice(5)}</th>`).join('')}<th scope="col">За месяц, ₽</th><th scope="col">Доля от прихода</th></tr></thead>
      <tbody>
        ${summary('Баланс по операциям',balance,'balance')}
        ${summary('Баланс с налогом 7%',balanceWithTax,'balance')}
        ${summary('Приход',income,'income')}
        ${byClient ? clientRows() : incomeRows.map(row=>detail(row)).join('')}
        ${summary('Расходы по операциям',expense,'expense')}${expenseRows.map(row=>row.category==='Налоги'
          ? summary(row.label+' · расчёт 7%',taxAccrued,'tax')+detail(row,row.label+' · оплачено') : detail(row)).join('')}
      </tbody>
    </table>
  </div>`;
  const scroll = grid.firstElementChild;
  scroll.scrollLeft = scrollLeft;
  scroll.scrollTop = scrollTop;
}

function openDdsMonthCell(rowIndex,dayIndex,editIndex){
  const report = ddsMonthReport;
  const row = report?.rows[rowIndex];
  if(!row || !hasPermission('dds')) return;
  const date = report.month+'-'+String(dayIndex+1).padStart(2,'0');
  const entries = row.entries[dayIndex];
  if(!entries) return;
  const editing = entries[editIndex];
  if(editing && !editing.id.startsWith(MANUAL_DDS_PREFIX)) return;
  const dialog = document.getElementById('ddsMonthCellDialog');
  const warehouse = myWarehouseId();
  const typeLabel = type=>type==='income'?'Приход':'Расход';
  const fixedType = editing?.type || row.type;
  const label = fixedType ? typeLabel(fixedType) : 'Операции';
  const payees = employees.filter(employee=>employee.active || employee.id===editing?.payeeEmployeeId);
  if(editing?.payeeEmployeeId && !payees.some(employee=>employee.id===editing.payeeEmployeeId)){
    payees.push({id:editing.payeeEmployeeId,name:editing.payeeEmployeeName || 'Сотрудник удалён'});
  }
  payees.sort((a,b)=>a.name.localeCompare(b.name,'ru'));
  const categoryOptions = type=>`<option value="">Выберите категорию</option>${[...new Set([editing?.category,...DDS_CATEGORIES[type]].filter(Boolean))].map(category=>
    `<option value="${escapeHtml(category)}" ${category===editing?.category?'selected':''}>${escapeHtml(ddsCategoryLabel(type,category))}</option>`).join('')}`;
  dialog.innerHTML = `<h2 id="ddsMonthCellTitle">${label} · ${date.split('-').reverse().join('.')}</h2>
    <p>${escapeHtml(row.label)}</p>
    ${!editing && entries.length ? `<ul>${entries.map((entry,i)=>`<li>${row.type?'':typeLabel(entry.type)+' · '}${ddsMonthAmount.format(entry.amount)} ₽ · ${escapeHtml(ddsCategoryLabel(entry.type,entry.category))}${entry.payeeEmployeeName ? ' · '+escapeHtml(entry.payeeEmployeeName) : entry.clientName && !row.clientId ? ' · '+escapeHtml(entry.clientName) : ''}${entry.description ? ' · '+escapeHtml(entry.description) : ''}
      ${entry.id.startsWith(MANUAL_DDS_PREFIX) ? `<button type="button" class="btn btn-ghost" onclick="openDdsMonthCell(${rowIndex},${dayIndex},${i})">Изменить</button>
      <button type="button" class="btn btn-ghost" style="color:var(--warn)" onclick="confirmDeleteDdsMonthEntry(${rowIndex},${dayIndex},${i})">Удалить</button>` : ''}</li>`).join('')}</ul>` : ''}
    <form>
      ${!fixedType && row.canAdd ? `<div class="dds-month-types" role="group" aria-label="Тип операции">
        <label><input type="radio" name="type" value="income" checked> Приход</label>
        <label><input type="radio" name="type" value="expense"> Расход</label>
      </div>` : ''}
      ${editing || row.canAdd ? `<div class="dds-month-fields">
        ${row.category && !editing ? '' : `<label>Категория<select class="search" name="category" required>${categoryOptions(fixedType || 'income')}</select></label>`}
        ${!editing && !row.byClient ? `<label>Клиент<select class="search" name="clientId"><option value="">Без клиента</option>${clients.map(client=>`<option value="${escapeHtml(client.id)}">${escapeHtml(client.name)}</option>`).join('')}</select></label>` : ''}
        <label hidden>Сотрудник<select class="search" name="payeeId" disabled><option value="">Выберите сотрудника</option>${payees.map(employee=>`<option value="${escapeHtml(employee.id)}" ${employee.id===editing?.payeeEmployeeId?'selected':''}>${escapeHtml(employee.name)}</option>`).join('')}</select></label>
        ${!editing && !warehouse && warehouses.length ? `<label>Склад<select class="search" name="warehouseId">${ddsWarehouseOptions()}</select></label>` : ''}
        <label>Сумма, ₽<input class="search" name="amount" inputmode="decimal" value="${editing?.amount ?? ''}" required autofocus></label>
        <label>Комментарий<input class="search" name="description" value="${escapeHtml(editing?.description)}"></label>
      </div>` : ''}
      <p class="dds-month-error" role="alert" hidden></p>
      <div class="dds-month-actions">
        ${editing ? `<button type="button" class="btn btn-ghost" onclick="openDdsMonthCell(${rowIndex},${dayIndex})">Назад</button>` : '<button type="button" class="btn btn-ghost" onclick="this.closest(\'dialog\').close()">Закрыть</button>'}
        ${editing || row.canAdd ? `<button type="submit" class="btn btn-primary">${editing?'Сохранить изменения':'Добавить операцию'}</button>` : ''}
      </div>
    </form>`;
  const form = dialog.querySelector('form');
  const categorySelect = form.elements.category;
  const payeeSelect = form.elements.payeeId;
  const clientSelect = form.elements.clientId;
  const selectedCategory = ()=>categorySelect ? categorySelect.value : row.category;
  const updatePayeeField = ()=>{
    if(!payeeSelect) return;
    const payroll = DDS_PAYROLL_CATEGORIES.has(selectedCategory());
    payeeSelect.disabled = payeeSelect.parentElement.hidden = !payroll;
    payeeSelect.required = payroll && !editing;
    if(clientSelect) clientSelect.disabled = clientSelect.parentElement.hidden = payroll;
  };
  if(categorySelect) categorySelect.onchange = updatePayeeField;
  form.querySelectorAll('[name="type"]').forEach(input=>{
    input.onchange = ()=>{
      categorySelect.innerHTML = categoryOptions(input.value);
      updatePayeeField();
    };
  });
  updatePayeeField();
  if(!dialog.open) dialog.showModal();
  else form.querySelector('[name="amount"]')?.focus();
  form.onsubmit = async event=>{
    event.preventDefault();
    const data = new FormData(form);
    const amountText = String(data.get('amount')||'').trim().replace(',','.');
    const amount = Number(amountText);
    const message = form.querySelector('.dds-month-error');
    if(!/^\d+(\.\d{1,2})?$/.test(amountText) || !Number.isSafeInteger(Math.round(amount*100)) || amount<=0){
      message.textContent = 'Укажите положительную сумму, до двух знаков после запятой.';
      message.hidden = false;
      return;
    }
    message.hidden = true;
    const controls = form.querySelectorAll('button,[name="type"]');
    controls.forEach(control=>{ control.disabled = true; });
    dialog.oncancel = event=>event.preventDefault();
    try{
      const description = String(data.get('description')||'').trim();
      const category = selectedCategory();
      const employeeId = data.get('payeeId');
      const payeeEmployee = payees.find(employee=>employee.id===employeeId);
      let payee;
      if(payeeEmployee){
        const name = employeeId===editing?.payeeEmployeeId ? (editing.payeeEmployeeName || payeeEmployee.name) : payeeEmployee.name;
        payee = {payee_employee_id:employeeId,payee_employee_name:name};
      }else if(editing?.payeeEmployeeId){
        payee = {payee_employee_id:null,payee_employee_name:null};
      }
      const entry = editing
        ? await updateDdsManualEntry(editing,{category,amount,description},payee)
        : await saveDdsEntry({type:fixedType||data.get('type'),category,amount,date,
          clientId:row.clientId||data.get('clientId'),warehouseId:data.get('warehouseId'),description,payee});
      dialog.close();
      if(ddsMonthReport===report){
        if(editing) report.entries = report.entries.map(existing=>existing.id===editing.id ? entry : existing);
        else report.entries.push(entry);
        renderDdsMonthGrid();
      }
    }catch(error){
      console.error(error);
      message.textContent = editing ? error.message || 'Не удалось сохранить изменения.' : 'Не удалось сохранить операцию. Повторите попытку.';
      message.hidden = false;
    }finally{
      dialog.oncancel = null;
      controls.forEach(control=>{ control.disabled = false; });
    }
  };
}

function confirmDeleteDdsMonthEntry(rowIndex,dayIndex,entryIndex){
  const report = ddsMonthReport;
  const entry = report?.rows[rowIndex]?.entries[dayIndex]?.[entryIndex];
  if(!entry?.id.startsWith(MANUAL_DDS_PREFIX) || !hasPermission('dds')) return;
  const dialog = document.getElementById('ddsMonthDeleteDialog');
  const prompt = document.getElementById('ddsMonthDeletePrompt');
  const message = document.getElementById('ddsMonthDeleteError');
  const cancel = document.getElementById('ddsMonthDeleteCancel');
  const confirm = document.getElementById('ddsMonthDeleteConfirm');
  document.getElementById('ddsMonthDeleteEntry').textContent = [entry.date.split('-').reverse().join('.'),
    entry.payeeEmployeeName || entry.clientName, ddsCategoryLabel(entry.type,entry.category), ddsMonthAmount.format(entry.amount)+' ₽', entry.description].filter(Boolean).join(' · ');
  prompt.textContent = 'Шаг 1 из 2. Продолжить удаление этой операции?';
  message.hidden = true;
  confirm.textContent = 'Продолжить';
  confirm.onclick = ()=>{
    prompt.textContent = 'Шаг 2 из 2. Подтвердите окончательное удаление.';
    confirm.textContent = 'Удалить окончательно';
    cancel.focus();
    confirm.onclick = async event=>{
      if(event.detail>1) return;
      confirm.disabled = cancel.disabled = true;
      dialog.oncancel = event=>event.preventDefault();
      message.hidden = true;
      try{
        await writeDdsManualEntry(sb.from('dds_entries').delete(),entry);
        ddsEntries = ddsEntries.filter(row=>row.id!==entry.id);
        if(ddsMonthReport) ddsMonthReport.entries = ddsMonthReport.entries.filter(row=>row.id!==entry.id);
        dialog.close();
        document.getElementById('ddsMonthCellDialog').close();
        renderDdsTable();
        renderDdsMonthGrid();
        toast('Операция удалена');
      }catch(error){
        message.textContent = error.message || 'Не удалось удалить операцию.';
        message.hidden = false;
      }finally{
        confirm.disabled = cancel.disabled = false;
        dialog.oncancel = null;
      }
    };
  };
  dialog.showModal();
}

document.getElementById('ddsMonth').addEventListener('change', loadDdsMonth);
document.getElementById('ddsMonthGroup').addEventListener('change', renderDdsMonthGrid);

const ddsMonthGridElement = document.getElementById('ddsMonthGrid');
function highlightDdsMonthDate(column){
  const table = ddsMonthGridElement.querySelector('.dds-month-grid');
  if(!table || table.dataset.highlightColumn===String(column)) return;
  table.dataset.highlightColumn = String(column);
  table.querySelectorAll('.dds-month-date-highlight').forEach(cell=>cell.classList.remove('dds-month-date-highlight'));
  if(column>0 && column<=ddsMonthReport.days){
    table.querySelectorAll(`tr > :nth-child(${column+1})`).forEach(cell=>cell.classList.add('dds-month-date-highlight'));
  }
}
ddsMonthGridElement.addEventListener('pointerover',event=>{
  if(event.pointerType==='touch') return;
  highlightDdsMonthDate(event.target.closest('td,th')?.cellIndex ?? -1);
});
ddsMonthGridElement.addEventListener('pointerleave',()=>highlightDdsMonthDate(-1));
