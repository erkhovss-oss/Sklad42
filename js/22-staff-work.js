(function staffWorkModule(){
  const kinds={shift:'Смена',advance:'Получен аванс',payment:'Получена зарплата',bonus:'Премия',deduction:'Удержание / корректировка',extra:'Доп. начисление'};
  const rateFields={hourly_rate:'₽ за час',shift_rate:'₽ за смену',unit_rate:'₽ за единицу',monthly_amount:'Оклад за месяц, ₽'};
  let owner=null,month='',selected='',directory=[],records=[],rate=null,edit=null,request=0,busy=false;
  const byId=id=>document.getElementById(id);
  const esc=v=>escapeHtml(String(v??''));
  const money=n=>Number(n||0).toLocaleString('ru-RU',{maximumFractionDigits:2})+' ₽';
  const dateNow=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const canManage=()=>!!currentUser&&roles.find(r=>r.id===currentUser.roleId)?.permissions?.employees===true;
  const mount=()=>byId('staffWorkBody');
  function totals(rows,r){
    let h=0,u=0,s=0,adv=0,paid=0,bonus=0,ded=0,extra=0;
    for(const x of rows){if(x.voided)continue;const a=Number(x.amount);if(x.kind==='shift'){s++;h+=Number(x.hours);u+=Number(x.units);}else if(x.kind==='advance')adv+=a;else if(x.kind==='payment')paid+=a;else if(x.kind==='bonus')bonus+=a;else if(x.kind==='deduction')ded+=a;else if(x.kind==='extra')extra+=a;}
    const base=r?Math.round((h*Number(r.hourly_rate)+s*Number(r.shift_rate)+u*Number(r.unit_rate)+Number(r.monthly_amount))*100)/100:null;
    return {h,u,s,adv,paid,bonus,ded,extra,base,balance:base===null?null:Math.round((base+extra+bonus-ded-adv-paid)*100)/100};
  }
  function monthEnd(m){const d=new Date(nextMonth(m)+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-1);return d.toISOString().slice(0,10);}
  function nextMonth(m){const [y,n]=m.split('-').map(Number);return n===12?(y+1)+'-01-01':y+'-'+String(n+1).padStart(2,'0')+'-01';}
  function field(label,html){return '<label class="work-field"><span>'+esc(label)+'</span>'+html+'</label>';}
  function setStatus(s){const el=byId('staffWorkStatus');if(el)el.textContent=s;}
  function selectOptions(){return directory.map(e=>'<option value="'+esc(e.id)+'" '+(e.id===selected?'selected':'')+'>'+esc(e.name)+(e.active===false?' (неактивен)':'')+'</option>').join('');}
  function layout(){
    const node=mount();if(!node)return;
    node.innerHTML='<div class="panel work-panel"><div class="work-toolbar">'+field('Месяц','<input class="search" type="month" id="staffWorkMonth" value="'+esc(month)+'">')+(canManage()?field('Сотрудник','<select class="search" id="staffWorkEmployee">'+selectOptions()+'</select>'):'')+'<button class="btn btn-ghost" id="staffWorkRefresh" type="button">Обновить</button></div><div id="staffWorkStatus" role="status"></div><div id="staffWorkContent"></div></div>';
    byId('staffWorkMonth').onchange=e=>{if(!e.target.value)return;month=e.target.value;edit=null;void load();};
    if(canManage())byId('staffWorkEmployee').onchange=e=>{selected=e.target.value;edit=null;void load();};
    byId('staffWorkRefresh').onclick=()=>void load();
  }
  async function render(){
    if(!currentUser||clientViewMode)return;
    if(owner!==currentUser){owner=currentUser;month=dateNow().slice(0,7);selected=owner.id;directory=[owner];rate=null;records=[];edit=null;}
    layout();
    const u=owner, token=++request;
    if(canManage()){
      setStatus('Загружаем сотрудников…');
      const {data,error}=await sb.from('employees').select('id,name,active').order('name');
      if(currentUser!==u||token!==request)return;
      if(error){setStatus('Не удалось загрузить сотрудников: '+error.message);return;}
      directory=data||[];if(!directory.some(e=>e.id===selected))selected=directory[0]?.id||u.id;
      layout();
    }
    await load();
  }
  async function load(){
    if(!currentUser||currentUser!==owner||!selected||!month)return;
    const token=++request,u=owner,employee=selected,m=month;
    const box=byId('staffWorkContent');if(!box)return;box.innerHTML='';setStatus('Загрузка…');
    try{
      const ratePromise=sb.from('staff_work_month_rates').select('*').eq('employee_id',employee).eq('month',m+'-01').maybeSingle();
      const rows=[];for(let offset=0;;offset+=500){
        const {data,error}=await sb.from('staff_work_entries').select('id,employee_id,work_date,kind,hours,units,amount,note,voided,created_at').eq('employee_id',employee).gte('work_date',m+'-01').lt('work_date',nextMonth(m)).order('work_date',{ascending:false}).order('created_at',{ascending:false}).order('id').range(offset,offset+499);
        if(error)throw error;rows.push(...data);if(data.length<500)break;
      }
      const result=await ratePromise;if(result.error)throw result.error;
      if(currentUser!==u||token!==request)return;
      records=rows;rate=result.data;setStatus('');draw();
    }catch(error){if(currentUser===u&&token===request)setStatus('Не удалось загрузить: '+error.message);}
  }
  function draw(){
    const box=byId('staffWorkContent');if(!box)return;
    const t=totals(records,rate),active=records.filter(x=>!x.voided);
    const card=(name,value)=>'<div class="work-stat"><span>'+esc(name)+'</span><strong>'+esc(value)+'</strong></div>';
    const rform=canManage()?'<details class="work-rates" '+(!rate?'open':'')+'><summary>Ставки на выбранный месяц</summary><form id="staffWorkRates" class="work-form">'+Object.entries(rateFields).map(([k,v])=>field(v,'<input class="search" name="'+k+'" type="number" min="0" max="9999999999" step="0.01" value="'+esc(rate?.[k]||0)+'" required>')).join('')+'<button class="btn btn-accent" type="submit">Сохранить ставки</button><small>Используются в сумме. Ненужные ставки оставьте 0.</small></form></details>':'';
    box.innerHTML='<div class="work-stats">'+card('Смены',t.s)+card('Часы',t.h)+card('Выработка',t.u)+card('Начислено',t.base===null?'Ставка не задана':money(t.base+t.bonus+t.extra))+card('Получено',money(t.adv+t.paid))+card('Удержания',money(t.ded))+card('Остаток к выплате',t.balance===null?'—':money(t.balance))+'</div>'+rform+'<div class="work-note">Учёт по факту. Записи здесь не переводят деньги и не создают операции в ДДС.</div><h3 id="staffWorkFormTitle">Добавить запись</h3><form id="staffWorkForm" class="work-form">'+field('Дата','<input class="search" type="date" name="work_date" required min="'+esc(month)+'-01" max="'+esc(monthEnd(month))+'" value="'+esc(dateNow().startsWith(month)?dateNow():month+'-01')+'">')+field('Тип','<select class="search" name="kind">'+Object.entries(kinds).map(([k,v])=>'<option value="'+k+'">'+esc(v)+'</option>').join('')+'</select>')+'<div id="staffWorkHours">'+field('Часы','<input class="search" name="hours" type="number" min="0" max="24" step="0.01" value="0">')+'</div><div id="staffWorkUnits">'+field('Выработка, шт.','<input class="search" name="units" type="number" min="0" max="1000000" step="1" value="0">')+'</div><div id="staffWorkAmount" hidden>'+field('Сумма, ₽','<input class="search" name="amount" type="number" min="0" max="9999999999" step="0.01" value="0">')+'</div>'+field('Комментарий','<input class="search" name="note" maxlength="1000" placeholder="Например, упаковка или за что выплата">')+'<button class="btn btn-accent" type="submit">Сохранить</button><button class="btn btn-ghost" id="staffWorkCancel" type="button" hidden>Отмена</button></form><h3>Записи за месяц</h3><div class="work-table-wrap"><table class="work-table"><thead><tr><th>Дата</th><th>Операция</th><th>Часы / шт.</th><th>Сумма</th><th>Комментарий</th><th></th></tr></thead><tbody>'+ (records.length?records.map((x,i)=>'<tr class="'+(x.voided?'work-voided':'')+'"><td>'+esc(x.work_date.split('-').reverse().join('.'))+'</td><td>'+esc(kinds[x.kind])+(x.voided?' (отменено)':'')+'</td><td>'+(x.kind==='shift'?esc(x.hours)+' ч / '+esc(x.units)+' шт.':'—')+'</td><td>'+(x.kind==='shift'?'—':esc(money(x.amount)))+'</td><td>'+esc(x.note)+'</td><td>'+(!x.voided?'<button class="btn btn-ghost" type="button" data-work-edit="'+i+'">Изменить</button> <button class="btn btn-ghost" type="button" data-work-void="'+i+'">Отменить</button>':'')+'</td></tr>').join(''):'<tr><td colspan="6">Записей пока нет</td></tr>')+'</tbody></table></div>';
    const form=byId('staffWorkForm');form.elements.kind.onchange=toggleFields;
    form.onsubmit=saveEntry;byId('staffWorkCancel').onclick=()=>{edit=null;draw();};
    if(canManage())byId('staffWorkRates').onsubmit=saveRate;
    box.querySelectorAll('[data-work-edit]').forEach(b=>b.onclick=()=>beginEdit(records[Number(b.dataset.workEdit)]));
    box.querySelectorAll('[data-work-void]').forEach(b=>b.onclick=()=>void cancelEntry(records[Number(b.dataset.workVoid)]));
    if(edit&&active.some(x=>x.id===edit.id))beginEdit(edit);else {edit=null;toggleFields();}
  }
  function toggleFields(){const f=byId('staffWorkForm');const shift=f.elements.kind.value==='shift';byId('staffWorkHours').hidden=!shift;byId('staffWorkUnits').hidden=!shift;byId('staffWorkAmount').hidden=shift;}
  function beginEdit(x){if(!x||x.voided)return;edit=x;const f=byId('staffWorkForm');for(const k of ['work_date','kind','hours','units','amount','note'])f.elements[k].value=x[k];f.elements.kind.disabled=true;byId('staffWorkCancel').hidden=false;byId('staffWorkFormTitle').textContent='Редактировать запись';toggleFields();f.scrollIntoView({block:'nearest'});}
  async function saveEntry(event){
    event.preventDefault();if(busy||currentUser!==owner)return;
    const f=event.currentTarget,k=edit?.kind||f.elements.kind.value,d=f.elements.work_date.value;
    const shift=k==='shift',h=shift?Number(f.elements.hours.value):0,u=shift?Number(f.elements.units.value):0,a=shift?0:Number(f.elements.amount.value),note=f.elements.note.value.trim();
    if(!d.startsWith(month)||d.length!==10||!Number.isFinite(h)||!Number.isInteger(u)||!Number.isFinite(a)||(shift?(h<0||h>24||u<0||(!h&&!u)):a<=0)){toast('Проверьте дату, часы и сумму');return;}
    const payload={work_date:d,hours:h,units:u,amount:a,note};
    const old=edit;await mutate(async()=>old?sb.from('staff_work_entries').update(payload).eq('id',old.id).eq('employee_id',selected).eq('voided',false).select('id').single():sb.from('staff_work_entries').insert({...payload,employee_id:selected,kind:k}).select('id').single(),old?'Запись изменена':'Запись сохранена');
  }
  async function cancelEntry(x){if(busy||!x||!confirm('Отменить эту запись? Она останется в истории.'))return;await mutate(()=>sb.from('staff_work_entries').update({voided:true}).eq('id',x.id).eq('employee_id',selected).eq('voided',false).select('id').single(),'Запись отменена');}
  async function saveRate(event){
    event.preventDefault();if(!canManage()||busy)return;
    const f=event.currentTarget,p={};for(const k of Object.keys(rateFields)){p[k]=Number(f.elements[k].value);if(!Number.isFinite(p[k])||p[k]<0){toast('Укажите корректные ставки');return;}}
    await mutate(()=>rate?sb.from('staff_work_month_rates').update(p).eq('employee_id',selected).eq('month',month+'-01').select('employee_id').single():sb.from('staff_work_month_rates').insert({...p,employee_id:selected,month:month+'-01'}).select('employee_id').single(),'Ставки сохранены');
  }
  async function mutate(fn,message){
    if(busy||currentUser!==owner)return;busy=true;const u=owner,token=request;
    const controls=[...mount().querySelectorAll('button,input,select')],states=controls.map(c=>c.disabled);controls.forEach(c=>c.disabled=true);
    try{const r=await fn();if(r.error)throw r.error;if(u!==currentUser||token!==request)return;edit=null;toast(message);await load();}
    catch(error){if(u===currentUser&&token===request)toast(error.code==='23505'?'Смена за эту дату уже внесена. Измените существующую запись.':('Не удалось сохранить: '+error.message));}
    finally{busy=false;controls.forEach((c,i)=>c.disabled=states[i]);}
  }
  window.renderStaffWork=render;
  window.clearStaffWork=()=>{request++;owner=null;selected='';month='';directory=[];records=[];rate=null;edit=null;const el=mount();if(el)el.replaceChildren();};
})();
