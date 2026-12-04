// Acesso ao banco SQLite local (via comandos do núcleo Rust).
const { invoke } = window.__TAURI__.core;

export const db = {
  exec: (sql, params = []) => invoke('db_execute', { sql, params }),
  select: (sql, params = []) => invoke('db_select', { sql, params }),
};

export const DEFAULT_SETTINGS = {
  focusMin: 25,
  shortMin: 5,
  longMin: 15,
  longEvery: 4,
  autoStartBreaks: false,
  autoStartFocus: false,
  notifications: true,
  tickEnabled: false,
  tickVolume: 0.3,
  alarmFocusSound: 'builtin:sino',   // toca quando o FOCO termina
  alarmBreakSound: 'builtin:suave',  // toca quando a PAUSA termina
  alarmVolume: 0.8,
  alarmRepeat: false,                // repetir até clicar em "Parar alarme"
  activeTaskId: null,
  musicVolume: 0.7,
  mediaKeys: true,
  breakMusic: 'silence', // silence | playlist | continue
  theme: 'system',        // system | light | dark
  miniOpacity: 0.95,
  miniMinimizeMain: true,
  miniGeom: {},
};

export async function loadSettings() {
  const rows = await db.select('SELECT key, value FROM settings');
  const s = { ...DEFAULT_SETTINGS };
  for (const { key, value } of rows) {
    try { s[key] = JSON.parse(value); } catch { /* valor corrompido: mantém padrão */ }
  }
  return s;
}

export function saveSetting(key, value) {
  return db.exec(
    'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, JSON.stringify(value)],
  );
}

// O título vai junto: se a tarefa for apagada depois, o relatório não perde o nome
export function recordSession(s, taskId, taskTitle) {
  return db.exec(
    `INSERT INTO sessions(mode, started_at, ended_at, planned_sec, actual_sec, completed, task_id, task_title)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [s.mode, s.startedAt, s.endedAt, s.plannedSec, s.actualSec, s.completed ? 1 : 0, taskId ?? null, taskTitle ?? null],
  );
}

export async function todayStats() {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const [row] = await db.select(
    `SELECT COALESCE(SUM(completed), 0) AS pomodoros, COALESCE(SUM(actual_sec), 0) AS focused
       FROM sessions WHERE mode = 'focus' AND started_at >= ?`,
    [midnight.getTime()],
  );
  return row;
}
