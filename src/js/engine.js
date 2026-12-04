// Motor do timer — máquina de estados pura, sem interface.
//
// Princípio: o tempo nunca é "contado" (subtrair 1 a cada segundo).
// Guardamos o HORÁRIO em que o ciclo termina (endAt) e o restante é sempre
// endAt - agora. Se o PC travar ou a janela ficar minimizada, o tempo
// continua exato.

export const MODES = ['focus', 'short', 'long'];

export const MODE_LABEL = {
  focus: 'Foco',
  short: 'Pausa curta',
  long: 'Pausa longa',
};

// Interrupções menores que isso não entram no relatório (evita lixo de
// cliques acidentais).
export const MIN_RECORD_SEC = 60;

export class TimerEngine {
  constructor(settings, now = () => Date.now()) {
    this.now = now;
    this.settings = settings;
    this.mode = 'focus';
    this.status = 'idle'; // idle | running | paused
    this.endAt = 0;
    this.remainingMs = this.durationMs('focus');
    this.startedAt = null; // quando este ciclo começou (para o relatório)
    this.focusDone = 0;    // focos concluídos no conjunto atual (até a pausa longa)
    this.runId = 0;        // muda a cada trecho rodando; invalida agendamentos antigos
  }

  durationMs(mode) {
    const min = { focus: this.settings.focusMin, short: this.settings.shortMin, long: this.settings.longMin }[mode];
    return Math.max(1, Number(min) || 1) * 60_000;
  }

  remaining() {
    return this.status === 'running' ? Math.max(0, this.endAt - this.now()) : this.remainingMs;
  }

  /** Fração já decorrida do ciclo, de 0 a 1. */
  progress() {
    const total = this.durationMs(this.mode);
    return Math.min(1, Math.max(0, 1 - this.remaining() / total));
  }

  /** Posição no conjunto: 1..longEvery */
  cyclePosition() {
    return Math.min(this.focusDone + 1, this.settings.longEvery);
  }

  start() {
    if (this.status === 'running') return;
    if (this.status === 'idle') {
      this.remainingMs = this.durationMs(this.mode);
      this.startedAt = this.now();
    }
    this.endAt = this.now() + this.remainingMs;
    this.status = 'running';
    this.runId++;
  }

  pause() {
    if (this.status !== 'running') return;
    this.remainingMs = Math.max(0, this.endAt - this.now());
    this.status = 'paused';
    this.runId++;
  }

  toggle() {
    this.status === 'running' ? this.pause() : this.start();
  }

  /** Ciclo chegou ao fim naturalmente. Retorna a sessão para gravar. */
  complete() {
    if (this.status !== 'running') return null;
    const finished = this.mode;
    const session = this._session(true);
    this._advance(true);
    return { session, finished, next: this.mode };
  }

  /** Pular para o próximo modo. Retorna sessão interrompida (ou null). */
  skip() {
    const session = this._session(false);
    this._advance(false);
    return session;
  }

  /** Reiniciar o ciclo atual. */
  reset() {
    const session = this._session(false);
    this._toIdle(this.mode);
    return session;
  }

  /** Trocar de modo manualmente pelas abas. */
  setMode(mode) {
    if (!MODES.includes(mode)) return null;
    const session = this._session(false);
    this._toIdle(mode);
    return session;
  }

  /** Configurações mudaram: se parado, atualiza o tempo exibido. */
  updateSettings(settings) {
    this.settings = settings;
    if (this.status === 'idle') this.remainingMs = this.durationMs(this.mode);
  }

  // ------------------------------------------------------------ interno

  _session(completed) {
    if (this.status === 'idle' || this.startedAt == null) return null;
    const plannedSec = Math.round(this.durationMs(this.mode) / 1000);
    const actualSec = completed ? plannedSec : Math.round((this.durationMs(this.mode) - this.remaining()) / 1000);
    if (!completed && actualSec < MIN_RECORD_SEC) return null;
    return {
      mode: this.mode,
      startedAt: this.startedAt,
      endedAt: this.now(),
      plannedSec,
      actualSec,
      completed,
    };
  }

  _advance(completedFocus) {
    let next;
    if (this.mode === 'focus') {
      if (completedFocus) this.focusDone++;
      const reachedLong = completedFocus
        ? this.focusDone >= this.settings.longEvery
        : this.focusDone + 1 >= this.settings.longEvery;
      next = reachedLong ? 'long' : 'short';
    } else {
      if (this.mode === 'long') this.focusDone = 0;
      next = 'focus';
    }
    this._toIdle(next);
  }

  _toIdle(mode) {
    this.mode = mode;
    this.status = 'idle';
    this.startedAt = null;
    this.remainingMs = this.durationMs(mode);
    this.runId++;
  }
}
