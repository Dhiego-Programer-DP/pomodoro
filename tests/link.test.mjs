import { MusicLink } from '../src/js/link.js';
import assert from 'node:assert/strict';

class FakePlayer {
  constructor(n) { this.isPlaying = false; this.autoPaused = false; this.queue = { length: n }; this.ducked = false; this.log = []; }
  fadeOutAndPause() { this.isPlaying = false; this.log.push('out'); return Promise.resolve(); }
  fadeInPlay() { this.isPlaying = true; this.log.push('in'); }
  duck(on) { this.ducked = on; }
}
let mode = 'silence';
const pending = [];
const later = (fn) => { pending.push(fn); return pending.length; };
const flush = () => { while (pending.length) pending.shift()(); };
const focus = new FakePlayer(10), brk = new FakePlayer(5);
const link = new MusicLink({ focus, break: brk }, () => mode, later);

// silêncio: fim do foco pausa, início do foco volta
focus.isPlaying = true;
link.focusEnd(); assert.equal(focus.isPlaying, false); assert.equal(focus.autoPaused, true);
link.breakStart(2500); flush(); assert.equal(brk.isPlaying, false);           // silêncio: pausa muda
link.breakEnd(); link.focusStart(); assert.equal(focus.isPlaying, true); assert.equal(focus.autoPaused, false);

// manual vence: você pausou durante o foco → no próximo foco o timer NÃO dá play
focus.isPlaying = false; link.manual(focus);
link.focusEnd(); link.focusStart(); assert.equal(focus.isPlaying, false);

// você deu play durante a pausa → o timer não pausa nem retoma duas vezes
focus.isPlaying = true; link.focusEnd();          // timer pausou
focus.isPlaying = true; link.manual(focus);       // você deu play no intervalo
link.focusStart(); assert.equal(focus.log.filter(x => x === 'in').length, 1); // nenhum fade-in extra

// playlist de pausa
mode = 'playlist'; focus.isPlaying = true; focus.log = []; brk.log = [];
link.focusEnd(); link.breakStart(2500);
assert.equal(brk.isPlaying, false, 'espera o alarme'); flush();
assert.equal(brk.isPlaying, true); assert.equal(focus.isPlaying, false);
link.breakEnd(); assert.equal(brk.isPlaying, false);
link.focusStart(); assert.equal(focus.isPlaying, true); assert.equal(brk.isPlaying, false);

// pular a pausa antes do alarme acabar cancela a playlist agendada
focus.isPlaying = true; link.focusEnd(); link.breakStart(2500); link.breakEnd(); link.focusStart(); flush();
assert.equal(brk.isPlaying, false); assert.equal(focus.isPlaying, true);

// fila da pausa vazia: não faz nada
const empty = new MusicLink({ focus, break: new FakePlayer(0) }, () => 'playlist', later);
focus.isPlaying = true; empty.focusEnd(); empty.breakStart(0); assert.equal(focus.isPlaying, false);

// continuar: o timer não mexe em nada, só abaixa no alarme
mode = 'continue'; focus.isPlaying = true; focus.log = [];
link.focusEnd(); link.breakStart(0); link.breakEnd(); link.focusStart();
assert.equal(focus.isPlaying, true); assert.deepEqual(focus.log, []);
link.duckFor(3000); assert.equal(focus.ducked, true); flush(); assert.equal(focus.ducked, false);

console.log('integração timer ↔ música: todos os testes passaram');
