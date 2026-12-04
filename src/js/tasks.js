// Tarefas: cada uma com estimativa de pomodoros.
import { db } from './db.js';

export function listTasks() {
  return db.select(
    `SELECT id, title, estimate, done_pomodoros, completed
       FROM tasks
      WHERE completed = 0 OR completed_at >= ?
      ORDER BY completed, sort, id`,
    [startOfToday()],
  );
}

export function addTask(title, estimate) {
  return db.exec('INSERT INTO tasks(title, estimate, created_at) VALUES (?, ?, ?)', [
    title.trim(),
    Math.max(1, Math.min(20, Number(estimate) || 1)),
    Date.now(),
  ]);
}

export function setCompleted(id, done) {
  return db.exec('UPDATE tasks SET completed = ?, completed_at = ? WHERE id = ?', [
    done ? 1 : 0,
    done ? Date.now() : null,
    id,
  ]);
}

export function deleteTask(id) {
  return db.exec('DELETE FROM tasks WHERE id = ?', [id]);
}

export function addPomodoro(id) {
  return db.exec('UPDATE tasks SET done_pomodoros = done_pomodoros + 1 WHERE id = ?', [id]);
}

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
