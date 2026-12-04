// Tela de música: pastas, biblioteca, fila e barra do player.
import { db, saveSetting } from './db.js';
import { Player } from './player.js';
import { VirtualList } from './vlist.js';
import { MusicLink } from './link.js';

const { invoke, convertFileSrc } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (s) => document.querySelector(s);

let settings;
let tracks = [];          // biblioteca inteira
let byId = new Map();
let folders = [];
let selectedFolder = null; // null = todas
let filtered = [];         // o que a lista da biblioteca mostra agora
let libList;
let queueList;
const players = {};       // { focus: Player, break: Player }
let viewName = 'focus';   // fila mostrada no painel e alvo das ações da biblioteca
let activeName = 'focus'; // player que aparece na barra de baixo
export let link;          // regras timer ↔ música

const viewP = () => players[viewName];
const activeP = () => players[activeName];
const QUEUE_LABEL = { focus: 'Foco', break: 'Pausa' };

// =====================================================================
export async function initMusic(appSettings) {
  settings = appSettings;

  for (const name of ['focus', 'break']) {
    players[name] = new Player({
      queueName: name,
      getTrack: (id) => byId.get(id),
      onChange: renderPlayer,
      onTime: () => name === activeName && renderTime(),
      onError: toast,
      onPlay: onPlayerStarted,
    });
  }
  link = new MusicLink(players, () => settings.breakMusic);

  libList = new VirtualList($('#lib-list'), { rowHeight: 44, renderRow: renderLibRow });
  queueList = new VirtualList($('#queue-list'), {
    rowHeight: 44,
    renderRow: renderQueueRow,
    onReorder: (from, to) => viewP().move(from, to),
  });

  bindUI();
  setView('focus');
  await loadLibrary();
  for (const p of Object.values(players)) {
    await p.load();
    p.setVolume(settings.musicVolume);
  }

  // teclas de mídia do teclado (funcionam com o app minimizado)
  await listen('media-key', (e) => {
    const p = activeP();
    link.manual(p);
    if (e.payload === 'playpause') p.toggle();
    else if (e.payload === 'next') p.next();
    else if (e.payload === 'prev') p.prev();
  });
  bindMediaSession();
  applyMediaKeys();

  // progresso da leitura das pastas
  // A leitura roda em segundo plano no núcleo; a tela só acompanha.
  let lastReload = 0;
  await listen('scan-progress', (e) => {
    const { done, total } = e.payload;
    $('#scan-status').textContent = total === 0 && done === 0 ? 'Procurando arquivos…' : done < total ? `Lendo ${done}/${total}` : '';
    // a biblioteca vai aparecendo enquanto lê (no máximo a cada 1,5 s)
    if (done > 0 && Date.now() - lastReload > 1500) { lastReload = Date.now(); loadLibrary(); }
  });
  await listen('scan-done', async (e) => {
    const { result, error } = e.payload;
    $('#scan-status').textContent = '';
    await loadLibrary();
    if (error) toast(`Erro ao ler a pasta: ${error}`);
    else toast(result.total ? `${result.total} músicas encontradas.` : 'Nenhuma música encontrada nessa pasta.');
  });

  // Em segundo plano: confere se algo mudou nas pastas desde a última vez
  if (folders.length) {
    invoke('rescan_folders')
      .then(async (r) => { if (r.updated || r.removed) { await loadLibrary(); pruneAll(); } })
      .catch(() => {})
      .finally(() => { $('#scan-status').textContent = ''; });
  }
}

// Só uma música por vez: quando uma fila começa a tocar, a outra sai em fade.
function onPlayerStarted(p) {
  activeName = p.queueName;
  for (const other of Object.values(players)) {
    if (other !== p && other.isPlaying) other.fadeOutAndPause(600);
  }
}

function pruneAll() {
  for (const p of Object.values(players)) p.prune();
}

function setView(name) {
  viewName = name;
  if (!activeP().isPlaying) activeName = name;
  document.querySelectorAll('.qtab').forEach((b) => b.classList.toggle('active', b.dataset.queue === name));
  $('#queue-hint').hidden = !(name === 'break' && settings.breakMusic !== 'playlist');
  queueList.el.scrollTop = 0;
  renderPlayer();
}

// ---- usado pela janela mini (fase 4) ----
let musicListener = () => {};
export function onMusicChange(fn) { musicListener = fn; }

export function nowPlaying() {
  const p = activeP();
  const t = p?.currentTrack;
  return {
    track: t ? (t.artist ? `${t.title} — ${t.artist}` : t.title) : null,
    playing: !!p?.isPlaying,
  };
}

export function musicCmd(cmd) {
  const p = activeP();
  if (!p) return;
  link.manual(p);
  if (cmd === 'toggle') p.toggle();
  else if (cmd === 'next') p.next();
}

export function onSettingsChanged() {
  setView(viewName);
}

const KEY_NAME = { playpause: 'Tocar/Pausar', next: 'Próxima', prev: 'Anterior' };
let warnedBusy = '';

export async function applyMediaKeys() {
  let busy = [];
  try {
    busy = await invoke('set_media_keys', { enabled: !!settings.mediaKeys });
  } catch {
    busy = settings.mediaKeys ? Object.keys(KEY_NAME) : [];
  }
  const status = $('#media-keys-status');
  if (busy.length) {
    const names = busy.map((k) => KEY_NAME[k]).join(', ');
    const msg = `Outro programa está usando a tecla ${names}. Ela ainda funciona com o app em primeiro plano ou tocando música; com ele minimizado e em silêncio, pode não funcionar.`;
    if (status) { status.textContent = msg; status.hidden = false; }
    // avisa uma vez só, não a cada abertura da mesma situação
    const key = busy.join(',');
    if (warnedBusy !== key) { warnedBusy = key; toast(`Tecla ${names} em uso por outro programa (detalhes em Configurações).`); }
  } else if (status) {
    status.hidden = true;
  }
}

// Plano B das teclas de mídia: o próprio motor da janela (WebView2) recebe as
// teclas pelo controle de mídia do Windows enquanto há música carregada.
// Se a tecla já foi registrada acima, o Windows entrega só lá (sem dobrar).
function bindMediaSession() {
  const ms = navigator.mediaSession;
  if (!ms) return;
  const run = (fn) => () => { const p = activeP(); link.manual(p); fn(p); };
  try {
    ms.setActionHandler('play', run((p) => p.play()));
    ms.setActionHandler('pause', run((p) => p.pause()));
    ms.setActionHandler('nexttrack', run((p) => p.next()));
    ms.setActionHandler('previoustrack', run((p) => p.prev()));
  } catch { /* sem suporte: segue sem plano B */ }
}

function updateMediaSession() {
  const ms = navigator.mediaSession;
  if (!ms || typeof MediaMetadata === 'undefined') return;
  const t = activeP()?.currentTrack;
  try {
    ms.metadata = t ? new MediaMetadata({ title: t.title, artist: t.artist ?? '', album: t.album ?? '' }) : null;
    ms.playbackState = activeP()?.isPlaying ? 'playing' : 'paused';
  } catch { /* ignora */ }
}

// =====================================================================
// Biblioteca
// =====================================================================
async function loadLibrary() {
  folders = await db.select(
    `SELECT f.id, f.path, COUNT(t.id) AS n FROM music_folders f
       LEFT JOIN tracks t ON t.folder_id = f.id GROUP BY f.id ORDER BY f.path`,
  );
  tracks = await db.select(
    `SELECT id, folder_id, path, title, artist, album, duration, has_cover FROM tracks
      ORDER BY folder_id, path COLLATE NOCASE`,
  );
  byId = new Map(tracks.map((t) => [t.id, t]));
  if (selectedFolder && !folders.some((f) => f.id === selectedFolder)) selectedFolder = null;
  renderFolders();
  applyFilter();
}

function applyFilter() {
  const q = $('#lib-search').value.trim().toLowerCase();
  filtered = tracks.filter(
    (t) =>
      (selectedFolder == null || t.folder_id === selectedFolder) &&
      (!q || `${t.title} ${t.artist ?? ''} ${t.album ?? ''}`.toLowerCase().includes(q)),
  );
  libList.setCount(filtered.length);
  const empty = !tracks.length;
  $('#lib-empty').hidden = !empty;
  $('#lib-list').hidden = empty;
  $('#lib-count').textContent = `${filtered.length} música${filtered.length === 1 ? '' : 's'}`;
}

function folderName(p) {
  return p.split(/[\\/]/).filter(Boolean).pop() || p;
}

function renderFolders() {
  const ul = $('#folder-list');
  ul.replaceChildren();
  const mk = (id, label, n, title) => {
    const li = document.createElement('li');
    li.className = 'folder' + (selectedFolder === id ? ' active' : '');
    li.title = title ?? label;
    const name = document.createElement('span');
    name.className = 'folder-name';
    name.textContent = label;
    const count = document.createElement('span');
    count.className = 'muted small';
    count.textContent = n;
    li.append(icon('folder'), name, count);
    li.addEventListener('click', () => { selectedFolder = id; renderFolders(); applyFilter(); });
    if (id != null) {
      const del = iconButton('x', 'Remover pasta da biblioteca (não apaga os arquivos)');
      del.classList.add('folder-del');
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        await invoke('remove_music_folder', { id });
        await loadLibrary();
        pruneAll();
      });
      li.append(del);
    }
    ul.appendChild(li);
  };
  mk(null, 'Todas as músicas', tracks.length);
  for (const f of folders) mk(f.id, folderName(f.path), f.n, f.path);
}

async function addFolder() {
  const path = await window.__TAURI__.dialog.open({ directory: true, title: 'Escolha uma pasta de músicas' });
  if (!path) return;
  const norm = (p) => p.replace(/[\\/]+$/, '').toLowerCase() + '\\';
  const np = norm(String(path).replace(/\//g, '\\'));
  const clash = folders.find((f) => {
    const fp = norm(f.path.replace(/\//g, '\\'));
    return np.startsWith(fp) || fp.startsWith(np);
  });
  if (clash) {
    toast(`Essa pasta se sobrepõe a "${folderName(clash.path)}", que já está na biblioteca.`);
    return;
  }
  try {
    // responde na hora; as músicas chegam pelos eventos scan-progress / scan-done
    selectedFolder = await invoke('add_music_folder', { path });
    $('#scan-status').textContent = 'Procurando arquivos…';
    await loadLibrary();
  } catch (e) {
    toast(String(e));
  }
}

async function rescan() {
  $('#scan-status').textContent = 'Atualizando…';
  try {
    const r = await invoke('rescan_folders');
    await loadLibrary();
    pruneAll();
    toast(r.updated || r.removed ? `Biblioteca atualizada (${r.updated} novas/alteradas, ${r.removed} removidas).` : 'Nada mudou nas pastas.');
  } catch (e) {
    toast(String(e));
  } finally {
    $('#scan-status').textContent = '';
  }
}

function renderLibRow(i) {
  const t = filtered[i];
  const row = document.createElement('div');
  row.className = 'track' + (viewP().currentTrack?.id === t.id ? ' playing' : '');
  row.append(trackInfo(t), timeCell(t.duration));

  const actions = document.createElement('div');
  actions.className = 'row-actions';
  const next = iconButton('playlist-next', 'Tocar a seguir');
  next.addEventListener('click', (e) => { e.stopPropagation(); viewP().playNext([t.id]); toast(`Vai tocar a seguir na fila do ${QUEUE_LABEL[viewName].toLowerCase()}.`); });
  const add = iconButton('plus', 'Adicionar ao fim da fila');
  add.addEventListener('click', (e) => { e.stopPropagation(); viewP().addToQueue([t.id]); toast(`Adicionada à fila do ${QUEUE_LABEL[viewName].toLowerCase()}.`); });
  actions.append(next, add);
  row.append(actions);

  row.addEventListener('dblclick', () => { link.manual(viewP()); viewP().playList(filtered.map((x) => x.id), i); });
  return row;
}

// =====================================================================
// Fila
// =====================================================================
function renderQueueRow(i) {
  const player = viewP();
  const item = player.queue.items[i];
  const t = byId.get(item.trackId);
  const row = document.createElement('div');
  const isCur = i === player.queue.index;
  row.className = 'track' + (isCur ? ' playing' : '');

  const grip = document.createElement('span');
  grip.className = 'grip';
  grip.title = 'Arraste para mudar a ordem';
  grip.append(icon(isCur && player.isPlaying ? 'volume' : 'grip'));
  const num = document.createElement('span');
  num.className = 'qnum';
  num.textContent = i + 1;

  const del = iconButton('x', 'Tirar da fila');
  del.classList.add('row-del');
  del.addEventListener('click', (e) => { e.stopPropagation(); player.removeAt(i); });

  row.append(grip, num, trackInfo(t), timeCell(t?.duration), del);
  row.addEventListener('dblclick', () => { link.manual(player); player.playAt(i); });
  return row;
}

// =====================================================================
// Barra do player
// =====================================================================
let lastCoverFor = null;
function renderPlayer() {
  if (!queueList) return;
  musicListener();
  updateMediaSession();
  const player = activeP();
  const t = player.currentTrack;
  $('#pb-queue').textContent = QUEUE_LABEL[activeName];
  $('#pb-queue').dataset.queue = activeName;
  $('#pb-title').textContent = t ? t.title : 'Nada tocando';
  $('#pb-artist').textContent = t ? (t.artist ?? folderName(t.path.replace(/[\\/][^\\/]*$/, ''))) : 'Escolha músicas na aba Música';
  $('#pb-play').replaceChildren(icon(player.isPlaying ? 'pause' : 'play'));
  $('#pb-shuffle').classList.toggle('on', player.queue.shuffle);
  $('#pb-repeat').classList.toggle('on', player.queue.repeat !== 'off');
  $('#pb-repeat').replaceChildren(icon(player.queue.repeat === 'one' ? 'repeat-one' : 'repeat'));
  $('#pb-repeat').title = { off: 'Repetir: desligado', all: 'Repetir: fila inteira', one: 'Repetir: esta música' }[player.queue.repeat];
  $('#pb-mute').replaceChildren(icon(player.muted || player.volume === 0 ? 'mute' : 'volume'));
  if (document.activeElement !== $('#pb-volume')) $('#pb-volume').value = player.volume;

  if (lastCoverFor !== (t?.id ?? null)) {
    lastCoverFor = t?.id ?? null;
    const img = $('#pb-cover');
    img.hidden = true;
    if (t?.has_cover) {
      invoke('get_cover', { trackId: t.id }).then((p) => {
        if (p && lastCoverFor === t.id) { img.src = convertFileSrc(p); img.hidden = false; }
      });
    }
  }

  const vq = viewP().queue;
  const n = vq.length;
  const total = vq.items.reduce((s, e) => s + (byId.get(e.trackId)?.duration || 0), 0);
  $('#queue-count').textContent = n ? `${n} música${n === 1 ? '' : 's'} · ${fmtLong(total)}` : 'Fila vazia';
  $('#queue-empty').hidden = n > 0;
  $('#queue-list').hidden = n === 0;
  queueList.setCount(n);
  libList.refresh();
  renderTime();
}

let seeking = false;
function renderTime() {
  const player = activeP();
  const d = player.duration;
  $('#pb-cur').textContent = fmt(player.position);
  $('#pb-dur').textContent = fmt(d);
  const s = $('#pb-seek');
  s.max = d || 0;
  if (!seeking) s.value = player.position;
  s.style.setProperty('--pct', d ? `${(player.position / d) * 100}%` : '0%');
}

// =====================================================================
function bindUI() {
  $('#btn-add-folder').addEventListener('click', addFolder);
  $('#lib-empty-add').addEventListener('click', addFolder);
  $('#btn-rescan').addEventListener('click', rescan);
  $('#lib-search').addEventListener('input', applyFilter);
  $('#btn-play-all').addEventListener('click', () => {
    if (!filtered.length) return;
    link.manual(viewP());
    viewP().playList(filtered.map((t) => t.id), 0);
  });
  $('#btn-queue-all').addEventListener('click', () => {
    if (!filtered.length) return;
    viewP().addToQueue(filtered.map((t) => t.id));
    toast(`${filtered.length} músicas adicionadas à fila do ${QUEUE_LABEL[viewName].toLowerCase()}.`);
  });
  $('#btn-queue-clear').addEventListener('click', () => viewP().clear());
  $('#btn-queue-locate').addEventListener('click', () => viewP().queue.index >= 0 && queueList.scrollToIndex(viewP().queue.index));
  document.querySelectorAll('.qtab').forEach((b) => b.addEventListener('click', () => setView(b.dataset.queue)));

  // Tudo que você aperta na barra é "manual": a automação não desfaz.
  const act = (fn) => () => { const p = activeP(); link.manual(p); fn(p); };
  $('#pb-play').addEventListener('click', act((p) => p.toggle()));
  $('#pb-next').addEventListener('click', act((p) => p.next()));
  $('#pb-prev').addEventListener('click', act((p) => p.prev()));
  $('#pb-shuffle').addEventListener('click', act((p) => p.toggleShuffle()));
  $('#pb-repeat').addEventListener('click', act((p) => p.cycleRepeat()));
  $('#pb-mute').addEventListener('click', () => { const m = !activeP().muted; for (const p of Object.values(players)) { p.muted = m; p._applyVolume(); } });

  const seek = $('#pb-seek');
  seek.addEventListener('input', () => {
    seeking = true;
    $('#pb-cur').textContent = fmt(Number(seek.value));
    seek.style.setProperty('--pct', `${(seek.value / (seek.max || 1)) * 100}%`);
  });
  seek.addEventListener('change', () => { activeP().seek(Number(seek.value)); seeking = false; });

  // volume único para as duas filas
  const vol = $('#pb-volume');
  vol.addEventListener('input', () => { for (const p of Object.values(players)) p.setVolume(Number(vol.value)); });
  vol.addEventListener('change', () => { settings.musicVolume = Number(vol.value); saveSetting('musicVolume', settings.musicVolume); });
}

// =====================================================================
// Utilidades
// =====================================================================
function trackInfo(t) {
  const box = document.createElement('div');
  box.className = 'tinfo';
  const a = document.createElement('span');
  a.className = 'ttitle';
  a.textContent = t?.title ?? '(removida)';
  const b = document.createElement('span');
  b.className = 'tartist';
  b.textContent = t?.artist ?? '';
  box.append(a, b);
  return box;
}

function timeCell(sec) {
  const s = document.createElement('span');
  s.className = 'tdur';
  s.textContent = sec ? fmt(sec) : '';
  return s;
}

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.appendChild(use);
  return svg;
}

function iconButton(name, title) {
  const b = document.createElement('button');
  b.className = 'ibtn';
  b.title = title;
  b.setAttribute('aria-label', title);
  b.append(icon(name));
  return b;
}

function fmt(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

function fmtLong(sec) {
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}` : `${m} min`;
}

let toastTimer;
export function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3500);
}
