import { buildReport, periodRange, streaks, dayKey } from '../src/js/reports.js';
import assert from 'node:assert/strict';

const now = new Date(2026, 11, 4, 15, 0); // sex 04/12/2026 15h
const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
const S = (mode, start, min, done = true, title = null) => ({ mode, started_at: start, ended_at: start + min * 60000, actual_sec: min * 60, planned_sec: 1500, completed: done ? 1 : 0, task_title: title });

// períodos
let r = periodRange('week', now);
assert.equal(new Date(r.start).getDay(), 1, 'semana começa na segunda');
assert.equal(dayKey(r.start), '2026-11-30');
r = periodRange('custom', now, { from: '2026-12-03', to: '2026-12-01' }); // invertido
assert.equal(dayKey(r.start), '2026-12-01'); assert.equal(dayKey(r.end), '2026-12-04');
assert.equal((periodRange('last30', now).end - periodRange('last30', now).start) / 86400000, 30);

// relatório
const sessions = [
  S('focus', at(4, 9, 0), 25, true, 'Planilha'),
  S('focus', at(4, 9, 50), 25, true, 'Planilha'),
  S('short', at(4, 9, 25), 5),
  S('focus', at(3, 14, 0), 12, false, 'Vídeo'),
  S('focus', at(2, 22, 45), 30, true, null), // atravessa 22h→23h
];
const rep = buildReport(sessions, periodRange('week', now), new Set(['2026-12-02', '2026-12-04']), now);
assert.equal(rep.pomodoros, 3);
assert.equal(rep.focusSessions, 4);
assert.equal(rep.completionRate, 0.75);
assert.equal(rep.focusSec, (25 + 25 + 12 + 30) * 60);
assert.equal(rep.breakSec, 300);
assert.equal(rep.periodDays, 5, 'seg a sex (não passa de hoje)');
assert.equal(rep.activeDays, 3);
assert.equal(rep.byTask[0].title, 'Planilha'); assert.equal(rep.byTask[0].pomodoros, 2);
assert.ok(rep.byTask.some((t) => t.title === 'Sem tarefa'));
// mapa de calor dividiu a sessão das 22h45 entre 22h e 23h (quarta = índice 2)
assert.equal(Math.round(rep.heat[2][22]), 15 * 60); assert.equal(Math.round(rep.heat[2][23]), 15 * 60);
assert.equal(rep.peak.day, 'Sex'); assert.equal(rep.peak.hour, 9);
assert.equal(rep.sessions[0].started_at, at(4, 9, 50), 'mais recente primeiro');
assert.equal(rep.chart.length, 5);

// sequência: hoje sem pomodoro ainda não quebra
assert.deepEqual(streaks(new Set(['2026-12-02', '2026-12-03']), now), { current: 2, best: 2 });
assert.deepEqual(streaks(new Set(['2026-11-20', '2026-11-21', '2026-11-22', '2026-12-04']), now), { current: 1, best: 3 });
assert.deepEqual(streaks(new Set(), now), { current: 0, best: 0 });

// ano → gráfico por mês
const y = buildReport([], periodRange('year', now), new Set(), now);
assert.equal(y.chart.length, 12); assert.equal(y.chartUnit, 'mês'); assert.equal(y.completionRate, null);
console.log('relatórios: todos os testes passaram');
