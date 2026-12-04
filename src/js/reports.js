// Cálculos dos relatórios — lógica pura, sem tela nem banco (testável).
//
// Só soma e agrupa sessões. Não depende de como cada sessão é identificada,
// então continua igual quando a sincronização entre dispositivos chegar.

const DAY = 86_400_000;

export const PERIODS = {
  today: 'Hoje',
  week: 'Esta semana',
  month: 'Este mês',
  last30: 'Últimos 30 dias',
  year: 'Este ano',
  custom: 'Personalizado',
};

export function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n); // setDate lida com horário de verão
  return x;
}

/** Intervalo [start, end) do período. `custom` = {from, to} em 'AAAA-MM-DD' (inclusivos). */
export function periodRange(kind, now = new Date(), custom = null) {
  const today = startOfDay(now);
  let start, end = addDays(today, 1);
  switch (kind) {
    case 'today': start = today; break;
    case 'week': start = addDays(today, -((today.getDay() + 6) % 7)); break; // segunda-feira
    case 'month': start = new Date(today.getFullYear(), today.getMonth(), 1); break;
    case 'last30': start = addDays(today, -29); break;
    case 'year': start = new Date(today.getFullYear(), 0, 1); break;
    case 'custom': {
      const p = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
      let a = custom?.from ? p(custom.from) : today;
      let b = custom?.to ? p(custom.to) : today;
      if (a > b) [a, b] = [b, a];
      start = a; end = addDays(b, 1);
      break;
    }
    default: start = today;
  }
  return { start: start.getTime(), end: end.getTime() };
}

/** Lista de dias do período, sem passar de hoje. */
function daysIn(range, now) {
  const out = [];
  const limit = Math.min(range.end, startOfDay(now).getTime() + DAY);
  for (let d = new Date(range.start); d.getTime() < limit; d = addDays(d, 1)) out.push(dayKey(d.getTime()));
  return out;
}

/**
 * Sequência de dias seguidos com pelo menos 1 pomodoro concluído.
 * A atual conta até hoje, ou até ontem se hoje ainda não teve nenhum
 * (o dia não acabou: a sequência ainda não quebrou).
 */
export function streaks(daySet, now = new Date()) {
  let current = 0;
  let d = startOfDay(now);
  if (!daySet.has(dayKey(d.getTime()))) d = addDays(d, -1);
  while (daySet.has(dayKey(d.getTime()))) { current++; d = addDays(d, -1); }

  const sorted = [...daySet].sort();
  let best = 0, run = 0, prev = null;
  for (const k of sorted) {
    const t = new Date(k + 'T00:00:00');
    run = prev && dayKey(addDays(prev, 1).getTime()) === k ? run + 1 : 1;
    best = Math.max(best, run);
    prev = t;
  }
  return { current, best: Math.max(best, current) };
}

/** Distribui os segundos focados pelas horas em que a sessão aconteceu. */
function spreadOverHours(s, heat) {
  const span = Math.max(1, s.ended_at - s.started_at);
  const ratio = s.actual_sec * 1000 / span; // pausas no meio diluem
  let t = s.started_at;
  while (t < s.ended_at) {
    const d = new Date(t);
    const next = new Date(d);
    next.setMinutes(0, 0, 0);
    next.setHours(d.getHours() + 1);
    const slice = Math.min(next.getTime(), s.ended_at) - t;
    heat[(d.getDay() + 6) % 7][d.getHours()] += (slice * ratio) / 1000;
    t = next.getTime();
  }
}

/**
 * @param sessions linhas da tabela sessions dentro do período
 * @param range {start, end}
 * @param focusDays Set de 'AAAA-MM-DD' com pomodoro concluído (histórico todo)
 */
export function buildReport(sessions, range, focusDays = new Set(), now = new Date()) {
  const focus = sessions.filter((s) => s.mode === 'focus');
  const done = focus.filter((s) => s.completed);
  const focusSec = focus.reduce((a, s) => a + s.actual_sec, 0);
  const breakSec = sessions.filter((s) => s.mode !== 'focus').reduce((a, s) => a + s.actual_sec, 0);

  // por dia
  const days = daysIn(range, now);
  const perDay = new Map(days.map((k) => [k, { date: k, focusSec: 0, pomodoros: 0 }]));
  for (const s of focus) {
    const row = perDay.get(dayKey(s.started_at));
    if (!row) continue;
    row.focusSec += s.actual_sec;
    if (s.completed) row.pomodoros++;
  }
  const byDay = [...perDay.values()];
  const activeDays = byDay.filter((d) => d.focusSec > 0).length;

  // gráfico: até 62 dias mostra dia a dia; acima disso, mês a mês
  let chart;
  if (byDay.length <= 62) {
    chart = byDay.map((d) => ({ key: d.date, label: d.date.slice(8) + '/' + d.date.slice(5, 7), value: d.focusSec }));
  } else {
    const months = new Map();
    for (const d of byDay) {
      const k = d.date.slice(0, 7);
      if (!months.has(k)) months.set(k, { key: k, label: MONTHS[Number(k.slice(5)) - 1], value: 0 });
      months.get(k).value += d.focusSec;
    }
    chart = [...months.values()];
  }

  // por tarefa
  const tasks = new Map();
  for (const s of focus) {
    const title = s.task_title || 'Sem tarefa';
    if (!tasks.has(title)) tasks.set(title, { title, pomodoros: 0, focusSec: 0 });
    const t = tasks.get(title);
    t.focusSec += s.actual_sec;
    if (s.completed) t.pomodoros++;
  }
  const byTask = [...tasks.values()]
    .map((t) => ({ ...t, share: focusSec ? t.focusSec / focusSec : 0 }))
    .sort((a, b) => b.focusSec - a.focusSec);

  // mapa de calor: [dia da semana seg..dom][hora 0..23] em segundos
  const heat = Array.from({ length: 7 }, () => new Array(24).fill(0));
  for (const s of focus) spreadOverHours(s, heat);
  let best = { day: -1, hour: -1, sec: 0 };
  heat.forEach((row, d) => row.forEach((sec, h) => { if (sec > best.sec) best = { day: d, hour: h, sec }; }));

  const bestDay = byDay.reduce((a, d) => (d.focusSec > (a?.focusSec ?? 0) ? d : a), null);

  return {
    focusSec,
    breakSec,
    pomodoros: done.length,
    focusSessions: focus.length,
    completionRate: focus.length ? done.length / focus.length : null,
    activeDays,
    periodDays: byDay.length,
    avgPerActiveDay: activeDays ? focusSec / activeDays : 0,
    byDay,
    chart,
    chartUnit: byDay.length <= 62 ? 'dia' : 'mês',
    byTask,
    heat,
    peak: best.sec > 0 ? { day: WEEKDAYS[best.day], hour: best.hour } : null,
    bestDay: bestDay && bestDay.focusSec > 0 ? bestDay : null,
    streak: streaks(focusDays, now),
    sessions: [...sessions].sort((a, b) => b.started_at - a.started_at),
  };
}

export const WEEKDAYS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
export const MONTHS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
export const MODE_NAME = { focus: 'Foco', short: 'Pausa curta', long: 'Pausa longa' };

export function fmtDuration(sec) {
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
}
