// Liga o motor do timer à interface.
import { TimerEngine, MODE_LABEL } from './engine.js';
import { loadSettings, saveSetting, recordSession, todayStats } from './db.js';
import * as sounds from './sounds.js';
import * as tasks from './tasks.js';
import { initReports, refreshReports, reportsVisible } from './reportsView.js';
import { applyTheme, effectiveTheme, watchSystemTheme } from './theme.js';
import { initMusic, applyMediaKeys, link, onSettingsChanged, onMusicChange, nowPlaying, musicCmd } from './music.js';

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const notif = window.__TAURI__.notification;

const $ = (sel) => document.querySelector(sel);
const RING_C = 2 * Math.PI * 115;

let settings;
let engine;
let taskCache = [];

// =====================================================================
// Inicialização
// =====================================================================
// Antes de tudo: segue o Windows até as configurações carregarem (sem "piscar")
applyTheme('system');

function setAppTheme(pref) {
  applyTheme(pref);
  invoke('set_theme', { theme: pref }).catch(() => {});
}

async function init() {
  settings = await loadSettings();
  setAppTheme(settings.theme);
  watchSystemTheme(() => settings.theme, () => pushMini(true));
  await sounds.loadCustomSounds();
  engine = new TimerEngine(settings);

  $('#ring-fg').style.strokeDasharray = RING_C;

  bindTimerUI();
  bindTasksUI();
  bindSettingsUI();
  bindKeyboard();

  // O núcleo Rust avisa no horário exato do fim do ciclo (mesmo minimizado)
  await listen('timer-due', (e) => {
    if (e.payload === engine.runId) onCycleEnd();
  });

  // Atualização visual. Também serve de reserva caso o aviso do núcleo falhe.
  setInterval(() => {
    if (engine.status === 'running' && engine.remaining() <= 0) onCycleEnd();
    render();
  }, 250);

  if (settings.notifications) ensureNotificationPermission();

  await refreshTasks();
  await refreshStats();
  render();
  await initMusic(settings);
  initReports({ toast: showToast });
  await initMini();
}

// =====================================================================
// Janela mini (fase 4) — a principal é a única fonte da verdade
// =====================================================================
let miniOpen = false;
let lastMiniJson = '';

function miniState() {
  const np = nowPlaying();
  const label = engine.mode === 'focus'
    ? `Foco · ciclo ${engine.cyclePosition()}/${settings.longEvery}`
    : MODE_LABEL[engine.mode];
  return {
    mode: engine.mode,
    status: engine.status,
    endAt: engine.endAt,
    remainingMs: engine.remaining(),
    totalMs: engine.durationMs(engine.mode),
    label,
    track: np.track,
    musicPlaying: np.playing,
    alarm: !$('#alarm-banner').hidden,
    theme: effectiveTheme(settings.theme),
    opacity: settings.miniOpacity,
  };
}

// Só envia quando algo muda (o relógio a mini calcula sozinha pelo endAt)
function pushMini(force = false) {
  if (!miniOpen) return;
  const st = miniState();
  const key = JSON.stringify({ ...st, remainingMs: st.status === 'running' ? 0 : st.remainingMs });
  if (!force && key === lastMiniJson) return;
  lastMiniJson = key;
  window.__TAURI__.event.emitTo('mini', 'mini-state', st);
}

async function openMini() {
  miniOpen = true;
  lastMiniJson = '';
  try {
    await invoke('open_mini', { geom: settings.miniGeom || {}, minimizeMain: !!settings.miniMinimizeMain });
  } catch (e) {
    miniOpen = false;
    console.error(e);
  }
}

let geomTimer;
async function initMini() {
  $('#btn-mini').addEventListener('click', openMini);
  onMusicChange(() => pushMini());

  await listen('mini-cmd', (e) => {
    const { cmd } = e.payload;
    if (cmd === 'hello') { miniOpen = true; pushMini(true); return; }
    if (cmd === 'toggleTimer') toggle();
    else if (cmd === 'skip') skip();
    else if (cmd === 'stopAlarm') { sounds.stopAlarm(); hideAlarmBanner(); }
    else if (cmd === 'musicToggle') musicCmd('toggle');
    else if (cmd === 'musicNext') musicCmd('next');
    pushMini(true);
  });
  await listen('mini-closed', () => { miniOpen = false; });
  await listen('mini-geometry', (e) => {
    settings.miniGeom = e.payload;
    clearTimeout(geomTimer);
    geomTimer = setTimeout(() => saveSetting('miniGeom', settings.miniGeom), 500);
  });
}

// =====================================================================
// Ações do timer
// =====================================================================
function scheduleIfRunning() {
  if (engine.status === 'running') {
    invoke('schedule_timer', { id: engine.runId, ms: Math.ceil(engine.remaining()) });
  }
  sounds.setTick(settings.tickEnabled && engine.status === 'running' && engine.mode === 'focus', settings.tickVolume);
}

// ---- ponte com a música (fase 3) ----
const ALARM_GAP_MS = 2500; // deixa o alarme tocar antes da playlist da pausa

function musicOnStart(wasIdle, delayMs = 0) {
  if (!link) return;
  if (engine.mode === 'focus') link.focusStart();
  else if (wasIdle) link.breakStart(delayMs);
}

function musicOnLeave(prevMode, prevStatus) {
  if (!link || prevStatus === 'idle') return;
  if (prevMode === 'focus') link.focusEnd();
  else link.breakEnd();
}

function toggle() {
  sounds.stopAlarm();
  hideAlarmBanner();
  const wasIdle = engine.status === 'idle';
  engine.toggle();
  if (engine.status === 'running') musicOnStart(wasIdle);
  scheduleIfRunning();
  render();
}

async function reset() {
  sounds.stopAlarm();
  hideAlarmBanner();
  await saveSession(engine.reset());
  scheduleIfRunning();
  render();
}

async function skip() {
  sounds.stopAlarm();
  hideAlarmBanner();
  const prev = [engine.mode, engine.status];
  const session = engine.skip();
  musicOnLeave(...prev);
  await saveSession(session);
  scheduleIfRunning();
  render();
}

async function setMode(mode) {
  if (mode === engine.mode && engine.status === 'idle') return;
  sounds.stopAlarm();
  hideAlarmBanner();
  const prev = [engine.mode, engine.status];
  const session = engine.setMode(mode);
  if (prev[0] !== mode) musicOnLeave(...prev);
  await saveSession(session);
  scheduleIfRunning();
  render();
}

let ending = false;
async function onCycleEnd() {
  if (ending) return;
  ending = true;
  try {
    const result = engine.complete();
    if (!result) return;
    const { session, finished, next } = result;

    const wasFocus = finished === 'focus';
    // música primeiro sai em fade, depois o alarme fica sozinho
    if (link) {
      if (wasFocus) link.focusEnd();
      else link.breakEnd();
      if (settings.breakMusic === 'continue') link.duckFor(3500);
    }
    sounds.playAlarm(wasFocus ? settings.alarmFocusSound : settings.alarmBreakSound, settings.alarmVolume, settings.alarmRepeat);

    const title = wasFocus ? 'Foco concluído!' : 'Pausa encerrada';
    const body = wasFocus ? `Hora da ${MODE_LABEL[next].toLowerCase()}.` : 'Bora voltar ao foco.';
    if (settings.alarmRepeat) showAlarmBanner(title);
    notify(title, body);

    await saveSession(session);
    if (wasFocus && settings.activeTaskId) {
      await tasks.addPomodoro(settings.activeTaskId);
      await refreshTasks();
    }

    const auto = next === 'focus' ? settings.autoStartFocus : settings.autoStartBreaks;
    if (auto) {
      engine.start();
      musicOnStart(true, ALARM_GAP_MS);
    }
    scheduleIfRunning();
    render();
  } finally {
    ending = false;
  }
}

async function saveSession(session) {
  if (!session) return;
  const taskId = session.mode === 'focus' ? settings.activeTaskId : null;
  const title = taskId ? taskCache.find((t) => t.id === taskId)?.title : null;
  await recordSession(session, taskId, title);
  await refreshStats();
  if (reportsVisible()) refreshReports();
}

// =====================================================================
// Renderização
// =====================================================================
function fmt(ms) {
  const total = Math.ceil(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

let lastMode = null;
function render() {
  const remaining = engine.remaining();
  const time = fmt(remaining);
  $('#time').textContent = time;
  $('#ring-fg').style.strokeDashoffset = RING_C * engine.progress();

  if (lastMode !== engine.mode) {
    document.body.dataset.mode = engine.mode;
    document.querySelectorAll('.mode-tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === engine.mode));
    lastMode = engine.mode;
  }

  const running = engine.status === 'running';
  $('#ico-main').innerHTML = `<use href="#i-${running ? 'pause' : 'play'}"/>`;
  $('#lbl-main').textContent = running ? 'Pausar' : engine.status === 'paused' ? 'Continuar' : 'Iniciar';

  const total = settings.longEvery;
  const pos = engine.cyclePosition();
  $('#cycle-label').textContent =
    engine.mode === 'focus' ? `ciclo ${pos} de ${total}` : MODE_LABEL[engine.mode].toLowerCase();

  const dots = $('#dots');
  if (dots.childElementCount !== total) {
    dots.innerHTML = '';
    for (let i = 0; i < total; i++) dots.appendChild(Object.assign(document.createElement('span'), { className: 'dot' }));
  }
  [...dots.children].forEach((d, i) => {
    d.classList.toggle('done', i < engine.focusDone);
    d.classList.toggle('current', i === engine.focusDone && engine.mode === 'focus');
  });

  document.title = engine.status === 'idle' ? 'Pomodoro' : `${time} · ${MODE_LABEL[engine.mode]}`;
  pushMini();
}

// =====================================================================
// Timer UI + teclado
// =====================================================================
function bindTimerUI() {
  $('#btn-main').addEventListener('click', toggle);
  $('#btn-reset').addEventListener('click', reset);
  $('#btn-skip').addEventListener('click', skip);
  document.querySelectorAll('.mode-tab').forEach((t) => t.addEventListener('click', () => setMode(t.dataset.mode)));
  $('#alarm-stop').addEventListener('click', () => { sounds.stopAlarm(); hideAlarmBanner(); });

  document.querySelectorAll('.nav-btn[data-view]').forEach((b) =>
    b.addEventListener('click', () => {
      document.querySelectorAll('.nav-btn[data-view]').forEach((x) => x.classList.toggle('active', x === b));
      for (const v of ['timer', 'music', 'reports', 'settings']) $(`#view-${v}`).hidden = b.dataset.view !== v;
      if (b.dataset.view === 'reports') refreshReports();
    }),
  );
}

function bindKeyboard() {
  document.addEventListener('keydown', (e) => {
    const tag = e.target.tagName;
    if (e.ctrlKey && (e.key === 'm' || e.key === 'M')) { e.preventDefault(); openMini(); return; }
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.code === 'Space') { e.preventDefault(); toggle(); }
    else if (e.key === 'r' || e.key === 'R') reset();
    else if (e.key === 's' || e.key === 'S') skip();
  });
}

function showToast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast.t);
  showToast.t = setTimeout(() => (el.hidden = true), 3500);
}

function showAlarmBanner(text) {
  $('#alarm-text').textContent = text;
  $('#alarm-banner').hidden = false;
  pushMini();
}
function hideAlarmBanner() {
  $('#alarm-banner').hidden = true;
  pushMini();
}

// =====================================================================
// Notificações do Windows
// =====================================================================
async function ensureNotificationPermission() {
  try {
    if (!(await notif.isPermissionGranted())) await notif.requestPermission();
  } catch { /* sem suporte: segue sem notificação */ }
}

async function notify(title, body) {
  if (!settings.notifications) return;
  try {
    if (await notif.isPermissionGranted()) notif.sendNotification({ title, body });
  } catch { /* ignora */ }
}

// =====================================================================
// Tarefas
// =====================================================================
async function refreshTasks() {
  taskCache = await tasks.listTasks();
  if (settings.activeTaskId && !taskCache.some((t) => t.id === settings.activeTaskId && !t.completed)) {
    settings.activeTaskId = null;
    saveSetting('activeTaskId', null);
  }
  const list = $('#task-list');
  list.innerHTML = '';
  if (!taskCache.length) {
    list.innerHTML = '<li class="empty">Adicione o que você vai fazer hoje.</li>';
  }
  for (const t of taskCache) {
    const li = document.createElement('li');
    li.className = 'task' + (t.id === settings.activeTaskId ? ' active' : '') + (t.completed ? ' done' : '');

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!t.completed;
    cb.title = 'Concluir';
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', async () => {
      await tasks.setCompleted(t.id, cb.checked);
      await refreshTasks();
    });

    const title = document.createElement('span');
    title.className = 'task-title';
    title.textContent = t.title; // textContent: nunca interpreta HTML

    const count = document.createElement('span');
    count.className = 'task-count';
    count.textContent = `${t.done_pomodoros}/${t.estimate}`;

    const del = document.createElement('button');
    del.className = 'del';
    del.title = 'Excluir';
    del.innerHTML = '<svg><use href="#i-trash"/></svg>';
    del.addEventListener('click', async (e) => {
      e.stopPropagation();
      await tasks.deleteTask(t.id);
      await refreshTasks();
    });

    li.append(cb, title, count, del);
    li.addEventListener('click', async () => {
      if (t.completed) return;
      settings.activeTaskId = settings.activeTaskId === t.id ? null : t.id;
      await saveSetting('activeTaskId', settings.activeTaskId);
      await refreshTasks();
    });
    list.appendChild(li);
  }
  const active = taskCache.find((t) => t.id === settings.activeTaskId);
  $('#active-task').textContent = active ? active.title : 'nenhuma tarefa';
}

function bindTasksUI() {
  $('#task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('#task-title').value.trim();
    if (!title) return $('#task-title').focus();
    await tasks.addTask(title, $('#task-est').value);
    $('#task-title').value = '';
    $('#task-est').value = 1;
    await refreshTasks();
  });
}

async function refreshStats() {
  const { pomodoros, focused } = await todayStats();
  $('#stat-pomos').textContent = pomodoros;
  const min = Math.floor(focused / 60);
  $('#stat-time').textContent = min >= 60 ? `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}` : `${min}min`;
}

// =====================================================================
// Configurações (salvam sozinhas ao mudar)
// =====================================================================
function fillSoundSelects() {
  document.querySelectorAll('.sound-select').forEach((sel) => {
    sel.innerHTML = '';
    for (const s of sounds.allSounds()) {
      const opt = document.createElement('option');
      opt.value = s.ref;
      opt.textContent = s.name;
      sel.appendChild(opt);
    }
    const key = sel.dataset.setting;
    if (!sounds.allSounds().some((s) => s.ref === settings[key])) settings[key] = sounds.BUILTIN_SOUNDS[0].ref;
    sel.value = settings[key];
  });
}

function renderCustomSounds() {
  const ul = $('#custom-sounds');
  ul.innerHTML = '';
  for (const s of sounds.allSounds().filter((x) => x.ref.startsWith('custom:'))) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = s.name;
    const del = document.createElement('button');
    del.className = 'btn icon';
    del.title = 'Remover';
    del.innerHTML = '<svg><use href="#i-trash"/></svg>';
    del.addEventListener('click', async () => {
      await sounds.deleteSound(Number(s.ref.split(':')[1]));
      fillSoundSelects();
      renderCustomSounds();
      for (const k of ['alarmFocusSound', 'alarmBreakSound']) saveSetting(k, settings[k]);
    });
    li.append(name, del);
    ul.appendChild(li);
  }
  if (!ul.childElementCount) ul.innerHTML = '<li class="empty">Nenhum som importado.</li>';
}

function bindSettingsUI() {
  fillSoundSelects();
  renderCustomSounds();

  document.querySelectorAll('[data-setting]').forEach((el) => {
    const key = el.dataset.setting;
    if (el.type === 'checkbox') el.checked = !!settings[key];
    else el.value = settings[key];

    const evt = el.type === 'range' ? 'input' : 'change';
    el.addEventListener(evt, async () => {
      let value;
      if (el.type === 'checkbox') value = el.checked;
      else if (el.type === 'number') {
        const min = Number(el.min), max = Number(el.max);
        value = Math.min(max, Math.max(min, Math.round(Number(el.value) || min)));
        el.value = value;
      } else if (el.type === 'range') value = Number(el.value);
      else value = el.value;

      settings[key] = value;
      await saveSetting(key, value);
      engine.updateSettings(settings);
      if (key === 'notifications' && value) ensureNotificationPermission();
      if (key.startsWith('tick')) scheduleIfRunning();
      if (key === 'mediaKeys') applyMediaKeys();
      if (key === 'breakMusic') onSettingsChanged();
      if (key.startsWith('mini')) pushMini(true);
      if (key === 'theme') { setAppTheme(value); pushMini(true); }
      render();
    });
  });

  document.querySelectorAll('[data-preview]').forEach((b) =>
    b.addEventListener('click', () => sounds.preview(settings[b.dataset.preview], settings.alarmVolume)),
  );

  $('#btn-import').addEventListener('click', async () => {
    const msg = $('#import-msg');
    try {
      const name = await sounds.importSound();
      if (!name) return;
      fillSoundSelects();
      renderCustomSounds();
      msg.textContent = `"${name}" importado. Escolha ele em Alarmes.`;
    } catch (err) {
      msg.textContent = `Não deu para importar: ${err}`;
    }
  });
}

init().catch((err) => {
  document.body.innerHTML = `<p style="padding:20px">Erro ao iniciar: ${String(err).replace(/</g, '&lt;')}</p>`;
});
