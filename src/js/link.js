// Regras que ligam o timer à música — sem tela nem áudio (testável).
//
// Princípio: a automação só desfaz o que ELA fez. Se o timer pausou a música,
// o timer volta com ela. Se VOCÊ pausou ou deu play, sua escolha vale e o
// timer não briga com você.
//
// Modos (configuração "Na pausa"):
//   silence  — pausa a música no fim do foco e volta no próximo foco
//   playlist — idem, e na pausa toca a fila da pausa
//   continue — o timer não mexe na música

export const FADE_OUT_MS = 2000;
export const FADE_IN_MS = 1500;

export class MusicLink {
  /**
   * @param {{focus: object, break: object}} players
   * @param {() => string} getMode
   * @param {(fn: () => void, ms: number) => any} later  (setTimeout, trocável nos testes)
   */
  constructor(players, getMode, later = (fn, ms) => setTimeout(fn, ms)) {
    this.p = players;
    this.getMode = getMode;
    this.later = later;
    this.breakTimer = null;
  }

  /** O foco começou ou foi retomado. */
  focusStart() {
    if (this.getMode() === 'continue') return;
    this._cancelPendingBreak();
    if (this.p.break.isPlaying) {
      this.p.break.autoPaused = true;
      this.p.break.fadeOutAndPause(FADE_OUT_MS);
    }
    if (this.p.focus.autoPaused) {
      this.p.focus.autoPaused = false;
      this.p.focus.fadeInPlay(FADE_IN_MS);
    }
  }

  /** O foco terminou (concluído, pulado ou trocado pelas abas). */
  focusEnd() {
    if (this.getMode() === 'continue') return;
    if (this.p.focus.isPlaying) {
      this.p.focus.autoPaused = true;
      this.p.focus.fadeOutAndPause(FADE_OUT_MS);
    }
  }

  /** Uma pausa começou do zero. `delayMs` deixa o alarme tocar antes. */
  breakStart(delayMs = 0) {
    if (this.getMode() !== 'playlist' || !this.p.break.queue.length) return;
    this._cancelPendingBreak();
    const go = () => {
      this.breakTimer = null;
      // se você já colocou alguma música para tocar, respeita
      if (this.p.focus.isPlaying || this.p.break.isPlaying) return;
      this.p.break.autoPaused = false;
      this.p.break.fadeInPlay(FADE_IN_MS);
    };
    if (delayMs > 0) this.breakTimer = this.later(go, delayMs);
    else go();
  }

  /** A pausa terminou (ou foi pulada). */
  breakEnd() {
    this._cancelPendingBreak();
    if (this.getMode() === 'continue') return;
    if (this.p.break.isPlaying) {
      this.p.break.autoPaused = true;
      this.p.break.fadeOutAndPause(FADE_OUT_MS);
    }
  }

  /** Abaixa a música durante o alarme (útil no modo "continuar"). */
  duckFor(ms) {
    for (const pl of [this.p.focus, this.p.break]) if (pl.isPlaying) pl.duck(true);
    this.later(() => { this.p.focus.duck(false); this.p.break.duck(false); }, ms);
  }

  /** Você mexeu na música à mão: a automação esquece o que tinha pausado. */
  manual(player) {
    player.autoPaused = false;
    if (player === this.p.focus) this._cancelPendingBreak();
  }

  _cancelPendingBreak() {
    if (this.breakTimer != null) {
      clearTimeout(this.breakTimer);
      this.breakTimer = null;
    }
  }
}
