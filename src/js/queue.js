// Fila de reprodução — lógica pura, sem áudio nem tela (testável).
//
// Cada item tem um `uid` próprio, além do id da música. Assim a mesma música
// pode aparecer duas vezes e o "desligar aleatório" sabe exatamente qual é qual.
//
// Aleatório: em vez de sortear a cada troca (o que repete músicas), a fila
// inteira é embaralhada UMA vez (Fisher-Yates) e a ordem fica visível.
// A ordem original é guardada; desligar o aleatório a restaura.

let nextUid = 1;
const entry = (trackId) => ({ uid: nextUid++, trackId });

export const REPEAT_MODES = ['off', 'all', 'one'];

export class Queue {
  constructor(rng = Math.random) {
    this.rng = rng;
    this.items = [];      // [{uid, trackId}]
    this.index = -1;      // posição da música atual
    this.shuffle = false;
    this.repeat = 'all';
    this.original = null; // [uid] na ordem antes de embaralhar
  }

  get length() { return this.items.length; }
  current() { return this.items[this.index] ?? null; }

  /** Substitui a fila (ex.: "tocar esta pasta a partir desta música"). */
  setTracks(trackIds, startIndex = 0) {
    this.items = trackIds.map(entry);
    this.index = this.items.length ? clamp(startIndex, 0, this.items.length - 1) : -1;
    this.original = null;
    if (this.shuffle) this._shuffleKeepingCurrent();
    return this.current();
  }

  add(trackIds) {
    const es = trackIds.map(entry);
    this.items.push(...es);
    if (this.original) this.original.push(...es.map((e) => e.uid));
    if (this.index < 0 && this.items.length) this.index = 0;
  }

  /** Insere logo depois da atual. */
  playNext(trackIds) {
    const es = trackIds.map(entry);
    this.items.splice(this.index + 1, 0, ...es);
    if (this.original) {
      const cur = this.current();
      const at = cur ? this.original.indexOf(cur.uid) + 1 : this.original.length;
      this.original.splice(at, 0, ...es.map((e) => e.uid));
    }
    if (this.index < 0 && this.items.length) this.index = 0;
  }

  playAt(i) {
    if (i < 0 || i >= this.items.length) return null;
    this.index = i;
    return this.current();
  }

  /**
   * Avança. `auto` = a música acabou sozinha (aí "repetir uma" repete).
   * Retorna null quando a fila terminou.
   */
  next(auto = false) {
    if (!this.items.length) return null;
    if (auto && this.repeat === 'one') return this.current();
    if (this.index + 1 < this.items.length) {
      this.index++;
    } else if (this.repeat === 'off' && auto) {
      return null;
    } else {
      this.index = 0;
    }
    return this.current();
  }

  prev() {
    if (!this.items.length) return null;
    if (this.index > 0) this.index--;
    else if (this.repeat !== 'off') this.index = this.items.length - 1;
    return this.current();
  }

  /** Arrastar: tira da posição `from` e coloca em `to`. */
  move(from, to) {
    if (from === to || from < 0 || from >= this.items.length) return;
    to = clamp(to, 0, this.items.length - 1);
    const curUid = this.current()?.uid;
    const [it] = this.items.splice(from, 1);
    this.items.splice(to, 0, it);
    this.index = this.items.findIndex((e) => e.uid === curUid);
  }

  /** Remove. Se remover a atual, a seguinte ocupa o lugar (quem chama decide tocar). */
  remove(i) {
    if (i < 0 || i >= this.items.length) return false;
    const removingCurrent = i === this.index;
    const [it] = this.items.splice(i, 1);
    if (this.original) this.original = this.original.filter((u) => u !== it.uid);
    if (i < this.index) this.index--;
    if (this.index >= this.items.length) this.index = this.items.length - 1;
    return removingCurrent;
  }

  clear() {
    this.items = [];
    this.index = -1;
    this.original = this.shuffle ? [] : null;
  }

  toggleShuffle() {
    this.setShuffle(!this.shuffle);
  }

  setShuffle(on) {
    if (on === this.shuffle) return;
    this.shuffle = on;
    if (on) {
      this._shuffleKeepingCurrent();
    } else if (this.original) {
      const byUid = new Map(this.items.map((e) => [e.uid, e]));
      const curUid = this.current()?.uid;
      const restored = this.original.map((u) => byUid.get(u)).filter(Boolean);
      // itens que por algum motivo não estavam na ordem original vão ao fim
      for (const e of this.items) if (!this.original.includes(e.uid)) restored.push(e);
      this.items = restored;
      this.index = this.items.findIndex((e) => e.uid === curUid);
      this.original = null;
    }
  }

  cycleRepeat() {
    this.repeat = REPEAT_MODES[(REPEAT_MODES.indexOf(this.repeat) + 1) % REPEAT_MODES.length];
    return this.repeat;
  }

  // A atual vai para o topo e o resto é embaralhado (Fisher-Yates).
  _shuffleKeepingCurrent() {
    this.original = this.items.map((e) => e.uid);
    const cur = this.current();
    const rest = this.items.filter((e) => e !== cur);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    this.items = cur ? [cur, ...rest] : rest;
    this.index = this.items.length ? 0 : -1;
  }

  // ---------------------------------------------------- persistência

  toState(positionSec = 0) {
    const pos = new Map(this.items.map((e, i) => [e.uid, i]));
    return {
      trackIds: this.items.map((e) => e.trackId),
      currentIndex: this.index,
      positionSec,
      shuffle: this.shuffle,
      repeat: this.repeat,
      originalOrder: this.original ? this.original.map((u) => pos.get(u)).filter((p) => p !== undefined) : null,
    };
  }

  loadState(s) {
    this.items = (s.trackIds ?? []).map(entry);
    this.index = this.items.length ? clamp(s.currentIndex ?? 0, 0, this.items.length - 1) : -1;
    this.shuffle = !!s.shuffle;
    this.repeat = REPEAT_MODES.includes(s.repeat) ? s.repeat : 'all';
    this.original = this.shuffle && Array.isArray(s.originalOrder)
      ? s.originalOrder.filter((p) => p < this.items.length).map((p) => this.items[p].uid)
      : this.shuffle ? this.items.map((e) => e.uid) : null;
  }
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}
