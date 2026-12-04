// Lista virtualizada: com 5.000 músicas, só as ~20 visíveis existem na tela.
// Opcionalmente permite arrastar linhas (pelo elemento .grip) para reordenar.

export class VirtualList {
  constructor(el, { rowHeight = 44, renderRow, onReorder = null }) {
    this.el = el;
    this.rowH = rowHeight;
    this.renderRow = renderRow;
    this.onReorder = onReorder;
    this.count = 0;
    this.drag = null;

    this.el.classList.add('vlist');
    this.spacer = document.createElement('div');
    this.spacer.className = 'vlist-spacer';
    this.el.appendChild(this.spacer);

    let pending = false;
    this.el.addEventListener('scroll', () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; this.refresh(); });
    });
    new ResizeObserver(() => this.refresh()).observe(this.el);
    if (onReorder) this._bindDrag();
  }

  setCount(n) {
    this.count = n;
    this.spacer.style.height = `${n * this.rowH}px`;
    this.refresh();
  }

  refresh() {
    const top = this.el.scrollTop;
    const h = this.el.clientHeight || 600;
    const start = Math.max(0, Math.floor(top / this.rowH) - 4);
    const end = Math.min(this.count, Math.ceil((top + h) / this.rowH) + 4);
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) {
      const row = this.renderRow(i);
      row.classList.add('vrow');
      row.dataset.index = i;
      row.style.top = `${i * this.rowH}px`;
      row.style.height = `${this.rowH}px`;
      frag.appendChild(row);
    }
    this.spacer.replaceChildren(frag);
    if (this.drag?.line) this.spacer.appendChild(this.drag.line);
  }

  scrollToIndex(i) {
    const y = i * this.rowH;
    if (y < this.el.scrollTop || y + this.rowH > this.el.scrollTop + this.el.clientHeight) {
      this.el.scrollTop = y - this.el.clientHeight / 2 + this.rowH / 2;
    }
  }

  _bindDrag() {
    this.el.addEventListener('pointerdown', (e) => {
      const grip = e.target.closest('.grip');
      if (!grip || e.button !== 0) return;
      const row = grip.closest('.vrow');
      e.preventDefault();
      const line = document.createElement('div');
      line.className = 'drop-line';
      this.drag = { from: Number(row.dataset.index), to: Number(row.dataset.index), line };
      row.classList.add('dragging');
      this.el.setPointerCapture(e.pointerId);
      this.spacer.appendChild(line);
      this._dragMove(e);
    });
    this.el.addEventListener('pointermove', (e) => this.drag && this._dragMove(e));
    const end = () => {
      if (!this.drag) return;
      const { from, to } = this.drag;
      this.drag = null;
      const dest = to > from ? to - 1 : to;
      if (dest !== from) this.onReorder(from, dest);
      else this.refresh();
    };
    this.el.addEventListener('pointerup', end);
    this.el.addEventListener('pointercancel', end);
  }

  _dragMove(e) {
    const rect = this.el.getBoundingClientRect();
    // rolagem automática perto das bordas
    if (e.clientY < rect.top + 36) this.el.scrollTop -= 12;
    else if (e.clientY > rect.bottom - 36) this.el.scrollTop += 12;
    const y = e.clientY - rect.top + this.el.scrollTop;
    this.drag.to = Math.max(0, Math.min(this.count, Math.round(y / this.rowH)));
    this.drag.line.style.top = `${this.drag.to * this.rowH - 1}px`;
  }
}
