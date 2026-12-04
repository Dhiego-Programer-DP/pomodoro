// Player de áudio: liga a fila (queue.js) a um elemento <audio>.
import { Queue } from './queue.js';

const { invoke, convertFileSrc } = window.__TAURI__.core;

export class Player {
  /**
   * @param {object} o
   * @param {string} o.queueName  'focus' (a fila de pausa chega na fase 3)
   * @param {(id:number)=>object|undefined} o.getTrack
   * @param {()=>void} o.onChange  algo mudou (música, fila, estado)
   * @param {()=>void} o.onTime    posição da música mudou
   * @param {(msg:string)=>void} o.onError
   */
  constructor({ queueName = 'focus', getTrack, onChange, onTime, onError, onPlay = () => {} }) {
    this.queueName = queueName;
    this.onPlay = onPlay;
    this.fadeLevel = 1;   // multiplicador do fade (0..1)
    this.duckLevel = 1;   // multiplicador do "abaixar para o alarme"
    this.autoPaused = false; // true = quem pausou foi o timer (não você)
    this._fade = null;
    this.getTrack = getTrack;
    this.onChange = onChange;
    this.onTime = onTime;
    this.onError = onError;
    this.queue = new Queue();
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.volume = 0.7;
    this.muted = false;
    this.loadedUid = null;
    this.errorsInARow = 0;
    this._saveTimer = null;

    this.audio.addEventListener('ended', () => this._advance(true));
    this.audio.addEventListener('timeupdate', () => this.onTime());
    this.audio.addEventListener('durationchange', () => this.onTime());
    this.audio.addEventListener('playing', () => { this.errorsInARow = 0; });
    this.audio.addEventListener('play', () => { this.onPlay(this); this.onChange(); });
    this.audio.addEventListener('pause', () => { this.onChange(); this.save(); });
    this.audio.addEventListener('error', () => this._onAudioError());

    // posição salva a cada 5 s tocando (se fechar o app, volta daí)
    setInterval(() => { if (this.isPlaying) this.save(); }, 5000);
  }

  get isPlaying() { return !this.audio.paused && !this.audio.ended; }
  get currentTrack() { const c = this.queue.current(); return c ? this.getTrack(c.trackId) : null; }
  get position() { return this.audio.currentTime || 0; }
  get duration() { return Number.isFinite(this.audio.duration) ? this.audio.duration : (this.currentTrack?.duration || 0); }

  // ------------------------------------------------------------ carregar / salvar

  async load() {
    try {
      const state = await invoke('load_queue', { name: this.queueName });
      this.queue.loadState(state);
      this.prune();
      if (this.queue.current()) this._loadCurrent(false, state.positionSec || 0);
    } catch (e) {
      this.onError(`Não deu para carregar a fila: ${e}`);
    }
    this.onChange();
  }

  save() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      invoke('save_queue', { name: this.queueName, queue: this.queue.toState(this.position) }).catch(() => {});
    }, 400);
  }

  /** Tira da fila músicas que saíram da biblioteca (pasta removida, arquivo apagado). */
  prune() {
    const before = this.queue.current()?.uid;
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (!this.getTrack(this.queue.items[i].trackId)) this.queue.remove(i);
    }
    if (this.queue.current()?.uid !== before) {
      if (this.queue.current()) this._loadCurrent(this.isPlaying);
      else this._unload();
    }
    this.save();
    this.onChange();
  }

  // ------------------------------------------------------------ controles

  play() {
    if (!this.queue.current()) return;
    this._cancelFade();
    if (this.loadedUid !== this.queue.current().uid) this._loadCurrent(true);
    else this.audio.play().catch(() => {});
  }
  pause() { this.audio.pause(); }
  toggle() { this.isPlaying ? this.pause() : this.play(); }

  next() { this._advance(false); }

  /** Padrão dos players: passou de 3 s, volta ao início; antes disso, anterior. */
  prev() {
    if (this.position > 3) { this.seek(0); return; }
    if (this.queue.prev()) this._loadCurrent(true);
    this._changed();
  }

  seek(sec) {
    if (!this.queue.current()) return;
    this.audio.currentTime = Math.max(0, Math.min(sec, this.duration || sec));
    this.onTime();
  }

  setVolume(v) {
    this.volume = Math.min(1, Math.max(0, v));
    this.muted = this.volume === 0 ? this.muted : false;
    this._applyVolume();
  }
  toggleMute() { this.muted = !this.muted; this._applyVolume(); }
  _applyVolume(notify = true) {
    // curva quadrática: o ouvido percebe volume de forma logarítmica,
    // então o meio da barra soa como "metade" de verdade
    const v = this.muted ? 0 : this.volume * this.volume * this.fadeLevel * this.duckLevel;
    this.audio.volume = Math.min(1, Math.max(0, v));
    if (notify) this.onChange();
  }

  // ------------------------------------------------------------ fade

  /** Baixa o volume aos poucos e pausa. A posição fica guardada. */
  fadeOutAndPause(ms = 2000) {
    if (!this.isPlaying) return Promise.resolve();
    return this._fadeTo(0, ms).then((done) => {
      if (!done) return; // cancelado: alguém deu play no meio
      this.audio.pause();
      this.fadeLevel = 1;
      this._applyVolume(false);
    });
  }

  /** Volta a tocar do ponto onde parou, subindo o volume aos poucos. */
  fadeInPlay(ms = 1500) {
    if (!this.queue.current()) return;
    if (!this.isPlaying) {
      this.fadeLevel = 0;
      this._applyVolume(false);
      if (this.loadedUid !== this.queue.current().uid) this._loadCurrent(true);
      else this.audio.play().catch(() => {});
    }
    this._fadeTo(1, ms);
  }

  /** Abaixa a música enquanto o alarme toca (para não brigar com ele). */
  duck(on) {
    this.duckLevel = on ? 0.25 : 1;
    this._applyVolume(false);
  }

  // O fade é calculado pelo relógio (não por "passos"): se o Windows atrasar
  // um tique, o próximo já compensa e o tempo total continua certo.
  _fadeTo(target, ms) {
    this._cancelFade(false);
    const from = this.fadeLevel;
    const start = performance.now();
    return new Promise((resolve) => {
      const f = { resolve };
      f.timer = setInterval(() => {
        const t = Math.min(1, (performance.now() - start) / ms);
        this.fadeLevel = from + (target - from) * t;
        this._applyVolume(false);
        if (t >= 1) {
          clearInterval(f.timer);
          this._fade = null;
          resolve(true);
        }
      }, 40);
      this._fade = f;
    });
  }

  _cancelFade(resetLevel = true) {
    if (!this._fade) return;
    clearInterval(this._fade.timer);
    this._fade.resolve(false);
    this._fade = null;
    if (resetLevel) {
      this.fadeLevel = 1;
      this._applyVolume(false);
    }
  }

  // ------------------------------------------------------------ fila

  playList(trackIds, startIndex) {
    this.queue.setTracks(trackIds, startIndex);
    this._loadCurrent(true);
    this._changed();
  }
  addToQueue(ids) {
    const wasEmpty = !this.queue.current();
    this.queue.add(ids);
    if (wasEmpty) this._loadCurrent(false);
    this._changed();
  }
  playNext(ids) {
    const wasEmpty = !this.queue.current();
    this.queue.playNext(ids);
    if (wasEmpty) this._loadCurrent(false);
    this._changed();
  }
  playAt(i) { if (this.queue.playAt(i)) this._loadCurrent(true); this._changed(); }
  move(from, to) { this.queue.move(from, to); this._changed(); }
  removeAt(i) {
    const wasCurrent = this.queue.remove(i);
    if (wasCurrent) {
      if (this.queue.current()) this._loadCurrent(this.isPlaying);
      else this._unload();
    }
    this._changed();
  }
  clear() { this.queue.clear(); this._unload(); this._changed(); }
  toggleShuffle() { this.queue.toggleShuffle(); this._changed(); }
  cycleRepeat() { this.queue.cycleRepeat(); this._changed(); }

  // ------------------------------------------------------------ interno

  _advance(auto) {
    const n = this.queue.next(auto);
    if (!n) { this.audio.pause(); this.seek(0); this._changed(); return; }
    this._loadCurrent(true);
    this._changed();
  }

  _loadCurrent(autoplay, startAt = 0) {
    const cur = this.queue.current();
    const track = cur && this.getTrack(cur.trackId);
    if (!track) { this._unload(); return; }
    this.loadedUid = cur.uid;
    this.audio.src = convertFileSrc(track.path);
    if (startAt > 0) {
      this.audio.addEventListener('loadedmetadata', () => { this.audio.currentTime = startAt; this.onTime(); }, { once: true });
    }
    this._applyVolume();
    if (autoplay) this.audio.play().catch(() => {});
    else this.audio.load();
  }

  _unload() {
    this.loadedUid = null;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
  }

  _onAudioError() {
    if (!this.audio.getAttribute('src')) return;
    const t = this.currentTrack;
    this.onError(`Não deu para tocar "${t?.title ?? 'música'}" (arquivo movido ou formato não suportado).`);
    // pula para a próxima, mas sem ficar em loop se nada da fila tocar
    if (++this.errorsInARow < this.queue.length) this._advance(false);
    else this.audio.pause();
  }

  _changed() {
    this.save();
    this.onChange();
  }
}
