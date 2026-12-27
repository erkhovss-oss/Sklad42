// ---------- SUPABASE ----------
const SUPABASE_URL = 'https://mixsvqjlrifkcoeuuydc.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1peHN2cWpscmlma2NvZXV1eWRjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODc1MTYyNzEsImV4cCI6MjEwMzA5MjI3MX0.qIdelCgVkSDMc20f5X1parpfx2njHB5Pe3xk3ogbCr4';
let sb = null;
try{
  sb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  sb.auth.onAuthStateChange((event)=>{
    if(event === 'SIGNED_OUT'){
      currentUser = null;
      const panel=document.getElementById('holdDetails');
      if(panel){panel.open=false;document.getElementById('holdBody').textContent='';holdGroups=[];holdGeneration++;quickHold=false}
      try{ stopRealtime(); }catch(e){}
      if(typeof clearFboTab==='function') clearFboTab();
      if(typeof clearStaffWork==='function') clearStaffWork();
      const appRoot = document.getElementById('appRoot');
      const loginScreen = document.getElementById('loginScreen');
      if(appRoot) appRoot.style.display = 'none';
      if(loginScreen) loginScreen.style.display = 'flex';
      showLoginForm();
    }
  });
}catch(e){
  console.error('Supabase init failed', e);
}

// ---------- STATE ----------
let inventory = []; // загружается из базы (loadInventory)

let clients = []; // загружается из базы (loadClients)
let storageHistoryRows = []; // загружается из базы (loadStorageHistory)
let clientCounter = 3;
let activeClientId = null;
let showingNewClientForm = false;
let editingClientId = null;
let deletingClientId = null;
let clientViewMode = null;

let receivingLog = []; // загружается из базы (loadReceivingLog)
let currentReceivingMode = 'scan';
let editingSku = null;
let allocatingSku = null;
let writeOffSku = null;
let writeOffLog = []; // загружается из базы (loadWriteOffLog)
let historySku = null;
let movementLog = []; // загружается из базы (loadMovementLog)
let deletingSku = null;

let supplies = [];

let outboundSupplies = [];
let draftOutboundClientId = '';
let draftOutboundWarehouseId = 'MAIN';
let draftOutboundIsInternalTransfer = false;
let draftOutboundItems = [];
let outboundDraftCollapsed = false;
let outboundBoxes = [];
let activeBoxSupplyId = null;
let expandedBoxId = null;
let lastBoxScanInfo = null;
let boxScanHistory = [];
let outboundItemsCollapsed = true;
let activeOutboundId = null;
let editingOutboundId = null;
let deletingOutboundId = null;

let fbsOrders = [];
let fbsView = 'new';
let fbsCompletePage = 1;
let fbsCompletePageSize = parseInt(localStorage.getItem('sklad42_fbs_complete_page_size')) || 50;
function goFbsCompletePage(delta){ fbsCompletePage += delta; renderFbsBody(); }
function changeFbsCompletePageSize(val){
  fbsCompletePageSize = parseInt(val) || 50;
  try{ localStorage.setItem('sklad42_fbs_complete_page_size', fbsCompletePageSize); }catch(e){}
  fbsCompletePage = 1;
  renderFbsBody();
}
let fbsSelectedClientId = '';
let assemblingOrder = null;
let fbsPendingKiz = null;
let fbsAutoPollTimer = null;
let supplyCounter = 0;
let draftSupplyItems = [];
let draftSupplyClientId = '';
let draftSupplyWarehouseId = 'MAIN';
let draftSupplyFileName = '';
let draftSupplyRequiresKiz = false;
let currentSuppliesView = 'planned';
let activeSupplyId = null;
let deletingSupplyId = null;

let roles = []; // загружается из базы (loadRoles)
let employees = []; // загружается из базы (loadEmployees)
let employeeCounter = 3;
let currentUser = null;
function myWarehouseId(){ return currentUser ? (currentUser.warehouseId || null) : null; }
function hasFullWarehouseAccess(){ return !myWarehouseId(); }
let currentEmployeesView = 'list';
let showingNewEmployeeForm = false;
let assemblyModeQueue = [];
let assemblySupplyQueue = [];
let assemblySupplyIndex = 0;
let consumables = [];
let kitComponents = [];
let expandedFbsSupplyIds = {};
let assemblyModeIndex = 0;
let fbsTrbxes = [];
let fbsTrbxLoadedFor = '';
let fbsSelectedOrders = [];
let ddsSelected = [];
let stocktakes = [];
let activeStocktakeId = null;
let stocktakeFinishing = false;
let lastStocktakeScanInfo = null;
let stocktakeScanHistory = [];
let warehouses = [];
let companySettings = { name:'', inn:'', kpp:'', legalAddress:'', bankDetails:'', directorName:'' };
let tochkaSettings = { token:'', customerCode:'', accountId:'' };
let tochkaSettingsOpen = false;
let fbsTariffs = [];
let ddsEntries = [];
const DDS_CATEGORIES = {
  income: ['Хранение', 'Приёмка', 'Упаковка/обработка коробов', 'Комиссия за услуги фулфилмента', 'Прочий доход'],
  expense: ['Зарплата сотрудникам', 'ФОТ склада', 'ФОТ администрации', 'ФОТ отдела продаж',
    'Расходные материалы (упаковка, скотч, этикетки)', 'Термоусадка', 'Транспорт и логистика', 'Логистика на склад МП',
    'Забор груза', 'Погрузка и разгрузка', 'Маркетинг и реклама', 'Аренда склада', 'Налоги',
    'Комиссии маркетплейсов', 'Обслуживание банка', 'Программное обеспечение и сервисы', 'Хозяйственные расходы',
    'Компенсации клиентам', 'Возвраты ПВЗ', 'Прочие расходы']
};
let editingEmployeeId = null;
let deletingEmployeeId = null;
let editingRoleId = null;

// ---------- HELPERS ----------
function toast(msg){
  const wrap = document.getElementById('toastWrap');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(()=>{ el.style.transition='opacity .3s'; el.style.opacity='0'; setTimeout(()=>el.remove(),300); }, 2600);
}

let soundEnabled = true;
try{ const s = localStorage.getItem('sklad42_sound'); if(s!==null) soundEnabled = s==='1'; }catch(e){}
function toggleSound(){
  soundEnabled = !soundEnabled;
  try{ localStorage.setItem('sklad42_sound', soundEnabled?'1':'0'); }catch(e){}
  document.querySelectorAll('.sound-toggle').forEach(btn=>{ btn.textContent = soundEnabled ? '🔊 Звук' : '🔇 Звук'; });
  if(soundEnabled) playBeep('ok');
}
// Скорость голоса: 1 — обычная, 2 — вдвое быстрее. Короткие фразы («Товар собран») понятны и на ×2,
// а название числа из нескольких слов («двести пятьдесят») на таком темпе у многих голосов
// «съедается» (звучит как «двет») — поэтому номер ячейки читается не быстрее CELL_RATE_MAX.
const CELL_RATE_MAX = 1.2;
let voiceRate = 2;
try{ const r = parseFloat(localStorage.getItem('sklad42_voice_rate')); if([1,1.5,2].includes(r)) voiceRate = r; }catch(e){}
function cellVoiceRate(){ return Math.min(voiceRate, CELL_RATE_MAX); }
function voiceRateSelectHtml(dark){
  const style = dark
    ? 'background:transparent;color:#fff;border:1px solid #3A362D;border-radius:8px;padding:8px 6px;font-size:12px;cursor:pointer'
    : 'background:#fff;color:var(--ink);border:1px solid var(--line);border-radius:8px;padding:5px 6px;font-size:12px;cursor:pointer';
  return `<select class="voice-rate-select" title="Скорость голоса" style="${style}" onchange="setVoiceRate(this.value)">
    ${[[1,'Голос ×1'],[1.5,'Голос ×1,5'],[2,'Голос ×2']].map(([v,l])=>`<option style="color:#000" value="${v}" ${voiceRate===v?'selected':''}>${l}</option>`).join('')}
  </select>`;
}
function setVoiceRate(v){
  const r = parseFloat(v);
  if(![1,1.5,2].includes(r)) return;
  voiceRate = r;
  try{ localStorage.setItem('sklad42_voice_rate', String(r)); }catch(e){}
  document.querySelectorAll('.voice-rate-select').forEach(s=>{ s.value = String(r); });
  // сразу даём послушать новую скорость: фраза и номер ячейки (у него темп ограничен отдельно)
  if(speakRu('Товар собран')) setTimeout(()=>announceCell(250), 1300);
}
let recentReceivingActions = [];
let lastScanInfo = null;
let scanHistory = [];
let receivingToBrak = {}; // { [supplyId]: true } — пока включено, сканы идут не на обычный склад, а в БРАК
function toggleReceivingToBrak(supplyId, checked){
  if(checked){ ensureBrakWarehouse(); receivingToBrak[supplyId] = true; toast('⚠ Режим приёмки брака включён — отсканированное пойдёт на склад «БРАК»'); }
  else { delete receivingToBrak[supplyId]; toast('Обычный режим приёмки'); }
  renderSuppliesTableWrap();
}
let kizScans = [];
let pendingKizItem = null;
let itemsListCollapsed = true;
let recentActionsCollapsed = true;
let kizListCollapsed = true;
function toggleItemsListCollapse(){
  itemsListCollapsed = !itemsListCollapsed;
  renderSuppliesTableWrap();
}
function toggleRecentActionsCollapse(){
  recentActionsCollapsed = !recentActionsCollapsed;
  renderSuppliesTableWrap();
}
function toggleKizListCollapse(){
  kizListCollapsed = !kizListCollapsed;
  renderSuppliesTableWrap();
}
function pushRecentAction(entry){
  recentReceivingActions.unshift({...entry, time: new Date()});
  if(recentReceivingActions.length > 20) recentReceivingActions.length = 20;
}
function renderRecentActionsFeed(limit){
  limit = limit || 6;
  const items = recentReceivingActions.slice(0, limit);
  if(!items.length) return `<p style="font-size:12px;color:var(--ink-faint);margin:0">Пока нет действий в этой сессии</p>`;
  return items.map(a=>{
    const hh = a.time.getHours().toString().padStart(2,'0');
    const mm = a.time.getMinutes().toString().padStart(2,'0');
    const ss = a.time.getSeconds().toString().padStart(2,'0');
    return `<div class="pick-row" style="padding:8px 0;background:transparent">
      <div style="flex:1;min-width:0">
        <div class="sku-name" style="font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${a.name}">${a.name}</div>
        <div class="sku-code mono">${hh}:${mm}:${ss}${a.cell?` · ячейка ${a.cell}`:''}${a.note?` · ${a.note}`:''}</div>
      </div>
      <div class="qty-need" style="color:${a.qty>=0?'var(--ok)':'var(--warn)'};font-weight:600;flex-shrink:0">${a.qty>=0?'+':''}${a.qty} шт</div>
    </div>`;
  }).join('');
}
function renderScanScoreboard(){
  const colors = {
    ok:    {border:'var(--ok)',   bg:'var(--ok-bg)',   text:'var(--ok)',   label:'ПРИНЯТО'},
    over:  {border:'#A06A00',     bg:'#FBEFDD',        text:'#A06A00',     label:'БОЛЬШЕ ПЛАНА'},
    brak:  {border:'var(--warn)', bg:'var(--warn-bg)', text:'var(--warn)', label:'ПРИНЯТО В БРАК'},
    error: {border:'var(--warn)', bg:'var(--warn-bg)', text:'var(--warn)', label:'НЕ НАЙДЕНО'},
    undone:{border:'var(--line)', bg:'var(--bg)',      text:'var(--ink-soft)', label:'ОТМЕНЕНО'}
  };
  if(!lastScanInfo){
    return `<div class="scoreboard-panel">
      <div class="scoreboard-cell" style="color:var(--ink-faint)">—</div>
      <p style="color:var(--ink-faint);font-size:13px;margin-top:10px">Ещё не было сканирований в этой сессии</p>
    </div>`;
  }
  const info = lastScanInfo;
  const c = colors[info.status] || colors.error;
  return `
    <div class="scoreboard-panel" style="border-color:${c.border};background:${c.bg}">
      <div class="scoreboard-cell" style="color:${info.cell?c.text:'var(--ink-faint)'}">${info.cell || '—'}</div>
      <div class="scoreboard-barcode mono">${info.barcode || '—'}</div>
      <div class="scoreboard-name">${info.name || 'Штрихкод не распознан'}</div>
      <div class="scoreboard-status" style="color:${c.text}">${c.label}</div>
      ${info.message ? `<div class="scoreboard-message">${info.message}</div>` : ''}
    </div>
  `;
}
function undoLastScan(){
  if(!scanHistory.length){ toast('Нечего отменять'); return; }
  const last=scanHistory[scanHistory.length-1];
  if(last.held){
    const s=supplies.find(x=>x.id===last.supplyId);
    if(!s||s.status==='received')return toast('Приёмка закрыта');
    return receiveHeld(s,s.items.find(x=>x.sku===last.sku&&(x.size||'')===last.size),-1,last.kiz,false,true);
  }
  const info = scanHistory.pop();
  const supply = supplies.find(s=>s.id===info.supplyId);
  if(!supply){ toast('Поставка не найдена'); return; }
  const item = supply.items.find(i=>i.sku===info.sku && (i.size||'')===(info.size||''));
  if(!item){ toast('Позиция не найдена'); return; }
  const undoWarehouse = info.warehouseId || supply.warehouseId || 'MAIN';
  item.receivedQty = Math.max(0, item.receivedQty - info.delta);
  if(undoWarehouse==='BRAK') item.defectQty = Math.max(0, (item.defectQty||0) - info.delta); // откатываем и учёт брака
  const inv = findInventoryItem(info.sku, supply.clientName, info.size||'', undoWarehouse);
  if(inv) inv.qty = Math.max(0, inv.qty - info.delta);
  logMovement(info.sku, info.name, -info.delta, 'Отмена скана', supply.clientName, info.size, undoWarehouse);
  saveSupplyItemCounts(supply.id, item).then(({error})=>{
    if(error) console.error(error);
  }).catch(e=>{ console.error(e); toast('Нет связи с базой — отмена не сохранилась'); });
  pushRecentAction({name:info.name, sku:info.sku, qty:-info.delta, note:'отмена скана'});
  toast(`Отменено: ${info.name} −${info.delta} шт${scanHistory.length?` (ещё можно отменить: ${scanHistory.length})`:''}`);
  lastScanInfo = {...info, canUndo: scanHistory.length>0, status:'undone', message: scanHistory.length ? `Отменено — в этой сессии есть ещё ${scanHistory.length} скан(ов) для отмены` : 'Последний скан отменён'};
  renderSuppliesTableWrap();
}

const MIN_KIZ_LENGTH = 20;
const NEXT_ORDER_QR_CODE = 'TELEPAK-NEXT-ORDER';
const US_LAYOUT_MAP = {
  Digit0:['0',')'], Digit1:['1','!'], Digit2:['2','@'], Digit3:['3','#'], Digit4:['4','$'],
  Digit5:['5','%'], Digit6:['6','^'], Digit7:['7','&'], Digit8:['8','*'], Digit9:['9','('],
  KeyA:['a','A'], KeyB:['b','B'], KeyC:['c','C'], KeyD:['d','D'], KeyE:['e','E'], KeyF:['f','F'],
  KeyG:['g','G'], KeyH:['h','H'], KeyI:['i','I'], KeyJ:['j','J'], KeyK:['k','K'], KeyL:['l','L'],
  KeyM:['m','M'], KeyN:['n','N'], KeyO:['o','O'], KeyP:['p','P'], KeyQ:['q','Q'], KeyR:['r','R'],
  KeyS:['s','S'], KeyT:['t','T'], KeyU:['u','U'], KeyV:['v','V'], KeyW:['w','W'], KeyX:['x','X'],
  KeyY:['y','Y'], KeyZ:['z','Z'],
  Minus:['-','_'], Equal:['=','+'], BracketLeft:['[','{'], BracketRight:[']','}'],
  Backslash:['\\','|'], Semicolon:[';',':'], Quote:["'",'"'], Comma:[',','<'], Period:['.','>'], Slash:['/','?'],
  Backquote:['`','~'], Space:[' ',' ']
};
// ---------- КИЗ: разделитель GS и приведение кода к стандартному виду ----------
// В полном коде «Честного знака» есть невидимые разделители GS (символ с кодом 29): после серийного
// номера и после ключа проверки. Сканер в режиме «клавиатура» передаёт GS как сочетание Ctrl+] —
// браузер на него ничего не вставляет, и разделители терялись (в базе оказывались коды на 2 символа
// короче настоящих). Теперь это сочетание перехватывается и вставляет настоящий GS.
const GS_CHAR = String.fromCharCode(29);
function kizKey(code){ return String(code||'').split(GS_CHAR).join(''); } // для сравнения кодов без учёта GS
function insertTextAtCursor(input, text){
  const start = input.selectionStart, end = input.selectionEnd;
  input.value = input.value.slice(0,start) + text + input.value.slice(end);
  input.selectionStart = input.selectionEnd = start + text.length;
}
// Убирает переводы строк и служебный префикс сканера («]d2»), а если GS по дороге потерялись —
// восстанавливает их по стандартной структуре: 01 GTIN(14) 21 серийный(13) GS 91 ключ(4) GS 92 хвост(44 или 88).
// Восстановление только при точном совпадении структуры — иначе код остаётся как есть.
function normalizeKizInput(raw){
  let code = String(raw||'').replace(/[\r\n]+/g,'').trim();
  code = code.replace(/^\][A-Za-z][0-9A-Za-z]/, '');
  const wrapped = /^(?:"01|\[\s*"01)/.test(code);
  const escaped = !code.includes(GS_CHAR) && /\\u001d/i.test(code);
  if(wrapped || escaped){
    try{
      const parsed = JSON.parse(wrapped ? code : '"'+code+'"');
      const decoded = Array.isArray(parsed) && parsed.length===1 ? parsed[0] : parsed;
      if(typeof decoded === 'string' && /^01\d{14}21/.test(decoded) && (decoded.includes(GS_CHAR) || !/\\u001d/i.test(decoded))){
        code = decoded;
      }else{
        return {code:'', restored:false, gsCount:0, invalidFormat:true};
      }
    }catch{
      return {code:'', restored:false, gsCount:0, invalidFormat:true};
    }
  }
  const complete = code.match(/^(01\d{14}21[\x21-\x7e]{13})([\x1d\uFFFD]?)(91[\x21-\x7e]{4})([\x1d\uFFFD]?)(92(?:[\x21-\x7e]{44}|[\x21-\x7e]{88}))$/);
  if(complete){
    const normalized = complete[1]+GS_CHAR+complete[3]+GS_CHAR+complete[5];
    return {code:normalized, restored:normalized!==code, gsCount:2};
  }
  return {code, restored:false, gsCount:code.split(GS_CHAR).length-1};
}
// Если сканер «напечатал» код при включённой русской раскладке (*DbEFl55V → *Вии2зцНП), возвращаем латиницу:
// каждая кириллическая буква заменяется на букву той же клавиши английской раскладки.
const RU_TO_EN_MAP = (()=>{
  const ru = 'йцукенгшщзхъфывапролджэячсмитьбюёЙЦУКЕНГШЩЗХЪФЫВАПРОЛДЖЭЯЧСМИТЬБЮЁ';
  const en = "qwertyuiop[]asdfghjkl;'zxcvbnm,.`QWERTYUIOP{}ASDFGHJKL:\"ZXCVBNM<>~";
  const m = {}; for(let i=0;i<ru.length;i++) m[ru[i]] = en[i]; return m;
})();
function fromRuLayout(str){
  const s = String(str==null?'':str);
  return /[а-яёА-ЯЁ]/.test(s) ? s.replace(/[а-яёА-ЯЁ]/g, c=>RU_TO_EN_MAP[c]||c) : s;
}
function forceEnglishInput(input, {f8AsGs=false} = {}){
  if(!input || input.dataset.forceEnDone) return;
  input.dataset.forceEnDone = '1';
  input.addEventListener('keydown', function(e){
    if((e.ctrlKey && !e.altKey && !e.metaKey && (e.code==='BracketRight' || e.key===']')) || e.key===GS_CHAR || (f8AsGs && e.key==='F8' && !e.ctrlKey && !e.altKey && !e.metaKey)){
      e.preventDefault();
      insertTextAtCursor(input, GS_CHAR);
      return;
    }
    if(e.ctrlKey || e.metaKey) return;
    if(e.key==='Enter' || e.key==='Backspace' || e.key==='Delete' || e.key==='Tab' ||
       e.key==='ArrowLeft' || e.key==='ArrowRight' || e.key==='Home' || e.key==='End') return;
    // Alt+код на цифровой клавиатуре — так сканер теперь вводит невидимый
    // разделитель (GS) внутри кода КИЗ. Тут не вмешиваемся, чтобы сработал
    // штатный механизм Windows. Но если Alt «залипнет» дольше нужного и под
    // него попадёт обычная буква — эту букву всё равно принудительно переводим
    // в английскую раскладку, а не пропускаем как есть (иначе именно так код
    // превращается в кириллицу и не проходит проверку у WB).
    if(e.altKey && e.code && e.code.startsWith('Numpad')) return;
    const mapped = US_LAYOUT_MAP[e.code];
    if(mapped){
      e.preventDefault();
      const ch = e.shiftKey ? mapped[1] : mapped[0];
      const start = input.selectionStart, end = input.selectionEnd;
      input.value = input.value.slice(0,start) + ch + input.value.slice(end);
      input.selectionStart = input.selectionEnd = start + 1;
    }
  });
}

// ---------- ЗВУК ----------
// Один общий AudioContext на всё приложение. Раньше каждый сигнал создавал новый контекст
// (и закрывал его): запуск аудиоустройства занимает заметное время — отсюда задержка звука при скане.
let audioCtx = null;
let lastBeepAt = 0, lastBeepType = '';
function getAudioCtx(){
  try{
    if(audioCtx && audioCtx.state!=='closed') return audioCtx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if(!AC) return null;
    audioCtx = new AC({latencyHint:'interactive'});
  }catch(e){ audioCtx = null; }
  return audioCtx;
}
// Браузер не даёт играть звук без действия пользователя, поэтому «будим» звук при первом
// касании страницы (клик, клавиша) — первый сигнал после входа не запаздывает.
function primeAudio(){
  try{
    const ctx = getAudioCtx();
    if(ctx && ctx.state==='suspended') ctx.resume();
    if(window.speechSynthesis && window.speechSynthesis.getVoices) window.speechSynthesis.getVoices();
    if(ctx && ctx.state==='running'){
      ['pointerdown','keydown','touchstart'].forEach(ev=>document.removeEventListener(ev, primeAudio, true));
    }
  }catch(e){}
}
['pointerdown','keydown','touchstart'].forEach(ev=>document.addEventListener(ev, primeAudio, {capture:true, passive:true}));

function playBeep(type){
  if(!soundEnabled) return;
  // два одинаковых сигнала подряд (например, из разных мест кода за один скан) не нужны
  const now = Date.now();
  if(type===lastBeepType && now-lastBeepAt < 80) return;
  lastBeepType = type; lastBeepAt = now;
  try{
    const ctx = getAudioCtx();
    if(!ctx) return;
    if(ctx.state==='suspended') ctx.resume();
    // ошибка — в 5 раз громче обычного сигнала (0.16 → 0.8), прямоугольная волна и двойной гудок:
    // такой тембр слышно в шумном цеху лучше, чем мягкий синус
    const [freq, dur, vol] = type==='error' ? [330, 0.22, 0.8] : type==='warn' ? [440, 0.14, 0.16] : [900, 0.09, 0.14];
    const wave = type==='error' ? 'square' : 'sine';
    const starts = type==='error' ? [0, 0.30] : [0];
    starts.forEach(off=>{
      const t0 = ctx.currentTime + off;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = wave;
      osc.frequency.value = freq;
      // короткие нарастание и спад громкости — без щелчков в начале и конце сигнала
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(vol, t0+0.004);
      gain.gain.setValueAtTime(vol, t0+dur-0.012);
      gain.gain.linearRampToValueAtTime(0, t0+dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0+dur+0.01);
    });
  }catch(e){ /* звук недоступен в этом браузере — не критично */ }
}

// Голос: выбираем русский ЛОКАЛЬНЫЙ голос — он стартует заметно быстрее сетевого
// (например, «Google русский» в Chrome ходит в интернет за каждой фразой).
let ruVoice = null;
let lastUtterance = null; // ссылка нужна, чтобы Chrome не «потерял» фразу сборщиком мусора до конца
function pickRuVoice(){
  try{
    const list = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
    const ru = list.filter(v=>/^ru/i.test(v.lang));
    return ru.find(v=>v.localService) || ru[0] || null;
  }catch(e){ return null; }
}
if('speechSynthesis' in window){
  ruVoice = pickRuVoice();
  try{ window.speechSynthesis.addEventListener('voiceschanged', ()=>{ ruVoice = pickRuVoice(); }); }catch(e){}
}

async function ensureCellAssigned(item){
  if(!item.barcode || item.cell) return item.cell || null;
  try{
    const { data, error } = await sb.rpc('next_cell_number');
    if(error){ console.error(error); toast('Не удалось выдать номер ячейки — проверьте интернет'); return null; }
    item.cell = data;
    return item.cell;
  }catch(e){
    console.error(e);
    toast('Не удалось выдать номер ячейки — проверьте интернет');
    return null;
  }
}
function announceCell(cellNumber){
  if(!soundEnabled || !cellNumber) return;
  try{
    if(window.speechSynthesis.speaking || window.speechSynthesis.pending){
      window.speechSynthesis.cancel();
    }
    const utter = new SpeechSynthesisUtterance(String(cellNumber));
    utter.lang = 'ru-RU';
    utter.rate = cellVoiceRate();
    const voice = ruVoice || pickRuVoice();
    if(voice) utter.voice = voice;
    lastUtterance = utter;
    window.speechSynthesis.speak(utter);
  }catch(e){ /* синтез речи недоступен в этом браузере — не критично */ }
}
// Произносит короткую фразу голосом (например, «Товар собран»). Уважает общий переключатель
// звука. Новая фраза прерывает ещё не договорённую предыдущую — при быстром сканировании
// важна последняя. Возвращает true, если речь запущена.
function speakRu(text){
  if(!soundEnabled || !text) return false;
  try{
    const synth = window.speechSynthesis;
    if(!synth) return false;
    if(synth.speaking || synth.pending) synth.cancel();
    const utter = new SpeechSynthesisUtterance(String(text));
    utter.lang = 'ru-RU';
    utter.rate = voiceRate;
    utter.volume = 1;
    const voice = ruVoice || pickRuVoice();
    if(voice) utter.voice = voice;
    lastUtterance = utter;
    synth.speak(utter);
    return true;
  }catch(e){ return false; /* синтез речи недоступен — не критично, остаётся окно и звуковой сигнал */ }
}
// Профилактика известного зависания speechSynthesis в Chrome при долгой работе:
// если движок простаивает, периодически сбрасываем его внутреннюю очередь.
if('speechSynthesis' in window){
  setInterval(()=>{
    try{
      if(!window.speechSynthesis.speaking && !window.speechSynthesis.pending){
        window.speechSynthesis.cancel();
      }
    }catch(e){}
  }, 12000);
}

function hasPermission(key){
  if(clientViewMode) return key==='inventory' || key==='portal-pack';
  if(key==='portal-pack') return false;
  if(key==='shifts') return !!currentUser;
  if(!currentUser) return false;
  const role = roles.find(r=>r.id===currentUser.roleId);
  if(key==='fbo') return role?.permissions?.fbo===true;
  if(!role) return true; // роль не назначена — не блокируем интерфейс из-за отсутствующих данных
  return role.permissions[key] !== false;
}
function applyNavPermissions(){
  if(clientViewMode) return; // в клиентском портале навигация уже настроена отдельно
  const visible = applyStaffMenu();
  const firstVisible = visible[0];
  const activeEl = document.querySelector('.nav-item.active[data-tab]');
  const activeTab = activeEl ? activeEl.dataset.tab : null;
  if(!visible.includes(activeTab)){
    if(firstVisible){ switchTab(firstVisible); }
    else {
      document.querySelectorAll('.section').forEach(s=>s.classList.remove('active'));
      toast('У вашей роли нет доступа ни к одному разделу — обратитесь к администратору');
    }
  }
}
let dashboardStats = null;
let dashboardFbs = null;      // заказы и начисления FBS за выбранный период
let dashFbsClient = '';       // фильтр по клиенту в блоке «Заказы FBS» (пусто — все)
let dashFbsDateBasis = 'created';
let dashboardLoadId = 0;
let dashFbsLoadId = 0;
function setDashboardPeriod(days){
  const to = new Date();
  const from = new Date(); from.setDate(from.getDate() - (days-1));
  document.getElementById('dashDateTo').value = to.toISOString().slice(0,10);
  document.getElementById('dashDateFrom').value = from.toISOString().slice(0,10);
  loadDashboard();
}
function updateDashFbsPanel(){
  const panel=document.getElementById('dashFbsPanel');
  if(panel)panel.outerHTML=renderDashFbsPanel();
}
let dashStatsAbort, dashFbsAbort;
async function dashRequest(name,args,controller){
  let timer;
  try{
    const timeout=new Promise((_,reject)=>{
      timer=setTimeout(()=>{reject(new Error('Превышено время ожидания'));controller.abort();},20000);
    });
    const result=await Promise.race([sb.rpc(name,args).abortSignal(controller.signal),timeout]);
    if(result.error||result.data==null)throw result.error||new Error('Нет ответа');
    return result.data;
  }finally{clearTimeout(timer);}
}
async function loadDashboard(){
  const loadId=++dashboardLoadId,user=currentUser;
  dashStatsAbort?.abort();dashFbsAbort?.abort();++dashFbsLoadId;
  const controller=dashStatsAbort=new AbortController();
  const body=document.getElementById('dashboardBody');
  let from=document.getElementById('dashDateFrom').value,to=document.getElementById('dashDateTo').value;
  if(!from||!to){
    const today=new Date(),start=new Date();start.setDate(start.getDate()-29);
    from=start.toISOString().slice(0,10);to=today.toISOString().slice(0,10);
    document.getElementById('dashDateFrom').value=from;
    document.getElementById('dashDateTo').value=to;
  }
  dashboardStats=null;dashboardFbs={loading:true};
  if(from>to){body.textContent='Дата начала должна быть не позже даты окончания';return;}
  body.innerHTML='<div class="panel empty" id="dashSummaryStatus" role="status">Загрузка сводки…</div>'+renderDashFbsPanel();
  void refreshDashFbs();
  try{
    const data=await dashRequest('get_dashboard_stats',{p_date_from:from,p_date_to:to},controller);
    if(loadId!==dashboardLoadId||user!==currentUser)return;
    renderDashboard(data);dashboardStats=data;
  }catch(e){
    if(loadId!==dashboardLoadId||user!==currentUser)return;
    console.error(e);
    const status=document.getElementById('dashSummaryStatus');
    if(status)status.innerHTML='Не удалось загрузить сводку. <button class="btn btn-ghost" onclick="loadDashboard()">Повторить</button>';
  }
}
function setDashFbsClient(name){
  dashFbsClient = name || '';
  return refreshDashFbs();
}
function setDashFbsDateBasis(basis){
  if(basis!=='created' && basis!=='shipped') return;
  dashFbsDateBasis = basis;
  return refreshDashFbs();
}
async function refreshDashFbs(){
  const id=++dashFbsLoadId,user=currentUser;
  dashFbsAbort?.abort();
  const controller=dashFbsAbort=new AbortController();
  const from=document.getElementById('dashDateFrom').value,to=document.getElementById('dashDateTo').value;
  const clientName=dashFbsClient,basis=dashFbsDateBasis,shipped=basis==='shipped',show=hasPermission('dds');
  if(!from||!to||from>to)return;
  const args={p_date_from:from,p_date_to:to,p_client_name:clientName||null};
  const state={from,to,clientName,basis,loading:true,revenue:show&&!shipped?{loading:true}:null};
  function paint(){
    if(id!==dashFbsLoadId||user!==currentUser)return;
    dashboardFbs=state;
    const panel=document.getElementById('dashFbsPanel');
    if(panel)panel.outerHTML=renderDashFbsPanel();
  }
  paint();
  const tasks=[dashRequest(shipped?'get_fbs_shipments_stats':'get_fbs_orders_stats',args,controller)
    .then(data=>{state.orders=data;if(shipped&&show)state.revenue=data.revenue||{error:true};})
    .catch(()=>{state.orders=null;}).finally(()=>{state.loading=false;paint();})];
  if(show&&!shipped)tasks.push(dashRequest('dashboard_fbs_accruals',args,controller)
    .then(data=>{state.revenue=data;}).catch(()=>{state.revenue={error:true};}).finally(paint));
  await Promise.all(tasks);
}
async function downloadDashFbsExcel(){
  const from = document.getElementById('dashDateFrom').value;
  const to = document.getElementById('dashDateTo').value;
  if(!from || !to || from>to){ toast('Укажите корректный период для выгрузки'); return; }
  if(typeof XLSX==='undefined'){ toast('Не удалось загрузить Excel. Обновите страницу.'); return; }

  if(dashboardFbs?.from!==from || dashboardFbs?.to!==to) await refreshDashFbs();
  const report = dashboardFbs;
  if(report?.from!==from || report?.to!==to || report.clientName!==dashFbsClient || report.basis!==dashFbsDateBasis) return;
  const days = report.orders?.byDay;
  if(!days?.length){ toast('Нет данных для выгрузки за выбранный период'); return; }

  const shipped = report.basis==='shipped';
  const firstDay = days[0].d;
  const lastDay = days[days.length-1].d;
  const rows = [
    ['Заказы FBS', shipped ? 'По дате отгрузки, МСК' : 'По дате создания, МСК'],
    ['Клиент', report.clientName || 'Все клиенты'],
    ['Период', firstDay, lastDay],
    [shipped ? 'Wildberries по дате закрытия поставки. Даты отгрузки Ozon недоступны.' : 'Включая отменённые заказы.'],
    [],
    shipped ? ['Дата', 'Wildberries'] : ['Дата', 'Wildberries', 'Ozon', 'Всего']
  ];
  const firstDataRow = rows.length;
  const excelEpoch = Date.UTC(1899, 11, 30);
  for(const {d,wb,ozon} of days){
    const dateSerial = (Date.parse(d+'T00:00:00Z')-excelEpoch)/86400000;
    rows.push(shipped ? [dateSerial,wb] : [dateSerial,wb,ozon,wb+ozon]);
  }
  const wbTotal = report.orders.wb.total;
  const ozonTotal = report.orders.ozon?.total;
  rows.push(shipped ? ['Итого',wbTotal] : ['Итого',wbTotal,ozonTotal,wbTotal+ozonTotal]);

  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet['!cols'] = [{wch:16},{wch:30},{wch:14},{wch:14}];
  for(let i=0;i<days.length;i++) sheet['A'+(firstDataRow+i+1)].z = 'dd"."mm"."yyyy';
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook,sheet,'Заказы по дням');
  XLSX.writeFile(workbook,`FBS_${shipped?'отгрузка':'создание'}_${firstDay}_${lastDay}.xlsx`);
}
const FBS_WB_COLOR = '#A33FB0';
const FBS_OZON_COLOR = '#1F6FEB';
function renderDashFbsRevenue(revenue, shipped){
  if(!revenue) return '';
  if(revenue.loading)return '<div role="status">Загрузка выручки…</div>';
  const heading = `<div class="eyebrow" style="margin-bottom:8px">Выручка FBS · ${shipped?'по дате отгрузки, МСК':'по дате начисления в ДДС'}</div>`;
  if(revenue.error) return `${heading}<div style="color:var(--ink-faint);font-size:13px;margin-bottom:14px">Не удалось загрузить выручку FBS <button class="btn btn-ghost" onclick="refreshDashFbs()">Повторить</button></div>`;
  const rubles = amount => `${(amount/100).toLocaleString('ru-RU',{maximumFractionDigits:2})} ₽`;
  if(shipped) return `${heading}<div class="stat-row" style="margin-bottom:14px">
    <div class="stat"><div class="val" style="color:${FBS_WB_COLOR}">${rubles(revenue.wb)}</div><div class="lbl">Начислено в ДДС за отгруженные заказы Wildberries</div></div>
  </div>`;
  return `${heading}<div class="stat-row" style="margin-bottom:14px">
    <div class="stat"><div class="val" style="color:${FBS_WB_COLOR}">${rubles(revenue.wb)}</div><div class="lbl">Выручка Wildberries</div></div>
    <div class="stat"><div class="val" style="color:${FBS_OZON_COLOR}">${rubles(revenue.ozon)}</div><div class="lbl">Выручка Ozon</div></div>
    <div class="stat"><div class="val" style="color:var(--ok)">${rubles(revenue.total)}</div><div class="lbl">Всего выручка FBS</div></div>
  </div>`;
}
function renderFbsOrdersChart(rows, w, h, showOzon){
  if(!rows || !rows.length) return `<div style="color:var(--ink-faint);font-size:13px;padding:20px 0">Нет данных за период</div>`;
  const max = Math.max(1, ...rows.map(r=>showOzon ? Math.max(r.wb, r.ozon) : r.wb));
  const padL = 34, padB = 22, padT = 8;
  const innerW = w - padL, innerH = h - padB - padT;
  const slot = innerW / rows.length;
  const barW = Math.max(1.5, Math.min(14, slot/2 - 1));
  const yOf = v => padT + innerH - (v / max) * innerH;
  const grid = [0, max/2, max].map(v=>`<line x1="${padL}" x2="${w}" y1="${yOf(v)}" y2="${yOf(v)}" stroke="var(--line)" stroke-width="1"></line><text x="${padL-6}" y="${yOf(v)+4}" text-anchor="end" font-size="10" fill="var(--ink-faint)">${Math.round(v)}</text>`).join('');
  const step = Math.max(1, Math.ceil(rows.length / 10));
  const fmt = d => `${d.slice(8,10)}.${d.slice(5,7)}`;
  const groups = rows.map((r, i)=>{
    const cx = padL + i*slot + slot/2;
    const wbH = (r.wb / max) * innerH, ozH = (r.ozon / max) * innerH;
    const label = i % step === 0 ? `<text x="${cx}" y="${h-6}" text-anchor="middle" font-size="10" fill="var(--ink-faint)">${fmt(r.d)}</text>` : '';
    return `<g><title>${fmt(r.d)}.${r.d.slice(0,4)}: WB ${r.wb}${showOzon?`, Ozon ${r.ozon}`:''}</title>
      <rect x="${padL + i*slot}" y="${padT}" width="${slot}" height="${innerH}" fill="transparent"></rect>
      <rect x="${showOzon ? cx-barW-0.5 : cx-barW/2}" y="${padT + innerH - wbH}" width="${barW}" height="${wbH}" fill="${FBS_WB_COLOR}" rx="1"></rect>
      ${showOzon?`<rect x="${cx + 0.5}" y="${padT + innerH - ozH}" width="${barW}" height="${ozH}" fill="${FBS_OZON_COLOR}" rx="1"></rect>`:''}${label}</g>`;
  }).join('');
  return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block">${grid}${groups}</svg>`;
}
function renderDashFbsPanel(){
  const f = dashboardFbs?.orders;
  const shipped = dashFbsDateBasis==='shipped';
  const clientOpts = `<option value="">Все клиенты</option>` + clients.map(c=>`<option value="${escapeHtml(c.name)}" ${c.name===dashFbsClient?'selected':''}>${escapeHtml(c.name)}</option>`).join('');
  const head = `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px">
      <div class="eyebrow">Заказы FBS за период · МСК</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <select class="search" aria-label="Дата для отчёта FBS" onchange="setDashFbsDateBasis(this.value)">
          <option value="created" ${shipped?'':'selected'}>По дате создания</option>
          <option value="shipped" ${shipped?'selected':''}>По дате отгрузки</option>
        </select>
        <select class="search" aria-label="Клиент для отчёта FBS" onchange="setDashFbsClient(this.value)">${clientOpts}</select>
        <button type="button" class="btn btn-ghost" onclick="downloadDashFbsExcel()" ${f?.byDay?.length?'':'disabled'}>Скачать Excel</button>
      </div>
    </div>`;
  const total = f && !shipped ? f.wb.total + f.ozon.total : 0;
  const canceled = f && !shipped ? f.wb.cancelled + f.ozon.cancelled : 0;
  return `<div id="dashFbsPanel" class="panel" style="padding:18px;margin-bottom:16px">
    ${head}
    ${dashboardFbs?.loading ? '<div style="font-size:13px" role="status">Загрузка заказов FBS…</div>'
    : f && shipped ? `<div class="stat-row" style="margin-bottom:14px">
      <div class="stat"><div class="val" style="color:${FBS_WB_COLOR}">${f.wb.total.toLocaleString('ru-RU')}</div><div class="lbl">Wildberries · по дате закрытия поставки</div></div>
      <div class="stat"><div class="val">—</div><div class="lbl">Ozon · фактические даты отгрузки не сохраняются</div></div>
    </div>` : f ? `<div class="stat-row" style="margin-bottom:14px">
      <div class="stat"><div class="val" style="color:${FBS_WB_COLOR}">${f.wb.total.toLocaleString('ru-RU')}</div><div class="lbl">Wildberries · из них отменено ${f.wb.cancelled.toLocaleString('ru-RU')}</div></div>
      <div class="stat"><div class="val" style="color:${FBS_OZON_COLOR}">${f.ozon.total.toLocaleString('ru-RU')}</div><div class="lbl">Ozon · из них отменено ${f.ozon.cancelled.toLocaleString('ru-RU')}</div></div>
      <div class="stat"><div class="val">${total.toLocaleString('ru-RU')}</div><div class="lbl">Всего заказов FBS</div></div>
      <div class="stat"><div class="val">${(total - canceled).toLocaleString('ru-RU')}</div><div class="lbl">Без отменённых</div></div>
    </div>` : `<div style="color:var(--ink-faint);font-size:13px">Не удалось загрузить заказы FBS <button class="btn btn-ghost" onclick="refreshDashFbs()">Повторить</button></div>`}
    ${renderDashFbsRevenue(dashboardFbs?.revenue, shipped)}
    ${f ? `<div style="font-size:12px;color:var(--ink-faint);margin-bottom:6px"><span style="color:${FBS_WB_COLOR}">■</span> Wildberries${shipped?' · отгружено заказов в день':` &nbsp; <span style="color:${FBS_OZON_COLOR}">■</span> Ozon · заказов в день`}</div>
    ${renderFbsOrdersChart(f.byDay, 900, 190, !shipped)}` : ''}
  </div>`;
}
function renderMiniBarChart(rows, w, h){
  if(!rows.length) return `<div style="color:var(--ink-faint);font-size:13px;padding:20px 0">Нет данных за период</div>`;
  const max = Math.max(1, ...rows.map(r=>Math.max(r.income, r.expense)));
  const barW = Math.max(4, Math.floor(w / rows.length) - 3);
  let x = 0;
  const bars = rows.map(r=>{
    const incH = Math.round((r.income/max) * (h-20));
    const expH = Math.round((r.expense/max) * (h-20));
    const bx = x; x += barW + 3;
    const incRect = `<rect x="${bx}" y="${h-incH}" width="${barW}" height="${incH}" fill="var(--ok)" rx="1"></rect>`;
    const expRect = r.expense>0 ? `<rect x="${bx}" y="${h-incH-expH}" width="${barW}" height="${expH}" fill="var(--warn)" rx="1"></rect>` : '';
    return `<g><title>${r.d}: доход ${r.income.toLocaleString('ru-RU')} ₽, расход ${r.expense.toLocaleString('ru-RU')} ₽</title>${incRect}${expRect}</g>`;
  }).join('');
  return `<svg viewBox="0 0 ${x} ${h}" style="width:100%;height:${h}px;display:block">${bars}</svg>`;
}
function renderDashboard(s){
  const body = document.getElementById('dashboardBody');
  const profit = s.income - s.expense;
  body.innerHTML = `
    <div class="stat-row" style="margin-bottom:16px">
      <div class="stat"><div class="val" style="color:var(--ok)">${Math.round(s.income).toLocaleString('ru-RU')} ₽</div><div class="lbl">Доход за период</div></div>
      <div class="stat"><div class="val" style="color:var(--warn)">${Math.round(s.expense).toLocaleString('ru-RU')} ₽</div><div class="lbl">Расход за период</div></div>
      <div class="stat"><div class="val" style="color:${profit>=0?'var(--ok)':'var(--warn)'}">${Math.round(profit).toLocaleString('ru-RU')} ₽</div><div class="lbl">Итого</div></div>
      <div class="stat"><div class="val">${s.activeWbOrders + s.activeOzonOrders}</div><div class="lbl">Активных заказов сейчас</div></div>
      <div class="stat"><div class="val">${s.totalLiters.toFixed(1)} л</div><div class="lbl">Занято на складе</div></div>
      <div class="stat"><div class="val">${s.activeClients}/${s.totalClients}</div><div class="lbl">Клиентов с остатками</div></div>
    </div>

    ${renderDashFbsPanel()}

    <div class="panel" style="padding:18px;margin-bottom:16px">
      <div class="eyebrow" style="margin-bottom:10px">Доход / расход по дням <span style="color:var(--ok)">■</span> доход <span style="color:var(--warn)">■</span> расход</div>
      ${renderMiniBarChart(s.byDay, 900, 140)}
    </div>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px">
      <div class="panel" style="padding:18px">
        <div class="eyebrow" style="margin-bottom:10px">Топ клиентов по выручке</div>
        ${s.topClients.length ? s.topClients.map(c=>`
          <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--line);font-size:13px">
            <span>${escapeHtml(c.client_name)}</span><span class="mono" style="font-weight:600">${Math.round(c.income).toLocaleString('ru-RU')} ₽</span>
          </div>`).join('') : `<div style="color:var(--ink-faint);font-size:13px">Нет данных</div>`}
      </div>
      <div class="panel" style="padding:18px">
        <div class="eyebrow" style="margin-bottom:10px">Активность сотрудников (движений за период)</div>
        ${s.employeeActivity.length ? s.employeeActivity.map(e=>`
          <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--line);font-size:13px">
            <span>${escapeHtml(e.employee_name)}</span><span class="mono" style="font-weight:600">${e.ops}</span>
          </div>`).join('') : `<div style="color:var(--ink-faint);font-size:13px">Нет данных</div>`}
      </div>
    </div>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">
      <div class="panel" style="padding:18px">
        <div class="eyebrow" style="margin-bottom:10px">Заказы за период по статусам</div>
        <div style="font-size:12px;color:var(--ink-faint);margin-bottom:4px">WB</div>
        ${s.wbOrdersByStatus.length ? s.wbOrdersByStatus.map(o=>`
          <div style="display:flex;justify-content:space-between;padding:4px 0;font-size:13px">
            <span>${escapeHtml(o.status)}</span><span class="mono">${o.cnt}</span>
          </div>`).join('') : `<div style="color:var(--ink-faint);font-size:12px">Нет заказов WB за период</div>`}
        <div style="font-size:12px;color:var(--ink-faint);margin:10px 0 4px">Ozon</div>
        ${s.ozonOrdersByStatus.length ? s.ozonOrdersByStatus.map(o=>`
          <div style="display:flex;justify-content:space-between;padding:4px 0;font-size:13px">
            <span>${escapeHtml(o.status)}</span><span class="mono">${o.cnt}</span>
          </div>`).join('') : `<div style="color:var(--ink-faint);font-size:12px">Нет заказов Ozon за период</div>`}
      </div>
      <div class="panel" style="padding:18px">
        <div class="eyebrow" style="margin-bottom:10px">Наименьшие остатки (не ноль)</div>
        ${s.lowStock.length ? s.lowStock.map(i=>`
          <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--line);font-size:13px">
            <span>${escapeHtml(i.name)}${i.size?` (${escapeHtml(i.size)})`:''}${i.client_name?` · ${escapeHtml(i.client_name)}`:''}</span>
            <span class="mono" style="font-weight:600;color:var(--warn)">${i.qty} шт</span>
          </div>`).join('') : `<div style="color:var(--ink-faint);font-size:13px">Нет данных</div>`}
      </div>
    </div>
  `;
}
const PORTAL_SIDEBAR_TABS = new Set(['inventory','portal-supplies','portal-kiz','portal-pack']);
let staffSectionLoads = null;
let sidebarNavigation = 0;
const sidebarLoadingStatus = document.createElement('div');
sidebarLoadingStatus.className = 'panel empty sidebar-loading-status';
sidebarLoadingStatus.setAttribute('role','status');
sidebarLoadingStatus.textContent = 'Загружаем данные раздела…';
function requestedSidebarTab(){
  return new URLSearchParams(location.hash.slice(1)).get('view');
}
function canOpenSidebarTab(tab){
  if(!tab || !document.getElementById('tab-'+tab)) return false;
  return clientViewMode ? PORTAL_SIDEBAR_TABS.has(tab) : !tab.startsWith('portal-') && hasPermission(tab);
}
function switchTab(tab){
  if(!canOpenSidebarTab(tab)){
    toast('Нет доступа к этому разделу');
    return false;
  }
  const navigation = ++sidebarNavigation;
  const user = currentUser;
  const section = document.getElementById('tab-'+tab);
  document.querySelectorAll('.nav-item').forEach(n=>n.classList.toggle('active', n.dataset.tab===tab));
  document.querySelectorAll('.section').forEach(s=>s.classList.remove('active','sidebar-loading'));
  sidebarLoadingStatus.remove();
  section.classList.add('active');
  const load = tab!=='shifts' && !clientViewMode && staffSectionLoads
    ? staffSectionLoads.sections.get(tab) || staffSectionLoads.all : null;
  if(load?.pending){
    section.classList.add('sidebar-loading');
    section.append(sidebarLoadingStatus);
    void load.done.then(()=>{
      if(navigation!==sidebarNavigation || user!==currentUser || !canOpenSidebarTab(tab)) return;
      sidebarLoadingStatus.remove();
      section.classList.remove('sidebar-loading');
      renderSidebarTab(tab);
    }).catch(console.error);
  }else{
    renderSidebarTab(tab);
  }
  if(!clientViewMode && staffMenuAccountId){
    try{ localStorage.setItem('sklad42_active_tab:'+staffMenuAccountId, tab); }catch(e){}
  }
  return true;
}
function renderSidebarTab(tab){
  if(tab==='dashboard' && !dashboardStats) loadDashboard();
  if(tab==='inventory') renderInventory();
  if(tab==='clients') renderClients();
  if(tab==='storage') renderStorage();
  if(tab==='supplies') renderSuppliesTab();
  if(tab==='outbound') renderOutbound();
  if(tab==='fbs') renderFbsOrders();
  if(tab==='fbo') renderFboTab();
  if(tab==='dds') renderDds();
  if(tab==='stocktake') renderStocktakeList();
  if(tab==='warehouses') renderWarehouses();
  if(tab==='consumables') renderConsumables();
  if(tab==='returns') renderReturns();
  if(tab==='ozon') renderOzon();
  if(tab==='portal-supplies'){ renderPortalSupplyDraftRows(); renderPortalSuppliesList(); }
  if(tab==='portal-kiz') renderPortalKizList();
  if(tab==='packing') packLoadStaff();
  if(tab==='kizdup') kizDupFocus();
  if(tab==='prsettings') prSettingsRender();
  if(tab==='portal-pack') packLoadPortal();
  if(tab==='journal') renderJournal();
  if(tab==='employees') renderEmployeesTab();
  if(tab==='shifts') void renderStaffWork();
}
document.getElementById('sidebarEl').addEventListener('click',event=>{
  const link = event.target.closest('a.nav-item[data-tab]');
  if(!link || event.defaultPrevented || event.button!==0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if(switchTab(link.dataset.tab)){
    history.replaceState(null,'',link.hash);
    closeMobileSidebar();
  }
});
function toggleMobileSidebar(){
  document.getElementById('sidebarEl').classList.toggle('open');
  document.getElementById('sidebarOverlay').classList.toggle('open');
}
function closeMobileSidebar(){
  document.getElementById('sidebarEl').classList.remove('open');
  document.getElementById('sidebarOverlay').classList.remove('open');
}
