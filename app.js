// ═══════════════════════════════════════════════════════════════
// Ярмарка — Сбор аренды (операционный день). Прототип v1.
// Данные: Supabase (pavilions, checkins, admin_profiles — те же, что в «Плане»)
// ═══════════════════════════════════════════════════════════════
const SUPABASE_URL = 'https://ojmdqdkuzqumxnwhjhuj.supabase.co';
const SUPABASE_KEY = 'sb_publishable_0onwjwMvQCiBuALjTmR9cQ__FcM8ppS';
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const $ = id => document.getElementById(id);
const fmtRub = n => Math.round(+n || 0).toLocaleString('ru-RU') + ' ₽';
const initials = fio => (fio || '').split(/\s+/).map(w => w[0] || '').slice(0, 2).join('').toUpperCase();

const state = {
  admin: null,            // { user_id, fio, role, email }
  pavilions: [],          // из Supabase
  checkins: new Map(),    // pavilion_id -> чекин за сегодня
  today: new Date().toISOString().slice(0, 10),   // тот же день, что считает мобильное приложение (UTC)
  date: new Date().toISOString().slice(0, 10),    // выбранный в календаре день
  filter: 'all',
  search: '',
  expanded: null,         // pavilion_id открытой строки
  paySupport: null,       // есть ли колонка pay_method (миграция выполнена?)
  saving: false,
};
const POSITIONS = {
  ovoshnoy: [['kfk', 'КФК'], ['term', 'Терминал'], ['ugl', 'Угловые'], ['prist', 'Приставки']],
  region:   [['kfk', 'КФК'], ['ugl', 'Угл/Пристав']],
};

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2500);
}

// ═══ ВХОД ═══
async function loadAdminList() {
  const { data } = await sb.from('admin_profiles').select('user_id, fio, role, login').order('login');
  const list = $('admin-list');
  if (!data || !data.length) {
    list.innerHTML = '<div style="color:var(--text2);font-size:13px;text-align:center;padding:16px">Список администраторов пуст</div>';
    return;
  }
  state._admins = data;
  list.innerHTML = data.map(a => `
    <button class="admin-row" onclick="selectAdmin('${a.user_id}', this)">
      <span class="avatar">${initials(a.fio)}</span>
      <span><div class="name">${a.fio}</div>
      <div class="role ${a.role === 'senior' ? 'senior' : ''}">${a.role === 'senior' ? 'Старший администратор' : 'Администратор'}</div></span>
      <span class="radio"></span>
    </button>`).join('');
}
function selectAdmin(id, el) {
  document.querySelectorAll('.admin-row').forEach(r => r.classList.remove('selected'));
  el.classList.add('selected');
  state._sel = id;
  $('btn-login').disabled = !$('auth-pass').value.trim();
}
$('auth-pass').addEventListener('input', () => {
  $('btn-login').disabled = !(state._sel && $('auth-pass').value.trim());
});
async function doLogin() {
  const adm = (state._admins || []).find(a => a.user_id === state._sel);
  if (!adm) return;
  const btn = $('btn-login');
  btn.disabled = true; btn.textContent = 'Вход…';
  const { error } = await sb.auth.signInWithPassword({ email: adm.login, password: $('auth-pass').value });
  btn.disabled = false; btn.textContent = 'Войти';
  if (error) { $('login-msg').textContent = 'Неверный пароль'; return; }
  state.admin = { user_id: adm.user_id, fio: adm.fio, role: adm.role, email: adm.login };
  startApp();
}
async function doLogout() {
  await sb.auth.signOut();
  location.reload();
}
async function checkSession() {
  const { data } = await sb.auth.getSession();
  if (!data.session) return;            // остаёмся на экране входа
  const uid = data.session.user.id;
  const { data: p } = await sb.from('admin_profiles').select('user_id, fio, role, login').eq('user_id', uid).single();
  if (!p) return;
  state.admin = { user_id: p.user_id, fio: p.fio, role: p.role, email: p.login || data.session.user.email };
  startApp();
}
function showAuth() {
  $('view-app').hidden = true;
  $('view-auth').hidden = false;
  loadAdminList();
}

// ═══ ЗАГРУЗКА ДАННЫХ ═══
async function startApp() {
  $('view-auth').hidden = true;
  $('view-app').hidden = false;
  $('hdr-ava').textContent = initials(state.admin.fio);
  $('hdr-who').textContent = state.admin.fio + (state.admin.role === 'senior' ? ' · старший' : '');
  $('hdr-date').textContent = 'Смена от ' + new Date().toLocaleDateString('ru-RU');

  const [pavRes, , payRes] = await Promise.all([
    sb.from('pavilions').select('id, tenant, building_id, building_label, building_type, rate_kfk, rate_term, rate_ugl, rate_prist, debt'),
    Promise.resolve(),
    sb.from('checkins').select('pay_method').limit(1),   // проверка миграции pay_method
  ]);
  if (pavRes.error) { toast('Ошибка загрузки мест: ' + pavRes.error.message, 'error'); return; }

  state.pavilions = (pavRes.data || []).sort((a, b) => {
    if (a.building_type !== b.building_type) return a.building_type === 'ovoshnoy' ? -1 : 1;
    const an = parseInt(a.id, 10), bn = parseInt(b.id, 10);
    if (an !== bn) return (isNaN(an) ? 999999 : an) - (isNaN(bn) ? 999999 : bn);
    return String(a.id).localeCompare(String(b.id), 'ru');
  });
  state.paySupport = !payRes.error;

  $('date-pick').value = state.date;
  $('date-pick').max = state.today;
  await loadDayCheckins();
  applyDateUI();
  renderAll();
}

async function loadDayCheckins(){
  state._loadSeq = (state._loadSeq || 0) + 1;
  const seq = state._loadSeq;
  const { data, error } = await sb.from('checkins').select('*').eq('date_key', state.date);
  if (seq !== state._loadSeq) return; // пришёл более поздний запрос — старый отбрасываем
  if (error) { toast('Ошибка загрузки дня: ' + error.message, 'error'); return; }
  state.checkins = new Map((data || []).map(c => [String(c.pavilion_id), c]));
  updateFilterLabels();
  const el = $('upd-meta');
  if (el) el.textContent = 'Обновлено в ' + new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}
function updateFilterLabels(){
  const c5 = state.pavilions.filter(p => p.building_type === 'ovoshnoy').length;
  const c2 = state.pavilions.length - c5;
  const todo = state.pavilions.filter(p => !state.checkins.has(String(p.id))).length;
  let ne = 0;
  for (const c of state.checkins.values()) if (c.status === 'ne_sdano') ne++;
  const debt = state.pavilions.filter(p => +p.debt > 0).length;
  const labels = { all: `Все · ${state.pavilions.length}`, ovoshnoy: `С5 Овощной · ${c5}`, region: `С2 Бабушкин · ${c2}`, todo: `Не обработано · ${todo}`, ne: `Не сдано · ${ne}`, debt: `С долгом · ${debt}` };
  document.querySelectorAll('#chips .chip').forEach(ch => { ch.textContent = labels[ch.dataset.f] || ch.textContent; });
}

// ── Переключение дня по календарю ──
function isPastView(){ return state.date !== state.today; }
function addDaysISO(iso, days){
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function fmtDateHuman(iso){
  return new Date(iso + 'T12:00:00').toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long' });
}
async function changeDate(days){
  let next = addDaysISO(state.date, days);
  if (next > state.today) next = state.today;
  if (next < '2026-01-01') next = '2026-01-01';
  if (next === state.date) return;
  await setDay(next);
}
async function setDateFromInput(v){
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
  let d = v > state.today ? state.today : v;
  await setDay(d);
}
async function goToday(){ await setDay(state.today); }
async function setDay(d){
  state.date = d;
  state.expanded = null;
  $('date-pick').value = d;
  applyDateUI();
  await loadDayCheckins();
  renderAll();
}
function applyDateUI(){
  const past = isPastView();
  $('past-banner').hidden = !past;
  $('btn-today').classList.toggle('today-chip', past);
  $('btn-today').classList.toggle('active', past);
  $('btn-next-day').disabled = !past;
  $('btn-next-day').style.opacity = past ? '1' : '.35';
  $('verify-box').hidden = past;
  $('btn-close').hidden = past;
  $('day-sum-lbl').textContent = past ? 'Собрано за ' + new Date(state.date + 'T12:00:00').toLocaleDateString('ru-RU') : 'Собрано за день';
  $('ks-head-l').textContent = past ? 'Собрано за этот день' : 'В кассе за смену';
  $('hdr-date').textContent = (past ? 'Просмотр: ' : 'Смена: ') + fmtDateHuman(state.date);
}

// ── Ручное и автоматическое обновление «Смены» ──
let _refreshBusy = false;
async function refreshShiftData(manual = false){
  if (!state.admin || _refreshBusy) return;
  if (!manual && state.expanded !== null) return; // строка сейчас редактируется — не сбиваем ввод
  _refreshBusy = true;
  try {
    const curToday = new Date().toISOString().slice(0, 10);
    if (state.date === state.today) state.date = curToday;
    state.today = curToday;
    $('date-pick').max = state.today;
    $('date-pick').value = state.date;
    if (manual) {
      state.expanded = null;
      const pavRes = await sb.from('pavilions').select('id, tenant, building_id, building_label, building_type, rate_kfk, rate_term, rate_ugl, rate_prist, debt');
      if (!pavRes.error && pavRes.data) {
        state.pavilions = pavRes.data.sort((a, b) => {
          if (a.building_type !== b.building_type) return a.building_type === 'ovoshnoy' ? -1 : 1;
          const an = parseInt(a.id, 10), bn = parseInt(b.id, 10);
          if (an !== bn) return (isNaN(an) ? 999999 : an) - (isNaN(bn) ? 999999 : bn);
          return String(a.id).localeCompare(String(b.id), 'ru');
        });
      }
    }
    await loadDayCheckins();
    applyDateUI();
    renderAll();
    const t = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    $('upd-meta').textContent = manual ? 'Обновлено в ' + t : 'Авто · ' + t;
  } finally {
    _refreshBusy = false;
  }
}
function manualRefresh(){ return refreshShiftData(true); }
setInterval(() => {
  if (document.hidden || !state.admin) return;
  if ($('view-app').hidden || $('tab-smena').hidden) return;
  refreshShiftData(false);
}, 15000);

// ═══ СТАТИСТИКА ═══
function calcStats() {
  let collected = 0, cash = 0, card = 0, done = 0, ne = 0;
  for (const c of state.checkins.values()) {
    if (c.status === 'sdano') {
      collected += +c.total_amount || 0;
      done++;
      if (state.paySupport) { (c.pay_method === 'card' ? card += +c.total_amount || 0 : cash += +c.total_amount || 0); }
      else cash += +c.total_amount || 0;
    } else ne++;
  }
  return { collected, cash, card, done, ne, left: state.pavilions.length - state.checkins.size };
}

// ═══ РЕНДЕР ═══
function onSearchInput(v){ state.search = v; renderList(); }
function setFilter(f, el) {
  state.filter = f;
  // клик по сектору сбрасывает строку поиска — иначе фильтр + старый поиск скрывают всё («Ничего не найдено»)
  if (state.search) { state.search = ''; $('search').value = ''; }
  document.querySelectorAll('#chips .chip').forEach(c => c.classList.remove('active'));
  el.classList.add('active');
  renderList();
}
function visiblePavilions() {
  const q = state.search.trim().toLowerCase();
  return state.pavilions.filter(p => {
    if (state.filter === 'ovoshnoy' || state.filter === 'region') { if (p.building_type !== state.filter) return false; }
    if (state.filter === 'todo' && state.checkins.has(String(p.id))) return false;
    if (state.filter === 'ne') {
      const c = state.checkins.get(String(p.id));
      if (!c || c.status !== 'ne_sdano') return false;
    }
    if (state.filter === 'debt' && !(+p.debt > 0)) return false;
    if (q && !String(p.id).toLowerCase().includes(q) && !(p.tenant || '').toLowerCase().includes(q)) return false;
    return true;
  });
}
function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}
function tariffsLine(p) {
  const t = [];
  if (+p.rate_kfk) t.push(`КФК ${(+p.rate_kfk).toLocaleString('ru-RU')}`);
  if (+p.rate_term) t.push(`Терм ${(+p.rate_term).toLocaleString('ru-RU')}`);
  if (+p.rate_ugl) t.push(`Угл ${(+p.rate_ugl).toLocaleString('ru-RU')}`);
  if (+p.rate_prist) t.push(`Пр ${(+p.rate_prist).toLocaleString('ru-RU')}`);
  return t.join(' · ');
}
function renderAll() { renderStats(); renderList(); renderFeed(); }
function renderStats() {
  const s = calcStats();
  $('st-collected').textContent = fmtRub(s.collected);
  $('st-bar').style.width = state.pavilions.length ? Math.round(s.done / state.pavilions.length * 100) + '%' : '0%';
  $('st-progress').textContent = `Обработано ${s.done + s.ne} из ${state.pavilions.length} (${s.done ? Math.round(s.done / state.pavilions.length * 100) : 0}%)`;
  $('ks-total').textContent = fmtRub(s.collected);
  $('ks-cash-row').hidden = false;
  $('ks-cash').textContent = fmtRub(s.cash);
  $('ks-card-row').hidden = !state.paySupport;
  $('ks-card').textContent = fmtRub(s.card);
  $('ks-done').textContent = s.done;
  $('ks-ne').textContent = s.ne;
  $('ks-left').textContent = s.left;
  onVerify();
}
function renderList() {
  const rows = visiblePavilions();
  $('list').innerHTML = rows.length
    ? rows.map(p => rowHTML(p)).join('')
    : '<div class="empty">Ничего не найдено. Очистите поиск или выберите «Все».</div>';
  $('list-more').hidden = false;
  $('list-more').textContent = `Найдено мест: ${rows.length}`;
}
function checkinPositionsLine(c){
  const parts = [];
  if (c.kfk_on) parts.push(`КФК ${(+c.kfk_sum || 0).toLocaleString('ru-RU')}`);
  if (c.term_on) parts.push(`Терм ${(+c.term_sum || 0).toLocaleString('ru-RU')}`);
  if (c.ugl_on) parts.push(`Угл ${(+c.ugl_sum || 0).toLocaleString('ru-RU')}`);
  if (c.prist_on) parts.push(`Пр ${(+c.prist_sum || 0).toLocaleString('ru-RU')}`);
  return parts.join(' · ');
}
function rowHTML(p) {
  const key = String(p.id);
  const c = state.checkins.get(key) || state.checkins.get(p.id);
  const past = isPastView();
  const isOpen = state.expanded === key && !past;
  const tag = p.building_type === 'ovoshnoy' ? '<span class="tag c5">С5 Овощной</span>' : '<span class="tag c2">С2 Бабушкин</span>';
  const debt = +p.debt > 0 ? `<span class="debt">Долг ${fmtRub(p.debt)}</span>` : '';
  const posLine = (c && c.status === 'sdano') ? `<div class="pos-line">${checkinPositionsLine(c)}</div>` : '';
  let right = '';
  if (!c) {
    right = past
      ? `<div class="state" style="color:var(--text3)">Не обработано</div>`
      : `<div class="act">
        <button class="btn btn-ok" onclick="expandEditor('${key}')">✓ Сдано</button>
        <button class="btn btn-no" onclick="markNotPaid('${key}')">✗ Не сдано</button>
      </div>`;
  } else if (c.status === 'sdano') {
    right = `<div class="state ok">${fmtRub(c.total_amount)}<br>
      <span class="t">${fmtTime(c.updated_at || c.scanned_at)}${state.paySupport ? (c.pay_method === 'card' ? ' · терминал' : ' · нал') : ''}${!past ? ` · <span class="edit" onclick="expandEditor('${key}')">✎</span>` : ''}</span></div>`;
  } else {
    const ph = c.photo_path ? `<button class="btn btn-photo" onclick="viewPhoto('${key}')">📷 Фото</button>` : '';
    right = `<div class="act"><div class="state bad">Не сдано<br><span class="t">${fmtTime(c.updated_at || c.scanned_at)}${!past ? ` · <span class="edit" onclick="expandEditor('${key}')">✎</span>` : ''}</span></div>${ph}</div>`;
  }
  return `<div class="row ${c ? (c.status === 'sdano' ? 'done' : 'ne') : ''}">
    <div class="num">№ ${key}<small>${p.building_id || ''}</small></div>
    <div class="tenant">
      <div class="name">${(p.tenant || 'Свободно')}</div>
      <div class="meta">${tag}<span class="tariffs">${tariffsLine(p)}</span></div>
      ${posLine}
    </div>
    ${debt}
    <div style="flex:1"></div>
    ${right}
    ${isOpen ? editorHTML(p, c) : ''}
  </div>`;
}

// ── Редактор сумм в строке ──
function editorHTML(p, existing) {
  const isC5 = p.building_type === 'ovoshnoy';
  const canEdit = state.admin.role === 'senior';
  const vals = {};
  for (const [k] of POSITIONS[p.building_type]) {
    vals[k] = existing ? { sum: +existing[k + '_sum'] || 0, on: !!existing[k + '_on'] }
                       : { sum: +p['rate_' + k] || 0, on: false };
  }
  const pay = existing && existing.pay_method ? existing.pay_method : 'cash';
  const posHtml = POSITIONS[p.building_type].map(([k, label]) => `
    <div class="pos">
      <span class="box ${vals[k].on ? 'on' : ''}" id="pos-${k}-box" onclick="togglePos('${k}')">${vals[k].on ? '✓' : ''}</span>
      <span class="nm">${label}</span>
      <input class="sm" id="pos-${k}-sum" type="number" value="${vals[k].sum}" ${canEdit ? '' : 'readonly'} oninput="recalcEditor()">
    </div>`).join('');
  return `<div class="editor">
    <div class="positions">${posHtml}</div>
    <div class="ed-foot">
      ${state.paySupport ? `<div class="seg">
        <button id="pay-cash" class="${pay === 'cash' ? 'on' : ''}" onclick="setPay('cash')">Наличные</button>
        <button id="pay-card" class="${pay === 'card' ? 'on' : ''}" onclick="setPay('card')">Терминал</button>
      </div>` : ''}
      <span class="ed-total">Итого: <b class="mono" id="ed-total">0 ₽</b></span>
      <button class="btn btn-ok" onclick="savePaid('${p.id}')">Сохранить</button>
      <button class="btn btn-ghost" onclick="collapseEditor()">Отмена</button>
    </div>
  </div>`;
}
function expandEditor(id) {
  state.expanded = id;
  state._pay = (state.checkins.get(id) || {}).pay_method || 'cash';
  renderList();
  setTimeout(recalcEditor, 0);
}
function collapseEditor() { state.expanded = null; renderList(); }
function togglePos(k) {
  const box = $(`pos-${k}-box`);
  box.classList.toggle('on');
  box.textContent = box.classList.contains('on') ? '✓' : '';
  recalcEditor();
}
function setPay(m) {
  state._pay = m;
  $('pay-cash').classList.toggle('on', m === 'cash');
  $('pay-card').classList.toggle('on', m === 'card');
}
function editorTotal() {
  let t = 0;
  for (const [k] of POSITIONS.ovoshnoy) {
    const box = $(`pos-${k}-box`), sum = $(`pos-${k}-sum`);
    if (box && sum && box.classList.contains('on')) t += +sum.value || 0;
  }
  return t;
}
function recalcEditor() { const el = $('ed-total'); if (el) el.textContent = fmtRub(editorTotal()); }

// ═══ СОХРАНЕНИЕ ═══
async function upsertCheckin(p, status, amounts, pay) {
  if (isPastView()) { toast('Прошедший день открыт только для просмотра', 'error'); return false; }
  if (state.saving) return false;
  state.saving = true;
  const ex = state.checkins.get(p.id);
  const row = {
    pavilion_id: p.id,
    date_key: state.today,
    status,
    object_type: p.building_type,
    kfk_sum: amounts.kfk?.sum || 0, kfk_on: !!amounts.kfk?.on,
    term_sum: amounts.term?.sum || 0, term_on: !!amounts.term?.on,
    ugl_sum: amounts.ugl?.sum || 0, ugl_on: !!amounts.ugl?.on,
    prist_sum: amounts.prist?.sum || 0, prist_on: !!amounts.prist?.on,
    scan_admin_id: ex?.scan_admin_id || state.admin.user_id,
    scan_admin_fio: ex?.scan_admin_fio || state.admin.fio,
    last_admin_id: state.admin.user_id,
    last_admin_fio: state.admin.fio,
    updated_at: new Date().toISOString(),
  };
  if (state.paySupport) row.pay_method = status === 'sdano' ? pay : 'cash';
  const { error } = await sb.from('checkins').upsert(row, { onConflict: 'pavilion_id,date_key' });
  if (error) {
    state.saving = false;
    toast('Ошибка сохранения: ' + error.message, 'error');
    return false;
  }
  // забираем строку с итогом от триггера
  const { data } = await sb.from('checkins').select('*').eq('pavilion_id', p.id).eq('date_key', state.today).single();
  if (data) state.checkins.set(p.id, data);
  state.saving = false;
  return true;
}
async function savePaid(id) {
  const p = state.pavilions.find(x => x.id === id);
  if (!p) return;
  const amounts = {};
  for (const [k] of POSITIONS[p.building_type]) {
    amounts[k] = { sum: +$(`pos-${k}-sum`).value || 0, on: $(`pos-${k}-box`).classList.contains('on') };
  }
  const okSave = await upsertCheckin(p, 'sdano', amounts, state._pay || 'cash');
  if (!okSave) return;
  state.expanded = null;
  renderAll();
  toast(`№ ${id} — сохранено`, 'success');
}
async function markNotPaid(id) {
  const p = state.pavilions.find(x => x.id === id);
  if (!p) return;
  const amounts = {};
  for (const [k] of POSITIONS[p.building_type]) amounts[k] = { sum: 0, on: false };
  const okSave = await upsertCheckin(p, 'ne_sdano', amounts, 'cash');
  if (!okSave) return;
  if (state.expanded === id) state.expanded = null;
  renderAll();
  toast(`№ ${id} — не сдано`, 'error');
}

// ═══ ЛЕНТА / СВЕРКА / ЗАКРЫТИЕ ═══
function renderFeed() {
  const items = [...state.checkins.values()]
    .sort((a, b) => new Date(b.updated_at || b.scanned_at) - new Date(a.updated_at || a.scanned_at))
    .slice(0, 8);
  if (!items.length) { $('feed').innerHTML = '<div class="it"><span style="color:var(--text3)">Пока пусто</span></div>'; return; }
  const name = id => (state.pavilions.find(p => p.id === id) || {}).tenant || '';
  $('feed').innerHTML = items.map(c => `
    <div class="it"><span>№ ${c.pavilion_id} ${name(c.pavilion_id) ? name(c.pavilion_id).split(' ')[0] : ''} — ${c.status === 'sdano' ? fmtRub(c.total_amount) : 'не сдано'}</span>
    <span class="m">${fmtTime(c.updated_at || c.scanned_at)}</span></div>`).join('');
}
function onVerify() {
  const s = calcStats();
  const v = +$('cash-verify').value;
  const res = $('verify-result');
  if (!v && v !== 0 || $('cash-verify').value === '') { res.textContent = 'Введите сумму из кассы'; res.className = ''; $('btn-close').disabled = true; return; }
  const diff = v - s.cash;
  if (diff === 0) { res.textContent = 'Сходится ✓'; res.className = 'ok'; $('btn-close').disabled = false; }
  else { res.textContent = `Расхождение ${diff > 0 ? '+' : ''}${fmtRub(diff)}`; res.className = 'bad'; $('btn-close').disabled = true; }
}
function closeShift() {
  const s = calcStats();
  $('zc-done').textContent = `${s.done} из ${state.pavilions.length}`;
  $('zc-ne').textContent = s.ne;
  $('zc-cash').textContent = fmtRub(s.cash);
  $('zc-card').textContent = state.paySupport ? fmtRub(s.card) : '—';
  $('zc-total').textContent = fmtRub(s.collected);
  $('ov-close').classList.add('active');
}
function hideClose() { $('ov-close').classList.remove('active'); }

// ── Просмотр фото «Не сдано» (выписываем временную ссылку по сессии админа) ──
const photoUrlCache = new Map(); // path -> { url, exp }
async function viewPhoto(pavilionId){
  const key = String(pavilionId);
  const c = state.checkins.get(key) || state.checkins.get(pavilionId);
  if(!c || !c.photo_path) return;
  const p = state.pavilions.find(x => String(x.id) === key) || {};
  $('pv-title').textContent = `Фото · место № ${key}`;
  $('pv-sub').textContent = [p.tenant, c.last_admin_fio || c.scan_admin_fio ? 'внёс: ' + (c.last_admin_fio || c.scan_admin_fio) : '', fmtTime(c.updated_at || c.scanned_at)].filter(Boolean).join(' · ');
  $('pv-body').innerHTML = 'Загрузка фото…';
  $('ov-photo').classList.add('active');

  let url = null;
  const cached = photoUrlCache.get(c.photo_path);
  if(cached && cached.exp > Date.now() + 60000) url = cached.url;
  else {
    const { data, error } = await sb.storage.from('checkin-photos').createSignedUrl(c.photo_path, 3600);
    if(error || !data || !data.signedUrl){
      $('pv-body').textContent = 'Не удалось открыть фото: ' + (error ? error.message : 'нет ссылки') + '. Проверьте сессию входа.';
      return;
    }
    url = data.signedUrl;
    photoUrlCache.set(c.photo_path, { url, exp: Date.now() + 30*60*1000 });
  }
  $('pv-body').innerHTML = '';
  const img = document.createElement('img');
  img.className = 'pv-img';
  img.src = url;
  img.alt = 'Фото павильона ' + key;
  $('pv-body').appendChild(img);
}
function hidePhoto(){ $('ov-photo').classList.remove('active'); }

// ═══ ВКЛАДКИ ═══
function setTab(el, name) {
  document.querySelectorAll('.tabs button').forEach(b => b.classList.remove('active'));
  el.classList.add('active');
  ['smena', 'reports', 'plan'].forEach(t => { $(`tab-${t}`).hidden = t !== name; });
  if (name === 'plan') loadPlan();
  if (name === 'reports' && !repState.loaded) {
    const now = new Date();
    $('rep-from').value = dateStr(new Date(now.getFullYear(), now.getMonth(), 1));
    $('rep-to').value = dateStr(now);
    loadReports();
  }
}

// ═══ ПЛАН РЫНКА (SVG в изолированном Shadow DOM; читаем из Supabase Storage, fallback — файлы сайта) ═══
const PLAN_STORAGE = 'https://ojmdqdkuzqumxnwhjhuj.supabase.co/storage/v1/object/public/plan-maps/';
const planState = { meta: null, shadow: null, zoom: 1, loaded: false, fromStorage: false, cacheTs: Date.now(), stalls: new Map() };
async function planRefresh() {
  planState.loaded = false;
  planState.cacheTs = Date.now();
  planState.shadow = null;
  $('plan-holder').innerHTML = '';
  await loadPlan();
}
async function loadPlan() {
  if (planState.loaded) return;
  try {
    let meta = null;
    try {
      const r = await fetch(PLAN_STORAGE + 'plan-meta.json?ts=' + planState.cacheTs, { cache: 'no-store' });
      if (r.ok) { meta = await r.json(); planState.fromStorage = true; }
    } catch (e) { /* берём локальный план сайта */ }
    if (!meta) meta = await (await fetch('plan-meta.json?ts=' + planState.cacheTs)).json();
    planState.meta = meta;
    // данные карточек павильонов (как в программе «План»)
    planState.stalls = new Map();
    try {
      const sUrl = planState.fromStorage ? (PLAN_STORAGE + 'plan-stalls.json?ts=' + planState.cacheTs) : ('plan-stalls.json?ts=' + planState.cacheTs);
      const sr = await fetch(sUrl, { cache: 'no-store' });
      if (sr.ok) { const arr = await sr.json(); if (Array.isArray(arr)) planState.stalls = new Map(arr.map(x => [String(x.id), x])); }
    } catch (e) {}
    $('plan-floors').innerHTML = meta.floors.map((f, i) =>
      `<button class="chip ${i === 0 ? 'active' : ''}" onclick="planFloor(${i}, this)">${f.name}</button>`).join('');
    const host = document.createElement('div');
    $('plan-holder').innerHTML = '';
    $('plan-holder').appendChild(host);
    const sr = host.attachShadow({ mode: 'open' });
    sr.innerHTML = `<style>
      #box{display:block;width:100%}
      svg.ymap{display:block!important;position:static!important;inset:auto!important;top:auto!important;left:auto!important;
        transform:none!important;margin:0 auto!important;width:100%;height:auto!important;background:#fff;z-index:0!important}
      [id^="stall-"]{cursor:pointer}
    </style><div id="box"></div>`;
    planState.shadow = sr;
    await planRenderFloor(0);
    planState.loaded = true;
  } catch (e) {
    $('plan-holder').innerHTML = '<div class="loading">Не удалось загрузить план. Обновите страницу.</div>';
  }
}
async function planFloor(i, el) {
  document.querySelectorAll('#plan-floors .chip').forEach(c => c.classList.remove('active'));
  el.classList.add('active');
  planState.zoom = 1;
  await planRenderFloor(i);
}
async function planRenderFloor(i) {
  const sr = planState.shadow;
  const box = sr.querySelector('#box');
  box.innerHTML = 'Загружаю…';
  const f = planState.meta.floors[i];
  const url = planState.fromStorage ? (PLAN_STORAGE + f.file + '?ts=' + planState.cacheTs) : f.file;
  const resp = await fetch(url, { cache: 'no-store' });
  const svgText = await resp.text();
  box.innerHTML = svgText;
  const svg = box.querySelector('svg');
  // :root внутри Shadow DOM не совпадает ни с чем — перепривязываем на хост
  svg.querySelectorAll('style').forEach(st => { st.textContent = st.textContent.replace(/:root\b/g, ':host'); });
  // подсказки с арендатором
  const nameOf = id => (state.pavilions.find(p => p.id === id) || {}).tenant || 'Свободно';
  svg.querySelectorAll('[id^="stall-"]').forEach(el => {
    if (!el.querySelector('title')) {
      const t = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      t.textContent = `№ ${el.id.slice(6)} · ${nameOf(el.id.slice(6))}`;
      el.appendChild(t);
    }
  });
  // один слушатель на весь SVG — клик работает и по номеру, и по самому прямоугольнику
  svg.addEventListener('click', e => {
    let el = e.target;
    for (let d = 0; d < 4 && el; d++, el = el.parentNode) {
      if (el.id && String(el.id).startsWith('stall-')) { openStallCard(String(el.id).slice(6)); return; }
    }
    const grp = e.target.closest && e.target.closest('g');
    if (grp) {
      const own = grp.querySelector('[id^="stall-"]');
      if (own && own.getAttribute('id').slice(6)) openStallCard(own.getAttribute('id').slice(6));
    }
  });
  planApplyZoom();
}

// ── Карточка павильона: текущие ставки и поля как в программе «План» ──
function openStallCard(id){
  const key = String(id);
  const inPlan = planState.stalls.get(key) || {};
  const inDb = state.pavilions.find(p => String(p.id) === key) || {};
  const lbl = inPlan.building || inPlan.building_label || inDb.building_label || '';
  const isC5 = lbl.includes('Овощн') || inDb.building_type === 'ovoshnoy';
  const isC2 = lbl.includes('Бабушкин') || inDb.building_type === 'region';
  const has = v => v !== undefined && v !== null && v !== '' && v !== 0 && v !== '0';
  const cell = (k, v, wide) => `<div class="sc-cell${wide ? ' sc-wide' : ''}"><div class="k">${k}</div><div class="v">${v}</div></div>`;
  const rubOr = v => has(v) ? fmtRub(v) : '—';

  const imp = inPlan.importance || '';
  const impHtml = imp ? `<span class="imp-badge imp-${imp}">${imp}</span>` : '';

  // ставки (₽/сут) и аренда (₽/мес) — набор как в карточке «Плана» для этого типа корпуса
  let ratesHtml = '';
  if (isC5) {
    ratesHtml = [
      cell('Ставка КФК, ₽/сут', rubOr(has(inPlan.rateKfk) ? inPlan.rateKfk : inDb.rate_kfk)),
      cell('Ставка терминала, ₽/сут', rubOr(has(inPlan.rateTerm) ? inPlan.rateTerm : inDb.rate_term)),
      cell('Ставка угловых, ₽/сут', rubOr(has(inPlan.rateUgl) ? inPlan.rateUgl : inDb.rate_ugl)),
      cell('Приставки, ₽/сут', rubOr(has(inPlan.ratePrist) ? inPlan.ratePrist : inDb.rate_prist)),
      cell('Аренда план (₽/мес)', rubOr(inPlan.rent)),
      cell('Аренда факт (₽/мес)', rubOr(inPlan.rentFact)),
    ].join('');
  } else if (isC2) {
    const babRate = has(inPlan.rateBab) ? inPlan.rateBab : (has(inDb.rate_kfk) ? inDb.rate_kfk : inDb.rate_ugl);
    ratesHtml = [
      cell('Ставка (₽/сут)', rubOr(babRate)),
      cell('Аренда (₽/мес)', rubOr(has(inPlan.rentBab) ? inPlan.rentBab : inPlan.rent)),
      cell('Аренда факт (₽/мес)', rubOr(inPlan.rentFact), true),
    ].join('');
  } else {
    ratesHtml = [
      cell('Аренда план (₽/мес)', rubOr(inPlan.rent)),
      cell('Аренда факт (₽/мес)', rubOr(inPlan.rentFact)),
      cell('Нал. стоимость (₽/мес)', rubOr(inPlan.rentCash)),
      cell('Аренда доп (₽/мес)', rubOr(inPlan.rentExtra)),
      cell('Нал. оплата (₽/мес)', rubOr(inPlan.rentCashPaid), true),
    ].join('');
  }

  // сегодняшняя отметка (если место в списке приложения)
  const chk = state.checkins ? state.checkins.get(key) : null;
  let todayHtml = '';
  if (inDb.id !== undefined) {
    if (chk && chk.status === 'sdano') todayHtml = `<div class="sc-notes" style="color:var(--greenDark);font-weight:600">Сегодня: сдано на ${fmtRub(chk.total_amount)}</div>`;
    else if (chk) todayHtml = `<div class="sc-notes" style="color:var(--red);font-weight:600">Сегодня: отмечено «Не сдано»</div>`;
    else todayHtml = `<div class="sc-notes">Сегодня: ещё не обработано</div>`;
  }

  $('stall-card-box').innerHTML = `
    <div class="sc-head">
      <div>
        <div class="sc-num">№ ${key}</div>
        <div class="sc-bld">${lbl || '—'}${inPlan.floor ? ' · ' + inPlan.floor : ''}</div>
      </div>
      <div style="display:flex;align-items:center;gap:8px">${impHtml}<button class="sc-close" onclick="hideStallCard()" title="Закрыть">×</button></div>
    </div>
    <div class="sc-grid">
      ${cell('Арендатор', (inPlan.tenant || inDb.tenant) || 'Свободно', true)}
      ${inPlan.category ? cell('Категория товара', inPlan.category) : ''}
      ${inPlan.contract ? cell('Договор', inPlan.contract) : ''}
    </div>
    <div class="sc-sec-h">Ставки и аренда</div>
    <div class="sc-grid">${ratesHtml}</div>
    <div class="sc-grid">
      ${cell('Площадь (м²)', has(inPlan.area) ? inPlan.area : (inDb.area || '—'))}
      ${cell('Прилавков', has(inPlan.counters) ? inPlan.counters : '1')}
    </div>
    ${inPlan.notes ? `<div class="sc-notes"><b>Заметки:</b> ${inPlan.notes}</div>` : ''}
    ${todayHtml}
    ${inDb.id !== undefined ? `<button class="btn-close" onclick="hideStallCard();planGoToStall('${key.replace(/'/g, '')}')">Открыть в «Смене»</button>` : ''}`;
  $('ov-stall').classList.add('active');
}
function hideStallCard(){ $('ov-stall').classList.remove('active'); }

function planGoToStall(id) {
  setTab(document.querySelector('.tabs button'), 'smena');
  state.filter = 'all';
  document.querySelectorAll('#chips .chip').forEach(c => c.classList.toggle('active', c.dataset.f === 'all'));
  state.search = id;
  $('search').value = id;
  renderList();
  $('list').scrollIntoView({ block: 'start', behavior: 'smooth' });
}
function planZoom(d) {
  planState.zoom = d === 0 ? 1 : Math.min(3, Math.max(0.5, +(planState.zoom + d).toFixed(2)));
  planApplyZoom();
}
function planApplyZoom() {
  if (!planState.shadow) return;
  const svg = planState.shadow.querySelector('svg');
  if (svg) svg.style.width = (planState.zoom * 100) + '%';
  $('plan-zoom-pct').textContent = Math.round(planState.zoom * 100) + '%';
}

// ═══ ОТЧЁТЫ ═══
const repState = { rows: [], pav: new Map(), loaded: false };
const dateStr = d => {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
};
function repPreset(p, el) {
  document.querySelectorAll('#rep-presets .chip').forEach(c => c.classList.remove('active'));
  el.classList.add('active');
  const now = new Date();
  let from = new Date(now);
  if (p === 'today') from = new Date(now);
  else if (p === 'week') from.setDate(now.getDate() - 6);
  else if (p === '30') from.setDate(now.getDate() - 29);
  else if (p === 'month') from = new Date(now.getFullYear(), now.getMonth(), 1);
  else if (p === 'all') from = new Date(2026, 0, 1);
  $('rep-from').value = dateStr(from);
  $('rep-to').value = dateStr(now);
  loadReports();
}
async function loadReports() {
  const from = $('rep-from').value, to = $('rep-to').value;
  if (!from || !to) { toast('Выберите период', 'error'); return; }
  $('rep-body').innerHTML = '<div class="loading">Считаю отчёт…</div>';
  const { data, error } = await sb.from('checkins')
    .select('pavilion_id,status,total_amount,pay_method,date_key,scan_admin_fio,last_admin_fio')
    .gte('date_key', from).lte('date_key', to).order('date_key').limit(20000);
  if (error) { $('rep-body').innerHTML = '<div class="loading">Ошибка: ' + error.message + '</div>'; return; }
  repState.rows = data || [];
  repState.pav = new Map(state.pavilions.map(p => [p.id, p]));
  repState.loaded = true;
  renderReports();
}
function renderReports() {
  const rows = repState.rows;
  const pavOf = id => repState.pav.get(id) || {};
  let total = 0, cash = 0, card = 0, done = 0, ne = 0;
  const byDay = new Map(), byAdmin = new Map(), bySector = new Map();
  for (const c of rows) {
    const isDone = c.status === 'sdano';
    const sum = isDone ? (+c.total_amount || 0) : 0;
    total += sum;
    if (isDone) {
      done++;
      if (c.pay_method === 'card') card += sum; else cash += sum;
    } else ne++;
    const day = byDay.get(c.date_key) || { done: 0, ne: 0, sum: 0, cash: 0, card: 0 };
    if (isDone) { day.done++; day.sum += sum; if (c.pay_method === 'card') day.card += sum; else day.cash += sum; }
    else day.ne++;
    byDay.set(c.date_key, day);
    const adm = c.last_admin_fio || c.scan_admin_fio || '—';
    const a = byAdmin.get(adm) || { done: 0, sum: 0 };
    if (isDone) { a.done++; a.sum += sum; }
    byAdmin.set(adm, a);
    const sec = (pavOf(c.pavilion_id).building_type === 'ovoshnoy') ? 'С5 Овощной' : 'С2 Бабушкин';
    const s = bySector.get(sec) || { done: 0, sum: 0 };
    if (isDone) { s.done++; s.sum += sum; }
    bySector.set(sec, s);
  }
  if (!rows.length) { $('rep-body').innerHTML = '<div class="loading">Нет записей за выбранный период</div>'; return; }

  const dayRows = [...byDay.entries()].sort().reverse().map(([d, v]) => `
    <tr><td>${new Date(d + 'T12:00:00').toLocaleDateString('ru-RU')}</td>
    <td class="r">${v.done}</td><td class="r" style="color:${v.ne ? 'var(--red)' : 'inherit'}">${v.ne || ''}</td>
    <td class="r">${fmtRub(v.sum)}</td><td class="r">${fmtRub(v.cash)}</td><td class="r">${fmtRub(v.card)}</td></tr>`).join('');

  const admRows = [...byAdmin.entries()].sort((a, b) => b[1].sum - a[1].sum).map(([n, v]) => `
    <tr><td>${n}</td><td class="r">${v.done}</td><td class="r">${fmtRub(v.sum)}</td></tr>`).join('');

  const secRows = [...bySector.entries()].map(([n, v]) => `
    <tr><td>${n}</td><td class="r">${v.done}</td><td class="r">${fmtRub(v.sum)}</td></tr>`).join('');

  $('rep-body').innerHTML = `
    <div class="rep-cards">
      <div class="rep-card"><div class="l">Собрано за период</div><div class="v" style="color:var(--greenDark)">${fmtRub(total)}</div><div class="s">нал ${fmtRub(cash)} · терминал ${fmtRub(card)}</div></div>
      <div class="rep-card"><div class="l">Обработано мест</div><div class="v">${done + ne}</div><div class="s">сдано ${done} · не сдано ${ne}</div></div>
      <div class="rep-card"><div class="l">Средний чек</div><div class="v">${done ? fmtRub(Math.round(total / done)) : '—'}</div><div class="s">за одно сданное место</div></div>
      <div class="rep-card"><div class="l">Дней в отчёте</div><div class="v">${byDay.size}</div><div class="s">${$('rep-from').value} — ${$('rep-to').value}</div></div>
    </div>
    <div class="rep-sec"><div class="h">По дням</div>
      <table class="rep-t"><tr><th>Дата</th><th class="r">Сдано</th><th class="r">Не сдано</th><th class="r">Сумма</th><th class="r">Нал</th><th class="r">Терминал</th></tr>
      ${dayRows}
      <tr class="total"><td>Итого</td><td class="r">${done}</td><td class="r">${ne}</td><td class="r">${fmtRub(total)}</td><td class="r">${fmtRub(cash)}</td><td class="r">${fmtRub(card)}</td></tr></table></div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px" class="rep-two">
      <div class="rep-sec"><div class="h">По администраторам</div>
        <table class="rep-t"><tr><th>Админ</th><th class="r">Сдано</th><th class="r">Сумма</th></tr>${admRows}</table></div>
      <div class="rep-sec"><div class="h">По корпусам</div>
        <table class="rep-t"><tr><th>Корпус</th><th class="r">Сдано</th><th class="r">Сумма</th></tr>${secRows}</table></div>
    </div>`;
}
function repCSV() {
  if (!repState.rows.length) { toast('Нет данных — сначала нажмите «Показать»', 'error'); return; }
  const pavOf = id => repState.pav.get(id) || {};
  const esc = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  const lines = ['Дата;Место;Арендатор;Корпус;Статус;Сумма;Оплата;Админ'];
  for (const c of repState.rows) {
    const p = pavOf(c.pavilion_id);
    lines.push([c.date_key, c.pavilion_id, p.tenant || '', p.building_label || '',
      c.status === 'sdano' ? 'Сдано' : 'Не сдано', c.status === 'sdano' ? (c.total_amount || 0) : 0,
      c.pay_method === 'card' ? 'Терминал' : 'Наличные', c.last_admin_fio || c.scan_admin_fio || ''].map(esc).join(';'));
  }
  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `yarmarka-report-${$('rep-from').value}-${$('rep-to').value}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ═══ СТАРТ ═══
Object.assign(window, { state, onSearchInput, changeDate, setDateFromInput, goToday, manualRefresh, selectAdmin, doLogin, doLogout, setTab, setFilter, expandEditor, collapseEditor, togglePos, setPay, savePaid, markNotPaid, onVerify, closeShift, hideClose, viewPhoto, hidePhoto, recalcEditor, planFloor, planZoom, planRefresh, openStallCard, hideStallCard, planGoToStall, repPreset, loadReports, repCSV });
showAuth();          // экран входа сразу, сеть не блокирует первый экран
checkSession();      // если есть активная сессия — войдём сами
