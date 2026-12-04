// Janela mini: só exibe o estado que a janela principal manda e devolve
// os cliques como comandos. Não tem timer próprio, então nunca discorda.
//
// O tempo restante é calculado aqui a partir do horário de término (endAt)
// que a principal envia — assim o relógio da mini anda liso mesmo que a
// janela principal esteja minimizada.

const { emitTo, listen } = window.__TAURI__.event;
const { invoke } = window.__TAURI__.core;
const $ = (s) => document.querySelector(s);

let state = null;
// até a principal mandar o estado, segue o Windows
document.documentElement.dataset.theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

const send = (cmd) => emitTo('main', 'mini-cmd', { cmd });

function fmt(ms) {
  const total = Math.ceil(Math.max(0, ms) / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function remaining() {
  if (!state) return 0;
  return state.status === 'running' ? state.endAt - Date.now() : state.remainingMs;
}

function useIcon(el, name) {
  el.innerHTML = `<use href="#i-${name}"/>`;
}

function renderStatic() {
  if (!state) return;
  document.body.dataset.mode = state.mode;
  if (state.theme) document.documentElement.dataset.theme = state.theme;
  document.documentElement.style.setProperty('--alpha', state.opacity);
  $('#label').textContent = state.label;
  $('#track-title').textContent = state.track ? state.track : 'Nada tocando';
  useIcon($('#ico-timer'), state.status === 'running' ? 'pause' : 'play');
  $('#lbl-timer').textContent = state.status === 'running' ? 'Pausar' : state.status === 'paused' ? 'Continuar' : 'Iniciar';
  useIcon($('#ico-music'), state.musicPlaying ? 'pause' : 'play');
  $('#btn-alarm').hidden = !state.alarm;
}

function tick() {
  if (!state) return;
  const r = remaining();
  $('#time').textContent = fmt(r);
  $('#bar').style.width = `${Math.min(100, Math.max(0, (1 - r / state.totalMs) * 100))}%`;
}

await listen('mini-state', (e) => {
  state = e.payload;
  renderStatic();
  tick();
});
setInterval(tick, 250);

$('#btn-timer').addEventListener('click', () => send('toggleTimer'));
$('#btn-skip').addEventListener('click', () => send('skip'));
$('#btn-music').addEventListener('click', () => send('musicToggle'));
$('#btn-next').addEventListener('click', () => send('musicNext'));
$('#btn-alarm').addEventListener('click', () => send('stopAlarm'));
$('#btn-expand').addEventListener('click', () => invoke('show_main'));
$('#btn-close').addEventListener('click', () => invoke('close_mini'));

// Atalho: Espaço inicia/pausa o timer também na mini
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space') { e.preventDefault(); send('toggleTimer'); }
  if (e.key === 'Escape') invoke('close_mini');
});

// Pede o estado atual assim que abre
emitTo('main', 'mini-cmd', { cmd: 'hello' });
