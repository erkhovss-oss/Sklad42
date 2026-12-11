const STAFF_MENU_METADATA_KEY = 'sklad42_sidebar';
let staffMenuAccountId = null;
let staffMenuPreferences = {order:[],hidden:[]};
let staffMenuDefaultItems = [];
let staffMenuDraft = [];

function setStaffMenuAccount(user){
  staffMenuAccountId = user?.id || null;
  staffMenuPreferences = {order:[],hidden:[]};
  const prefs = user?.user_metadata?.[STAFF_MENU_METADATA_KEY];
  for(const key of ['order','hidden']){
    if(Array.isArray(prefs?.[key])) staffMenuPreferences[key] = prefs[key].filter(tab=>typeof tab==='string');
  }
  document.getElementById('staffMenuButton').hidden = !staffMenuAccountId;
  document.getElementById('staffMenuDialog').close();
}

function staffMenuItems(order = []){
  if(!staffMenuDefaultItems.length){
    staffMenuDefaultItems = [...document.querySelectorAll('#sidebarEl .nav-item[data-tab]')]
      .filter(item=>!item.dataset.tab.startsWith('portal-'));
  }
  const byTab = new Map(staffMenuDefaultItems.map(item=>[item.dataset.tab,item]));
  return [...new Set([...order,...byTab.keys()])].filter(tab=>byTab.has(tab)).map(tab=>byTab.get(tab));
}

function applyStaffMenu(){
  const hidden = new Set(staffMenuPreferences.hidden);
  const items = staffMenuItems(staffMenuPreferences.order);
  const permitted = items.filter(item=>hasPermission(item.dataset.tab));
  const visible = new Set(permitted.filter(item=>!hidden.has(item.dataset.tab)));
  if(!visible.size && permitted.length) visible.add(permitted[0]);
  const footer = document.getElementById('sidebarFoot');
  for(const item of items){
    footer.before(item);
    item.style.display = visible.has(item) ? '' : 'none';
  }
  return [...visible].map(item=>item.dataset.tab);
}

function buildStaffMenuDraft(order, hidden){
  return staffMenuItems(order).filter(item=>hasPermission(item.dataset.tab)).map(item=>{
    const label = item.cloneNode(true);
    label.querySelectorAll('.num,.badge').forEach(element=>element.remove());
    const tab = item.dataset.tab;
    return {tab,label:label.textContent.trim(),visible:!hidden.includes(tab)};
  });
}

function openStaffMenuSettings(){
  if(!currentUser || clientViewMode || !staffMenuAccountId) return;
  staffMenuDraft = buildStaffMenuDraft(staffMenuPreferences.order,staffMenuPreferences.hidden);
  document.getElementById('staffMenuError').hidden = true;
  renderStaffMenuDraft();
  document.getElementById('staffMenuDialog').showModal();
}

function renderStaffMenuDraft(){
  const list = document.getElementById('staffMenuList');
  const top = list.scrollTop;
  list.innerHTML = staffMenuDraft.map((item,i)=>`<li>
    <label><input type="checkbox" ${item.visible?'checked':''} onchange="staffMenuDraft[${i}].visible=this.checked"> ${escapeHtml(item.label)}</label>
    <button class="btn btn-ghost sidebar-menu-handle" type="button" aria-label="Переместить: ${escapeHtml(item.label)}" aria-describedby="staffMenuInstructions" onkeydown="moveStaffMenuWithKeyboard(event,${i})"><span aria-hidden="true">⠿</span></button>
  </li>`).join('');
  list.scrollTop = top;
}

function moveStaffMenuWithKeyboard(event,index){
  const direction = {ArrowUp:-1,ArrowDown:1}[event.key];
  if(!direction || staffMenuDrag) return;
  event.preventDefault();
  const next = index+direction;
  if(next<0 || next>=staffMenuDraft.length) return;
  moveStaffMenuItem(index,next);
  staffMenuList.children[next].querySelector('.sidebar-menu-handle').focus();
}

function moveStaffMenuItem(from,to){
  const [item] = staffMenuDraft.splice(from,1);
  staffMenuDraft.splice(to,0,item);
  renderStaffMenuDraft();
}

function resetStaffMenuDraft(){
  if(staffMenuDrag) return;
  staffMenuDraft = buildStaffMenuDraft([],[]);
  document.getElementById('staffMenuError').hidden = true;
  renderStaffMenuDraft();
}

async function saveStaffMenuSettings(){
  const accountId = staffMenuAccountId;
  if(!currentUser || !accountId || staffMenuDrag) return;
  const dialog = document.getElementById('staffMenuDialog');
  const message = document.getElementById('staffMenuError');
  message.hidden = true;
  const allowed = staffMenuDraft.filter(item=>hasPermission(item.tab));
  if(!allowed.some(item=>item.visible)){
    message.textContent = 'Оставьте хотя бы один раздел в меню.';
    message.hidden = false;
    return;
  }
  const prefs = {
    order:allowed.map(item=>item.tab),
    hidden:[...staffMenuPreferences.hidden.filter(tab=>!hasPermission(tab)), ...allowed.filter(item=>!item.visible).map(item=>item.tab)]
  };
  const enabled = [...dialog.querySelectorAll('button:not(:disabled),input:not(:disabled)')];
  enabled.forEach(control=>{ control.disabled = true; });
  dialog.oncancel = event=>event.preventDefault();
  try{
    const {data,error} = await sb.auth.updateUser({data:{[STAFF_MENU_METADATA_KEY]:prefs}});
    if(error) throw error;
    if(data?.user?.id!==accountId || staffMenuAccountId!==accountId) return;
    staffMenuPreferences = prefs;
    dialog.close();
    applyNavPermissions();
    toast('Меню сохранено');
  }catch(error){
    if(staffMenuAccountId!==accountId) return;
    console.error(error);
    message.textContent = 'Не удалось сохранить меню. Повторите попытку.';
    message.hidden = false;
  }finally{
    dialog.oncancel = null;
    enabled.forEach(control=>{ control.disabled = false; });
  }
}

const staffMenuList = document.getElementById('staffMenuList');
let staffMenuDrag = null;

function placeStaffMenuRow(){
  const {row,y} = staffMenuDrag;
  const before = [...staffMenuList.children].find(candidate=>{
    const rect = candidate.getBoundingClientRect();
    return candidate!==row && y<rect.top+rect.height/2;
  }) || null;
  if(row.nextElementSibling!==before) staffMenuList.insertBefore(row,before);
}

function scrollStaffMenuWhileDragging(){
  const {y} = staffMenuDrag;
  const {top,bottom} = staffMenuList.getBoundingClientRect();
  const previous = staffMenuList.scrollTop;
  if(y<top+32) staffMenuList.scrollTop -= 8;
  else if(y>bottom-32) staffMenuList.scrollTop += 8;
  if(staffMenuList.scrollTop!==previous) placeStaffMenuRow();
  staffMenuDrag.frame = requestAnimationFrame(scrollStaffMenuWhileDragging);
}

function finishStaffMenuDrag(commit){
  if(!staffMenuDrag) return;
  const {row,from,pointerId,frame} = staffMenuDrag;
  staffMenuDrag = null;
  cancelAnimationFrame(frame);
  if(staffMenuList.hasPointerCapture(pointerId)) staffMenuList.releasePointerCapture(pointerId);
  if(!frame) return;
  const to = [...staffMenuList.children].indexOf(row);
  if(commit && to!==from) moveStaffMenuItem(from,to);
  else renderStaffMenuDraft();
}

staffMenuList.addEventListener('pointerdown',event=>{
  const handle = event.target.closest('.sidebar-menu-handle');
  if(!handle || handle.disabled || event.button!==0 || !event.isPrimary || staffMenuDrag) return;
  event.preventDefault();
  const row = handle.closest('li');
  staffMenuList.setPointerCapture(event.pointerId);
  staffMenuDrag = {row,from:[...staffMenuList.children].indexOf(row),pointerId:event.pointerId,startY:event.clientY,y:event.clientY,frame:0};
});
staffMenuList.addEventListener('pointermove',event=>{
  if(staffMenuDrag?.pointerId!==event.pointerId) return;
  staffMenuDrag.y = event.clientY;
  if(!staffMenuDrag.frame){
    if(Math.abs(event.clientY-staffMenuDrag.startY)<4) return;
    staffMenuDrag.row.classList.add('sidebar-menu-dragging');
    staffMenuDrag.frame = requestAnimationFrame(scrollStaffMenuWhileDragging);
  }
  placeStaffMenuRow();
});
staffMenuList.addEventListener('pointerup',event=>{
  if(staffMenuDrag?.pointerId===event.pointerId) finishStaffMenuDrag(true);
});
for(const name of ['pointercancel','lostpointercapture']){
  staffMenuList.addEventListener(name,event=>{
    if(staffMenuDrag?.pointerId===event.pointerId) finishStaffMenuDrag(false);
  });
}
document.getElementById('staffMenuDialog').addEventListener('close',()=>finishStaffMenuDrag(false));
