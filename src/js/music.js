// Tela de música: pastas, biblioteca, fila e barra do player.
import { db, saveSetting } from './db.js';
import { Player } from './player.js';
import { VirtualList } from './vlist.js';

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
export let player;

// =====================================================================
export async function initMusic(appSettings) {
  settings = appSettings;

  player = new Player({
    queueName: 'focus',
    getTrack: (id) => byId.get(id),
    onChange: renderPlayer,
    onTime: renderTime,
    onError: toast,
  });
  player.volume = settings.musicVolume;

  libList = new VirtualList($('#lib-list'), { rowHeight: 44, renderRow: renderLibRow });
  queueList = new VirtualList($('#queue-list'), {
    rowHeight: 44,
    renderRow: renderQueueRow,
    onReorder: (from, to) => player.move(from, to),
  });

  bindUI();
  await loadLibrary();
  await player.load();
  player.setVolume(settings.musicVolume);

  // teclas de mídia do teclado (funcionam com o app minimizado)
  await listen('media-key', (e) => {
    if (e.payload === 'playpause') player.toggle();
    else if (e.payload === 'next') player.next();
    else if (e.payload === 'prev') player.prev();
  });
  applyMediaKeys();

  // progresso da leitura das pastas
  await listen('scan-progress', (e) => {
    const { done, total } = e.payload;
    $('#scan-status').textContent = total > 0 && done < total ? `Lendo músicas… ${done}/${total}` : '';
  });

  // Em segundo plano: confere se algo mudou nas pastas desde a última vez
  if (folders.length) {
    invoke('rescan_folders')
      .then(async (r) => { if (r.updated || r.removed) { await loadLibrary(); player.prune(); } })
      .catch(() => {})
      .finally(() => { $('#scan-status').textContent = ''; });
  }
}

export function applyMediaKeys() {
  invoke('set_media_keys', { enabled: !!settings.mediaKeys }).catch((e) =>
    toast(`Teclas de mídia indisponíveis: ${e}`),
  );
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
        player.prune();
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
  $('#scan-status').textContent = 'Lendo músicas…';
  try {
    const r = await invoke('add_music_folder', { path });
    selectedFolder = r.id;
    await loadLibrary();
    toast(r.result.total ? `${r.result.total} músicas encontradas.` : 'Nenhuma música encontrada nessa pasta.');
  } catch (e) {
    toast(String(e));
  } finally {
    $('#scan-status').textContent = '';
  }
}

async function rescan() {
  $('#scan-status').textContent = 'Atualizando…';
  try {
    const r = await invoke('rescan_folders');
    await loadLibrary();
    player.prune();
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
  row.className = 'track' + (player.currentTrack?.id === t.id ? ' playing' : '');
  row.append(trackInfo(t), timeCell(t.duration));

  const actions = document.createElement('div');
  actions.className = 'row-actions';
  const next = iconButton('playlist-next', 'Tocar a seguir');
  next.addEventListener('click', (e) => { e.stopPropagation(); player.playNext([t.id]); toast('Vai tocar a seguir.'); });
  const add = iconButton('plus', 'Adicionar ao fim da fila');
  add.addEventListener('click', (e) => { e.stopPropagation(); player.addToQueue([t.id]); toast('Adicionada à fila.'); });
  actions.append(next, add);
  row.append(actions);

  row.addEventListener('dblclick', () => player.playList(filtered.map((x) => x.id), i));
  return row;
}

// =====================================================================
// Fila
// =====================================================================
function renderQueueRow(i) {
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
  row.addEventListener('dblclick', () => player.playAt(i));
  return row;
}

// =====================================================================
// Barra do player
// =====================================================================
let lastCoverFor = null;
function renderPlayer() {
  const t = player.currentTrack;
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

  const n = player.queue.length;
  const total = player.queue.items.reduce((s, e) => s + (byId.get(e.trackId)?.duration || 0), 0);
  $('#queue-count').textContent = n ? `${n} música${n === 1 ? '' : 's'} · ${fmtLong(total)}` : 'Fila vazia';
  $('#queue-empty').hidden = n > 0;
  $('#queue-list').hidden = n === 0;
  queueList.setCount(n);
  libList.refresh();
  renderTime();
}

let seeking = false;
function renderTime() {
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
  $('#btn-play-all').addEventListener('click', () => filtered.length && player.playList(filtered.map((t) => t.id), 0));
  $('#btn-queue-all').addEventListener('click', () => {
    if (!filtered.length) return;
    player.addToQueue(filtered.map((t) => t.id));
    toast(`${filtered.length} músicas adicionadas à fila.`);
  });
  $('#btn-queue-clear').addEventListener('click', () => player.clear());
  $('#btn-queue-locate').addEventListener('click', () => player.queue.index >= 0 && queueList.scrollToIndex(player.queue.index));

  $('#pb-play').addEventListener('click', () => player.toggle());
  $('#pb-next').addEventListener('click', () => player.next());
  $('#pb-prev').addEventListener('click', () => player.prev());
  $('#pb-shuffle').addEventListener('click', () => player.toggleShuffle());
  $('#pb-repeat').addEventListener('click', () => player.cycleRepeat());
  $('#pb-mute').addEventListener('click', () => player.toggleMute());

  const seek = $('#pb-seek');
  seek.addEventListener('input', () => {
    seeking = true;
    $('#pb-cur').textContent = fmt(Number(seek.value));
    seek.style.setProperty('--pct', `${(seek.value / (seek.max || 1)) * 100}%`);
  });
  seek.addEventListener('change', () => { player.seek(Number(seek.value)); seeking = false; });

  const vol = $('#pb-volume');
  vol.addEventListener('input', () => player.setVolume(Number(vol.value)));
  vol.addEventListener('change', () => { settings.musicVolume = player.volume; saveSetting('musicVolume', player.volume); });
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
