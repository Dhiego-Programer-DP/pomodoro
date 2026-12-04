import { Queue } from '../src/js/queue.js';
import assert from 'node:assert/strict';
const ids = (q) => q.items.map(e => e.trackId);
let seed = 42; const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const q = new Queue(rng);
q.setTracks([1,2,3,4,5,6,7,8], 2);
assert.equal(q.current().trackId, 3);
// aleatório: atual no topo, todos presentes, ordem restaurável
q.toggleShuffle();
assert.equal(q.index, 0); assert.equal(q.current().trackId, 3);
assert.deepEqual([...ids(q)].sort((a,b)=>a-b), [1,2,3,4,5,6,7,8]);
assert.notDeepEqual(ids(q), [3,1,2,4,5,6,7,8]);
q.next(); const cur = q.current().trackId;
q.toggleShuffle();
assert.deepEqual(ids(q), [1,2,3,4,5,6,7,8]); assert.equal(q.current().trackId, cur);
// repetir
q.playAt(7); q.repeat = 'off'; assert.equal(q.next(true), null);
q.repeat = 'all'; assert.equal(q.next(true).trackId, 1);
q.repeat = 'one'; assert.equal(q.next(true).trackId, 1); assert.equal(q.next(false).trackId, 2);
assert.equal(q.prev().trackId, 1); assert.equal(q.prev().trackId, 8);
// mover mantém a atual
q.setTracks([10,20,30,40], 1); q.move(0, 3);
assert.deepEqual(ids(q), [20,30,40,10]); assert.equal(q.current().trackId, 20);
q.move(3, 0); assert.deepEqual(ids(q), [10,20,30,40]); assert.equal(q.index, 1);
// remover
assert.equal(q.remove(0), false); assert.equal(q.current().trackId, 20);
assert.equal(q.remove(0), true); assert.equal(q.current().trackId, 30);
q.remove(1); q.remove(0); assert.equal(q.length, 0); assert.equal(q.index, -1);
// tocar a seguir + duplicadas + adicionar com aleatório ligado
q.setTracks([1,2,3], 0); q.playNext([9]); assert.deepEqual(ids(q), [1,9,2,3]);
q.add([1]); assert.deepEqual(ids(q), [1,9,2,3,1]);
q.toggleShuffle(); q.add([7]); q.playNext([8]); q.toggleShuffle();
assert.equal(q.length, 7); assert.ok(ids(q).includes(7) && ids(q).includes(8));
// persistência com aleatório
q.toggleShuffle(); const shuffled = ids(q); const st = q.toState(33);
const q2 = new Queue(); q2.loadState(st);
assert.deepEqual(ids(q2), shuffled); assert.equal(q2.shuffle, true);
q2.toggleShuffle(); q.toggleShuffle(); assert.deepEqual(ids(q2), ids(q));
console.log('fila: todos os testes passaram');
