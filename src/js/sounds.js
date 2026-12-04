// Sons: alarmes de fim de ciclo e tique-taque opcional.
import { db } from './db.js';

const { invoke, convertFileSrc } = window.__TAURI__.core;

export const BUILTIN_SOUNDS = [
  { ref: 'builtin:sino', name: 'Sino', file: 'sounds/sino.wav' },
  { ref: 'builtin:suave', name: 'Suave', file: 'sounds/suave.wav' },
  { ref: 'builtin:digital', name: 'Digital', file: 'sounds/digital.wav' },
];

let customSounds = [];
let alarmAudio = null;
// O arquivo de tique tem exatamente 1 s: tocando em loop vira um relógio.
// Áudio em loop não sofre a desaceleração de janela minimizada.
const tickAudio = new Audio('sounds/tique.wav');
tickAudio.loop = true;

export async function loadCustomSounds() {
  customSounds = await db.select('SELECT id, name, path FROM custom_sounds ORDER BY name');
  return customSounds;
}

export function allSounds() {
  return [
    ...BUILTIN_SOUNDS,
    ...customSounds.map((c) => ({ ref: `custom:${c.id}`, name: c.name, path: c.path })),
  ];
}

function urlFor(ref) {
  const s = allSounds().find((x) => x.ref === ref) ?? BUILTIN_SOUNDS[0];
  return s.file ?? convertFileSrc(s.path);
}

export function playAlarm(ref, volume, repeat) {
  stopAlarm();
  alarmAudio = new Audio(urlFor(ref));
  alarmAudio.volume = clamp(volume);
  alarmAudio.loop = !!repeat;
  alarmAudio.play().catch(() => {
    // Arquivo personalizado sumiu ou é inválido: cai para o padrão
    alarmAudio = new Audio(BUILTIN_SOUNDS[0].file);
    alarmAudio.volume = clamp(volume);
    alarmAudio.loop = !!repeat;
    alarmAudio.play().catch(() => {});
  });
}

export function stopAlarm() {
  if (alarmAudio) {
    alarmAudio.pause();
    alarmAudio = null;
  }
}

export function isAlarmPlaying() {
  return !!alarmAudio && !alarmAudio.paused && alarmAudio.loop;
}

export function preview(ref, volume) {
  playAlarm(ref, volume, false);
}

export function setTick(on, volume) {
  tickAudio.volume = clamp(volume);
  if (on && tickAudio.paused) {
    tickAudio.currentTime = 0;
    tickAudio.play().catch(() => {});
  } else if (!on && !tickAudio.paused) {
    tickAudio.pause();
  }
}

export async function importSound() {
  const path = await window.__TAURI__.dialog.open({
    multiple: false,
    title: 'Escolha um som de alarme',
    filters: [{ name: 'Áudio', extensions: ['mp3', 'wav', 'ogg', 'm4a', 'flac'] }],
  });
  if (!path) return null;
  const dest = await invoke('import_sound', { src: path });
  const name = String(path).split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  await db.exec('INSERT INTO custom_sounds(name, path, created_at) VALUES (?, ?, ?)', [name, dest, Date.now()]);
  await loadCustomSounds();
  return name;
}

export async function deleteSound(id) {
  const s = customSounds.find((c) => c.id === id);
  if (!s) return;
  await invoke('delete_custom_sound', { path: s.path });
  await db.exec('DELETE FROM custom_sounds WHERE id = ?', [id]);
  await loadCustomSounds();
}

function clamp(v) {
  return Math.min(1, Math.max(0, Number(v) || 0));
}
