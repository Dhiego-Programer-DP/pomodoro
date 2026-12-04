// Aparência: claro, escuro ou seguir o Windows.
const mq = window.matchMedia('(prefers-color-scheme: dark)');

export function effectiveTheme(pref) {
  return pref === 'light' || pref === 'dark' ? pref : mq.matches ? 'dark' : 'light';
}

export function applyTheme(pref) {
  document.documentElement.dataset.theme = effectiveTheme(pref);
}

/** Quando está em "seguir o Windows" e o Windows troca de tema, acompanha. */
export function watchSystemTheme(getPref, onChange = () => {}) {
  mq.addEventListener('change', () => {
    if (getPref() === 'system') {
      applyTheme('system');
      onChange();
    }
  });
}
