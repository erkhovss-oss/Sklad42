const fboPacking = (() => {
  const byId = id => document.getElementById(id);
  const fields = {
    box:new Set(['шк короба','шк упаковки','шк паллеты','штрихкод короба','штрихкод упаковки','штрихкод паллеты']),
    barcode:new Set(['баркод','баркод товара','штрихкод','штрихкод товара','шк товара']),
    qty:new Set(['количество','количество шт','количество товара','количество товара шт','количество товаров','количество товаров шт','кол во','кол во шт','кол во товаров','кол во товара']),
    expiry:new Set(['срок годности','годен до','дата окончания срока годности','срок годности дд мм гггг','годен до дд мм гггг'])
  };
  const cleanHeader = value => String(value??'').toLocaleLowerCase('ru').replace(/[^a-zа-яё0-9]+/g,' ').trim();
  const validCode = value => typeof value==='string' && value.length>0 && value.length<=128 && !/\s/.test(value);
  // packageCode in the API is the encoded QR payload, not the Excel label column.
  const validBox = value => validCode(value) && !value.startsWith('$');
  const validQty = value => Number.isSafeInteger(value) && value>0;
  function validDate(value){
    if(value==='') return true;
    if(!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const time = Date.parse(value);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0,10)===value;
  }
  function feedback(message = '', error = false){
    const target = byId('fboPackingFeedback');
    target.textContent = message;
    target.style.color = error ? 'var(--warn)' : '';
  }
  function readDraft(key){
    const rows = JSON.parse(localStorage.getItem(key) || '[]');
    if(!Array.isArray(rows) || rows.some(row=>!row || !validBox(row.box) || !validCode(row.barcode) ||
      !validQty(row.qty) || typeof row.expiry!=='string' || !validDate(row.expiry))){
      throw new Error('Черновик повреждён. Чтобы не потерять данные, ТелеПак его не перезаписывает.');
    }
    return rows;
  }
  function open(supply){
    const key = 'fbo-packing-v1:'+JSON.stringify([currentUser?.id,supply.clientId,supply.id]);
    supply.packing = { key, rows:[], template:null, error:'' };
    byId('fboPackingForm').reset();
    byId('fboPackingFile').value = '';
    byId('fboPacking').open = false;
    feedback();
    if(supply.isPreorderID) return;
    try{
      if(!currentUser?.id) throw new Error('Войдите под своей учётной записью, чтобы сохранить раскладку.');
      supply.packing.rows = readDraft(key);
    }catch(error){ supply.packing.error = error.message; }
  }
  function close(){
    byId('fboPackingFile').value = '';
    byId('fboPackingForm').reset();
    byId('fboPackingRows').replaceChildren();
    byId('fboPackingBoxes').replaceChildren();
    byId('fboPacking').hidden = true;
    feedback();
  }
  function goodsPlan(supply){
    const plan = new Map();
    for(const good of supply.sections.goods?.rows || []){
      const barcode = typeof good.barcode==='string' ? good.barcode : '';
      if(!validCode(barcode) || !validQty(good.quantity)) continue;
      const previous = plan.get(barcode);
      plan.set(barcode,{ qty:(previous?.qty||0)+good.quantity, sku:good.vendorCode });
    }
    return plan;
  }
  function remaining(plan, rows){
    const left = new Map([...plan].map(([barcode,good])=>[barcode,good.qty]));
    for(const row of rows) left.set(row.barcode,(left.get(row.barcode)||0)-row.qty);
    return left;
  }
  function render(supply){
    const visible = supply.tab==='package' && !supply.isPreorderID;
    byId('fboPacking').hidden = !visible;
    if(!visible) return;
    const {rows,template,error} = supply.packing;
    const section = supply.sections.goods;
    const more = byId('fboPackingMore');
    more.hidden = !!section?.ready && section.nextOffset===null;
    more.disabled = !!section?.loading;
    more.textContent = section?.loading ? 'Загрузка товаров…' : section?.ready ? 'Загрузить ещё товары' : 'Загрузить товары для упаковки';
    const plan = goodsPlan(supply);
    const left = remaining(plan, rows);
    const complete = section?.ready && section.nextOffset===null && section.rows.every(good=>
      typeof good.barcode==='string' && validCode(good.barcode) && validQty(good.quantity)) &&
      plan.size>0 && [...left.values()].every(value=>value===0);
    byId('fboPackingAdd').disabled = !!error || plan.size===0;
    byId('fboPackingExport').disabled = !!error || !complete || !template;
    byId('fboPackingBoxes').replaceChildren(...[...new Set(rows.map(row=>row.box))].map(box=>new Option(box,box)));
    const total = rows.reduce((sum,row)=>sum+row.qty,0);
    const planTotal = [...plan.values()].reduce((sum,good)=>sum+good.qty,0);
    byId('fboPackingRows').innerHTML = `
      <p class="fbo-muted">Распределено ${total} из ${planTotal} шт.${section?.nextOffset!=null?' по загруженным товарам':''}
        ${complete ? ' · Вся поставка распределена' : ''}</p>
      ${rows.length ? `<table class="fbo-table"><thead><tr><th>ШК короба</th><th>Товар</th><th>Штук</th><th>Годен до</th><th>Исправить</th></tr></thead>
      <tbody>${rows.map((row,index)=>`<tr>
        <td class="mono">${escapeHtml(row.box)}</td>
        <td>${plan.get(row.barcode)?.sku ? `<strong>${escapeHtml(String(plan.get(row.barcode).sku))}</strong> · ` : ''}<span class="mono">${escapeHtml(row.barcode)}</span></td>
        <td>${row.qty}</td><td>${row.expiry||'—'}</td>
        <td><button class="btn btn-ghost" type="button" data-fbo-packing-minus="${index}" ${error?'disabled':''} aria-label="Убрать одну штуку из строки ${index+1}">−1</button></td>
      </tr>`).join('')}</tbody></table>` : ''}`;
    if(error) feedback(error,true);
    else if(section?.error) feedback(section.error,true);
  }
  async function edit(supply, change){
    const packing = supply.packing;
    const apply = ()=>{
      if(fboOpenSupply!==supply || !currentUser || packing.error) return false;
      const rows = readDraft(packing.key);
      change(rows);
      localStorage.setItem(packing.key,JSON.stringify(rows));
      packing.rows = rows;
      render(supply);
      return true;
    };
    return navigator.locks ? navigator.locks.request(packing.key,apply) : apply();
  }
  function getTemplate(workbook){
    const candidates = [];
    for(const sheetName of workbook.SheetNames){
      const sheet = workbook.Sheets[sheetName];
      if(!sheet?.['!ref']) continue;
      const range = XLSX.utils.decode_range(sheet['!ref']);
      if(range.e.c>100 || range.e.r>50000) continue;
      const value = (r,c)=>sheet[XLSX.utils.encode_cell({r,c})]?.v;
      for(let r=range.s.r;r<=Math.min(range.e.r,range.s.r+24);r++){
        const cols = {};
        let duplicate = false;
        for(let c=range.s.c;c<=range.e.c;c++){
          const header = cleanHeader(value(r,c));
          for(const [field, labels] of Object.entries(fields)){
            if(!labels.has(header)) continue;
            if(cols[field]!==undefined) duplicate = true;
            cols[field] = c;
          }
        }
        if(!duplicate && ['box','barcode','qty'].every(field=>cols[field]!==undefined)){
          candidates.push({workbook,sheet,range,headerRow:r,cols});
          break;
        }
      }
    }
    if(candidates.length!==1){
      throw new Error('Не найден один лист с колонками «ШК короба», «Баркод» и «Количество». Выберите шаблон упаковки с явным ШК короба, а не лист подбора или выгрузку для печати.');
    }
    const template = candidates[0];
    const {sheet,headerRow,cols,range} = template;
    for(let r=headerRow+1;r<=range.e.r;r++){
      if(sheet[XLSX.utils.encode_cell({r,c:cols.box})]?.f){
        throw new Error('В этом шаблоне WB заполняет ШК короба автоматически. Для ручной раскладки нужен шаблон с явным ШК короба.');
      }
    }
    return template;
  }
  function fillTemplate(template, rows){
    const {sheet,range,headerRow,cols,workbook} = template;
    if(rows.some(row=>row.expiry) && cols.expiry===undefined){
      throw new Error('В шаблоне нет колонки срока годности. Выберите шаблон WB со сроком годности.');
    }
    const controlledColumns = new Set(Object.values(cols));
    const source = new Map();
    for(let r=headerRow+1;r<=range.e.r;r++){
      const cells = new Map();
      for(let c=range.s.c;c<=range.e.c;c++){
        const address = XLSX.utils.encode_cell({r,c});
        if(sheet[address]) cells.set(c,sheet[address]);
      }
      const code = cell => String(cell?.w ?? cell?.v ?? '').trim();
      const barcode = code(cells.get(cols.barcode));
      const box = code(cells.get(cols.box));
      if(barcode){
        const key = JSON.stringify([box,barcode]);
        if(source.has(key)) source.set(key,null);
        else source.set(key,cells);
      }
    }
    // Preserve the workbook, sheet name, headers and row metadata for matching source lines.
    const filled = {...sheet};
    for(const address of Object.keys(filled)){
      if(address[0]==='!') continue;
      if(XLSX.utils.decode_cell(address).r>headerRow) delete filled[address];
    }
    if(Array.isArray(sheet['!rows'])) filled['!rows'] = sheet['!rows'].slice(0,headerRow+rows.length+1);
    if(Array.isArray(sheet['!merges'])) filled['!merges'] = sheet['!merges'].filter(merge=>merge.e.r<=headerRow);
    const date1904 = workbook.Workbook?.WBProps?.date1904;
    rows.forEach((row,index)=>{
      const r = headerRow+1+index;
      const original = source.get(JSON.stringify([row.box,row.barcode])) ??
        source.get(JSON.stringify(['',row.barcode]));
      for(const [c,cell] of original || []){
        if(!controlledColumns.has(c) && cell.f===undefined) filled[XLSX.utils.encode_cell({r,c})] = {...cell};
      }
      filled[XLSX.utils.encode_cell({r,c:cols.box})] = {t:'s',v:row.box};
      filled[XLSX.utils.encode_cell({r,c:cols.barcode})] = {t:'s',v:row.barcode};
      filled[XLSX.utils.encode_cell({r,c:cols.qty})] = {t:'n',v:row.qty};
      if(cols.expiry!==undefined && row.expiry){
        const epoch = date1904 ? Date.UTC(1904,0,1) : Date.UTC(1899,11,30);
        filled[XLSX.utils.encode_cell({r,c:cols.expiry})] = {t:'n',v:(Date.parse(row.expiry)-epoch)/86400000,z:'dd.mm.yyyy'};
      }
    });
    filled['!ref'] = XLSX.utils.encode_range({s:range.s,e:{r:headerRow+rows.length,c:range.e.c}});
    const sheetName = workbook.SheetNames.find(name=>workbook.Sheets[name]===sheet);
    return {...workbook,Sheets:{...workbook.Sheets,[sheetName]:filled}};
  }
  byId('fboPackingBox').addEventListener('keydown',event=>{
    if(event.key!=='Enter') return;
    event.preventDefault();
    byId('fboPackingBarcode').focus();
  });
  byId('fboPackingForm').addEventListener('submit',async event=>{
    event.preventDefault();
    const supply = fboOpenSupply;
    if(!supply || supply.tab!=='package') return;
    const box = byId('fboPackingBox').value.trim();
    const barcode = byId('fboPackingBarcode').value.trim();
    const qty = Number(byId('fboPackingQty').value);
    const expiry = byId('fboPackingExpiry').value;
    try{
      if(!validBox(box)) throw new Error('Введите код из колонки «ШК короба» шаблона WB.');
      if(!validQty(qty) || !validDate(expiry)) throw new Error('Проверьте количество и срок годности.');
      const plan = goodsPlan(supply);
      if(!plan.has(barcode)) throw new Error(supply.sections.goods?.nextOffset!=null
        ? 'Штрихкод не найден. Загрузите остальные товары и повторите сканирование.' : 'Товар с этим штрихкодом не найден в поставке WB.');
      if(!await edit(supply,rows=>{
        const left = remaining(plan,rows).get(barcode);
        if(qty>left) throw new Error('Для этого товара осталось распределить '+Math.max(0,left)+' шт.');
        const line = rows.find(row=>row.box===box && row.barcode===barcode && row.expiry===expiry);
        if(line) line.qty += qty;
        else rows.push({box,barcode,qty,expiry});
      })) return;
      feedback('Добавлено '+qty+' шт. в короб '+box+'.');
      byId('fboPackingBarcode').value = '';
      byId('fboPackingQty').value = '1';
      byId('fboPackingExpiry').value = '';
      byId('fboPackingBarcode').focus();
    }catch(error){ feedback(error.message || 'Не удалось сохранить черновик.',true); }
  });
  byId('fboPackingRows').addEventListener('click',async event=>{
    const button = event.target.closest('[data-fbo-packing-minus]');
    const supply = fboOpenSupply;
    const line = button && supply?.packing.rows[Number(button.dataset.fboPackingMinus)];
    if(!line) return;
    try{
      if(await edit(supply,rows=>{
        const index = rows.findIndex(row=>row.box===line.box && row.barcode===line.barcode && row.expiry===line.expiry);
        if(index<0) return;
        if(--rows[index].qty===0) rows.splice(index,1);
      })) feedback('Убрана одна штука.');
    }catch(error){ feedback(error.message || 'Не удалось сохранить черновик.',true); }
  });
  byId('fboPackingMore').addEventListener('click',()=>{
    if(!fboOpenSupply) return;
    const goods = fboOpenSupply.sections.goods;
    feedback();
    void loadFboSupplySection('goods',!!goods?.ready);
  });
  byId('fboPackingFile').addEventListener('change',async event=>{
    const supply = fboOpenSupply;
    const file = event.target.files[0];
    if(!supply) return;
    supply.packing.template = null;
    render(supply);
    if(!file) return;
    try{
      if(!/\.xlsx$/i.test(file.name) || file.size>5*1024*1024) throw new Error('Выберите XLSX-шаблон упаковки размером до 5 МБ.');
      if(typeof XLSX==='undefined') throw new Error('Не удалось загрузить Excel. Обновите страницу.');
      const bytes = await file.arrayBuffer();
      if(fboOpenSupply!==supply || event.target.files[0]!==file) return;
      supply.packing.template = getTemplate(XLSX.read(bytes,{type:'array',cellStyles:true,cellNF:true}));
      feedback('Шаблон открыт: '+file.name);
      render(supply);
    }catch(error){ if(fboOpenSupply===supply) feedback(error.message,true); }
  });
  byId('fboPackingExport').addEventListener('click',()=>{
    const supply = fboOpenSupply;
    if(!supply || byId('fboPackingExport').disabled) return;
    try{
      const rows = readDraft(supply.packing.key);
      if([...remaining(goodsPlan(supply),rows).values()].some(value=>value!==0)){
        supply.packing.rows = rows;
        render(supply);
        throw new Error('Раскладка изменилась. Проверьте, что распределена вся поставка.');
      }
      XLSX.writeFile(fillTemplate(supply.packing.template,rows),`WB-ФБО-${supply.id}-упаковка.xlsx`,{cellStyles:true});
      feedback('Файл готов. Загрузите его в WB в разделе «Упаковка и печать ШК → Через Excel».');
    }catch(error){ feedback(error.message || 'Не удалось собрать XLSX.',true); }
  });
  return {open,close,render};
})();
