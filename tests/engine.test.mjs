import { TimerEngine } from '../src/js/engine.js';
import assert from 'node:assert/strict';
let t = 0; const now = () => t;
const S = { focusMin: 25, shortMin: 5, longMin: 15, longEvery: 4 };
const e = new TimerEngine({...S}, now);
assert.equal(e.remaining(), 25*60000);
e.start(); t += 10*60000;
assert.equal(e.remaining(), 15*60000);
e.pause(); t += 99*60000;               // pausado não conta
assert.equal(e.remaining(), 15*60000);
e.start(); t += 15*60000;
assert.equal(e.remaining(), 0);
let r = e.complete();
assert.equal(r.finished, 'focus'); assert.equal(r.next, 'short');
assert.equal(r.session.actualSec, 1500); assert.equal(r.session.completed, true);
assert.equal(e.complete(), null);        // dupla chamada ignorada
// completa 3 focos mais -> pausa longa no 4º
for (let i = 0; i < 3; i++) {
  e.start(); t += 5*60000; e.complete();      // pausa curta
  assert.equal(e.mode, 'focus');
  e.start(); t += 25*60000; r = e.complete();
}
assert.equal(r.next, 'long'); assert.equal(e.focusDone, 4);
e.start(); t += 15*60000; e.complete();
assert.equal(e.mode, 'focus'); assert.equal(e.focusDone, 0);
// interrupção curta não grava; longa grava como incompleta
e.start(); t += 30000; assert.equal(e.reset(), null);
e.start(); t += 5*60000; const s = e.skip();
assert.equal(s.completed, false); assert.equal(s.actualSec, 300); assert.equal(e.mode, 'short');
// runId muda (invalida agendamentos)
const id = e.runId; e.start(); assert.notEqual(e.runId, id); const id2 = e.runId; e.pause(); assert.notEqual(e.runId, id2);
// trocar configuração parado atualiza
e.setMode('focus'); e.updateSettings({...S, focusMin: 50}); assert.equal(e.remaining(), 50*60000);
console.log('motor: todos os testes passaram');
