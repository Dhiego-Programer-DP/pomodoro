// Tela de relatórios: escolhe o período, desenha os gráficos e exporta.
// Os gráficos são SVG feitos aqui mesmo: nada vem da internet.
import { db } from './db.js';
import { buildReport, periodRange, dayKey, PERIODS, WEEKDAYS, MODE_NAME, fmtDuration } from './reports.js';

const { invoke } = window.__TAURI__.core;
const $ = (s) => document.querySelector(s);
const SVG = 'http://www.w3.org/2000/svg';
const MAX_ROWS = 200; // sessões na tela/PDF; o Excel leva todas

let kind = 'week';
let current = null; // { report, range, label }
let toast = () => {};

export function initReports(opts) {
  toast = opts.toast;
  const today = dayKey(Date.now());
  $('#rep-from').value = today;
  $('#rep-to').value = today;

  document.querySelectorAll('.rep-chip').forEach((b) =>
    b.addEventListener('click', () => {
      kind = b.dataset.period;
      document.querySelectorAll('.rep-chip').forEach((x) => x.classList.toggle('active', x === b));
      $('#rep-custom').hidden = kind !== 'custom';
      refreshReports();
    }),
  );
  for (const id of ['#rep-from', '#rep-to']) $(id).addEventListener('change', refreshReports);
  $('#rep-xlsx').addEventListener('click', exportXlsx);
  $('#rep-pdf').addEventListener('click', exportPdf);
}

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (current && reportsVisible()) $('#rep-chart').replaceChildren(barChart(current.report.chart)); }, 150);
});

export function reportsVisible() {
  return !$('#view-reports').hidden;
}

export async function refreshReports() {
  const range = periodRange(kind, new Date(), { from: $('#rep-from').value, to: $('#rep-to').value });
  const [sessions, doneRows] = await Promise.all([
    db.select(
      `SELECT mode, started_at, ended_at, planned_sec, actual_sec, completed, task_title
         FROM sessions WHERE started_at >= ? AND started_at < ?`,
      [range.start, range.end],
    ),
    db.select(`SELECT started_at FROM sessions WHERE mode = 'focus' AND completed = 1`),
  ]);
  const focusDays = new Set(doneRows.map((r) => dayKey(r.started_at)));
  const report = buildReport(sessions, range, focusDays);
  current = { report, range, label: periodLabel(range) };
  render();
}

// =====================================================================
function periodLabel(range) {
  const a = fmtDate(range.start);
  const b = fmtDate(range.end - 1);
  const name = kind === 'custom' ? 'Período' : PERIODS[kind];
  return a === b ? `${name} · ${a}` : `${name} · ${a} a ${b}`;
}

function fmtDate(ts) {
  return new Date(ts).toLocaleDateString('pt-BR');
}

function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text; // nunca interpreta HTML
  return e;
}

function render() {
  const { report: r, label } = current;
  $('#rep-label').textContent = label;
  $('#rep-print-title').textContent = `Relatório Pomodoro — ${label}`;
  $('#rep-print-date').textContent = `Gerado em ${new Date().toLocaleString('pt-BR')}`;

  const empty = r.focusSessions === 0;
  $('#rep-empty').hidden = !empty;
  $('#rep-body').hidden = empty;
  if (empty) return;

  // cartões
  const cards = [
    ['Tempo focado', fmtDuration(r.focusSec), `${r.activeDays} de ${r.periodDays} dia${r.periodDays === 1 ? '' : 's'} com foco`],
    ['Pomodoros concluídos', String(r.pomodoros), `${r.focusSessions} foco${r.focusSessions === 1 ? '' : 's'} iniciado${r.focusSessions === 1 ? '' : 's'}`],
    ['Taxa de conclusão', r.completionRate == null ? '—' : `${Math.round(r.completionRate * 100)}%`, 'focos levados até o fim'],
    ['Média por dia ativo', fmtDuration(r.avgPerActiveDay), r.bestDay ? `melhor dia: ${fmtDate(new Date(r.bestDay.date + 'T12:00').getTime())}` : ''],
    ['Sequência', `${r.streak.current} dia${r.streak.current === 1 ? '' : 's'}`, `recorde: ${r.streak.best} dia${r.streak.best === 1 ? '' : 's'}`],
  ];
  const box = $('#rep-cards');
  box.replaceChildren();
  for (const [l, v, sub] of cards) {
    const c = el('div', 'rep-card');
    c.append(el('span', 'rep-card-label', l), el('span', 'rep-card-value', v), el('span', 'rep-card-sub', sub));
    box.appendChild(c);
  }

  $('#rep-chart-title').textContent = `Tempo focado por ${r.chartUnit}`;
  $('#rep-chart').replaceChildren(barChart(r.chart));
  renderTasks(r);
  $('#rep-heat').replaceChildren(heatmap(r.heat));
  $('#rep-peak').textContent = r.peak ? `Seu horário mais produtivo: ${r.peak.day}, por volta das ${r.peak.hour}h.` : '';
  renderSessions(r);
}

// ---------------------------------------------------------------- gráfico de barras
function barChart(data, width = null) {
  // largura real do espaço: o gráfico não "estica" letras e barras em janela larga
  const W = width ?? Math.max(420, Math.round($('#rep-chart').clientWidth || 700));
  const H = 220, L = 44, B = 26, T = 10;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'chart');
  const max = Math.max(...data.map((d) => d.value), 60);
  // escala "redonda" em minutos ou horas
  const maxMin = max / 60;
  const step = [5, 10, 15, 30, 60, 120, 180, 240, 300, 600, 1200, 3000, 6000].find((s) => maxMin / s <= 4) || 12000;
  const top = Math.ceil(maxMin / step) * step;
  const y = (min) => T + (H - T - B) * (1 - min / top);

  for (let v = 0; v <= top; v += step) {
    const line = document.createElementNS(SVG, 'line');
    line.setAttribute('x1', L); line.setAttribute('x2', W); line.setAttribute('y1', y(v)); line.setAttribute('y2', y(v));
    line.setAttribute('class', 'grid');
    const t = document.createElementNS(SVG, 'text');
    t.setAttribute('x', L - 6); t.setAttribute('y', y(v) + 4); t.setAttribute('class', 'axis'); t.setAttribute('text-anchor', 'end');
    t.textContent = v >= 60 ? `${+(v / 60).toFixed(1)}h` : `${v}m`;
    svg.append(line, t);
  }

  const n = data.length;
  const slot = (W - L) / n;
  const bw = Math.max(3, Math.min(36, slot * 0.68));
  const every = Math.ceil(n / 16); // no máximo ~16 rótulos
  data.forEach((d, i) => {
    const min = d.value / 60;
    const x = L + slot * i + (slot - bw) / 2;
    const rect = document.createElementNS(SVG, 'rect');
    rect.setAttribute('x', x); rect.setAttribute('width', bw);
    rect.setAttribute('y', y(min)); rect.setAttribute('height', Math.max(0, H - B - y(min)));
    rect.setAttribute('rx', Math.min(4, bw / 3));
    rect.setAttribute('class', 'bar');
    const tip = document.createElementNS(SVG, 'title');
    tip.textContent = `${d.label}: ${fmtDuration(d.value)}`;
    rect.appendChild(tip);
    svg.appendChild(rect);
    if (i % every === 0) {
      const t = document.createElementNS(SVG, 'text');
      t.setAttribute('x', x + bw / 2); t.setAttribute('y', H - 8); t.setAttribute('class', 'axis'); t.setAttribute('text-anchor', 'middle');
      t.textContent = d.label;
      svg.appendChild(t);
    }
  });
  return svg;
}

// ---------------------------------------------------------------- mapa de calor
function heatmap(heat) {
  const cw = 24, ch = 20, L = 36, T = 18;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${L + 24 * cw} ${T + 7 * ch}`);
  svg.setAttribute('class', 'heat');
  const max = Math.max(...heat.flat(), 1);
  for (let h = 0; h < 24; h += 3) {
    const t = document.createElementNS(SVG, 'text');
    t.setAttribute('x', L + h * cw + cw / 2); t.setAttribute('y', 12); t.setAttribute('class', 'axis'); t.setAttribute('text-anchor', 'middle');
    t.textContent = `${h}h`;
    svg.appendChild(t);
  }
  heat.forEach((row, d) => {
    const t = document.createElementNS(SVG, 'text');
    t.setAttribute('x', L - 6); t.setAttribute('y', T + d * ch + ch / 2 + 4); t.setAttribute('class', 'axis'); t.setAttribute('text-anchor', 'end');
    t.textContent = WEEKDAYS[d];
    svg.appendChild(t);
    row.forEach((sec, h) => {
      const r = document.createElementNS(SVG, 'rect');
      r.setAttribute('x', L + h * cw + 1); r.setAttribute('y', T + d * ch + 1);
      r.setAttribute('width', cw - 2); r.setAttribute('height', ch - 2); r.setAttribute('rx', 3);
      r.setAttribute('class', sec > 0 ? 'cell on' : 'cell');
      // raiz quadrada: diferenças pequenas continuam visíveis
      if (sec > 0) r.setAttribute('fill-opacity', (0.15 + 0.85 * Math.sqrt(sec / max)).toFixed(2));
      const tip = document.createElementNS(SVG, 'title');
      tip.textContent = `${WEEKDAYS[d]} ${h}h: ${fmtDuration(sec)}`;
      r.appendChild(tip);
      svg.appendChild(r);
    });
  });
  return svg;
}

// ---------------------------------------------------------------- tabelas
function renderTasks(r) {
  const tb = $('#rep-tasks');
  tb.replaceChildren();
  for (const t of r.byTask) {
    const tr = document.createElement('tr');
    const name = el('td', 'rep-task-name');
    const bar = el('div', 'rep-share');
    bar.style.width = `${Math.round(t.share * 100)}%`;
    name.append(el('span', null, t.title), bar);
    tr.append(name, el('td', 'num', String(t.pomodoros)), el('td', 'num', fmtDuration(t.focusSec)), el('td', 'num', `${Math.round(t.share * 100)}%`));
    tb.appendChild(tr);
  }
}

function renderSessions(r) {
  const tb = $('#rep-sessions');
  tb.replaceChildren();
  for (const s of r.sessions.slice(0, MAX_ROWS)) {
    const tr = document.createElement('tr');
    if (s.mode !== 'focus') tr.className = 'brk';
    tr.append(
      el('td', null, fmtDate(s.started_at)),
      el('td', null, `${fmtTime(s.started_at)}–${fmtTime(s.ended_at)}`),
      el('td', null, MODE_NAME[s.mode] ?? s.mode),
      el('td', 'num', fmtDuration(s.actual_sec)),
      el('td', null, s.completed ? 'Concluído' : 'Interrompido'),
      el('td', null, s.mode === 'focus' ? s.task_title || '—' : ''),
    );
    tb.appendChild(tr);
  }
  const extra = r.sessions.length - MAX_ROWS;
  $('#rep-more').textContent = extra > 0 ? `E mais ${extra} sessões — todas estão no Excel.` : '';
}

// =====================================================================
// Exportação (os arquivos ficam no seu computador, nada vai para a nuvem)
// =====================================================================
function fileBase() {
  const { range } = current;
  const a = fmtDate(range.start).replaceAll('/', '-');
  const b = fmtDate(range.end - 1).replaceAll('/', '-');
  return a === b ? `Pomodoro ${a}` : `Pomodoro ${a} a ${b}`;
}

async function exportXlsx() {
  if (!current) return;
  const path = await window.__TAURI__.dialog.save({
    title: 'Salvar relatório em Excel',
    defaultPath: `${fileBase()}.xlsx`,
    filters: [{ name: 'Excel', extensions: ['xlsx'] }],
  });
  if (!path) return;
  try {
    await invoke('export_xlsx', { path, sheets: buildSheets(current) });
    toast('Excel salvo.');
  } catch (e) {
    toast(`Não deu para salvar o Excel: ${e}`);
  }
}

async function exportPdf() {
  if (!current) return;
  const path = await window.__TAURI__.dialog.save({
    title: 'Salvar relatório em PDF',
    defaultPath: `${fileBase()}.pdf`,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (!path) return;
  $('#rep-pdf').disabled = true;
  toast('Gerando PDF…');
  // largura fixa para a folha A4 (letras do gráfico legíveis no papel)
  const forPrint = () => $('#rep-chart').replaceChildren(barChart(current.report.chart, 700));
  const forScreen = () => $('#rep-chart').replaceChildren(barChart(current.report.chart));
  window.addEventListener('afterprint', forScreen, { once: true });
  forPrint();
  try {
    await invoke('export_pdf', { path });
    toast('PDF salvo.');
  } catch (e) {
    // Plano B: janela de impressão do Windows (escolha "Salvar como PDF")
    console.warn(e);
    toast('Escolha "Salvar como PDF" na janela de impressão.');
    window.print();
  } finally {
    $('#rep-pdf').disabled = false;
    forScreen();
  }
}

export function buildSheets({ report: r, label }) {
  const min = (sec) => Math.round(sec / 6) / 10; // minutos com 1 casa
  return [
    {
      name: 'Resumo',
      columns: [{ header: 'Indicador', width: 30 }, { header: 'Valor', width: 34 }],
      rows: [
        ['Período', label],
        ['Gerado em', new Date().toLocaleString('pt-BR')],
        ['Tempo focado', fmtDuration(r.focusSec)],
        ['Tempo focado (horas)', +(r.focusSec / 3600).toFixed(2)],
        ['Pomodoros concluídos', r.pomodoros],
        ['Focos iniciados', r.focusSessions],
        ['Taxa de conclusão', r.completionRate == null ? '—' : `${Math.round(r.completionRate * 100)}%`],
        ['Dias com foco', `${r.activeDays} de ${r.periodDays}`],
        ['Média por dia ativo', fmtDuration(r.avgPerActiveDay)],
        ['Tempo em pausas', fmtDuration(r.breakSec)],
        ['Sequência atual (dias)', r.streak.current],
        ['Recorde de sequência (dias)', r.streak.best],
        ['Horário mais produtivo', r.peak ? `${r.peak.day}, ${r.peak.hour}h` : '—'],
      ],
    },
    {
      name: 'Por dia',
      columns: [
        { header: 'Data', kind: 'date', width: 13 },
        { header: 'Minutos focados', kind: 'num1', width: 16 },
        { header: 'Horas', kind: 'num2', width: 10 },
        { header: 'Pomodoros', kind: 'int', width: 12 },
      ],
      rows: r.byDay.map((d) => [d.date, min(d.focusSec), +(d.focusSec / 3600).toFixed(2), d.pomodoros]),
    },
    {
      name: 'Por tarefa',
      columns: [
        { header: 'Tarefa', width: 40 },
        { header: 'Pomodoros', kind: 'int', width: 12 },
        { header: 'Minutos', kind: 'num1', width: 12 },
        { header: '% do tempo', kind: 'pct', width: 12 },
      ],
      rows: r.byTask.map((t) => [t.title, t.pomodoros, min(t.focusSec), t.share]),
    },
    {
      name: 'Sessões',
      columns: [
        { header: 'Data', kind: 'date', width: 13 },
        { header: 'Início', width: 9 },
        { header: 'Fim', width: 9 },
        { header: 'Tipo', width: 13 },
        { header: 'Planejado (min)', kind: 'num1', width: 16 },
        { header: 'Real (min)', kind: 'num1', width: 12 },
        { header: 'Situação', width: 14 },
        { header: 'Tarefa', width: 36 },
      ],
      rows: r.sessions.map((s) => [
        dayKey(s.started_at),
        fmtTime(s.started_at),
        fmtTime(s.ended_at),
        MODE_NAME[s.mode] ?? s.mode,
        min(s.planned_sec),
        min(s.actual_sec),
        s.completed ? 'Concluído' : 'Interrompido',
        s.mode === 'focus' ? s.task_title || '' : '',
      ]),
    },
  ];
}
