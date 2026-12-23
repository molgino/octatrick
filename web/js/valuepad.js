// Value pad: type or step a parameter to an exact value. Opens when the value under a knob is
// tapped. Works in the units shown on screen (semitones, ±, %, L/R …), whatever the raw range is.
// An own keypad is used because the iPhone's decimal keyboard has no minus key.

// number shown by a display string: "+3.4" → 3.4, "L10" → -10, "SL 3" → 3, words (OFF, NOTE) → NaN
export function displayNumber(s) {
  s = String(s).trim();
  if (s === 'C') return 0;
  const lr = /^([LR])(\d+)$/.exec(s);
  if (lr) return (lr[1] === 'L' ? -1 : 1) * Number(lr[2]);
  const m = /[-+]?\d+(\.\d+)?/.exec(s.replace('−', '-'));
  return m ? Number(m[0]) : NaN;
}

// raw value whose display is closest to the typed number
export function rawFor(num, min, max, fmt) {
  let best = min, bestD = Infinity;
  for (let v = min; v <= max; v++) {
    const n = displayNumber(fmt(v));
    const d = Math.abs((Number.isNaN(n) ? v : n) - num);
    if (d < bestD) { best = v; bestD = d; }
  }
  return best;
}

let cur = null; // {o, typed}

export function closePad() {
  if (!cur) return;
  cur = null;
  document.getElementById('valpad').classList.add('hidden');
  document.body.classList.remove('padopen');
  document.querySelectorAll('.padtarget').forEach(x => x.classList.remove('padtarget'));
}
export const padOpen = () => !!cur;

// o: { title, unit, min, max, def, fmt(v), step (fine), big (coarse), get(), set(v, final), mark() }
export function openPad(o) {
  cur = { o, typed: '' };
  const el = document.getElementById('valpad');
  el.classList.remove('hidden');
  document.body.classList.add('padopen');
  const big = o.big > 1 && o.max - o.min > o.big;
  const amount = n => { // step size in display units
    const a = displayNumber(o.fmt(Math.round((o.min + o.max) / 2) + n)), b = displayNumber(o.fmt(Math.round((o.min + o.max) / 2)));
    const d = Math.round((a - b) * 10) / 10;
    return Number.isFinite(d) && d > 0 ? d : n;
  };
  const key = (k, l = k, c = '') => `<button data-k="${k}" class="${c}">${l}</button>`;
  el.innerHTML = `
    <div class="vp-head"><b>${o.title}</b><small>${o.fmt(o.min)} … ${o.fmt(o.max)}${o.unit ? ` ${o.unit}` : ''}</small><button data-k="ok" class="key accent">DONE</button></div>
    <div class="vp-steps ${big ? '' : 'two'}">
      ${big ? `<button data-s="${-o.big}">−${amount(o.big)}</button>` : ''}<button data-s="-1">−${amount(1)}</button>
      <output id="vpVal"></output>
      <button data-s="1">+${amount(1)}</button>${big ? `<button data-s="${o.big}">+${amount(o.big)}</button>` : ''}
    </div>
    <div class="vp-keys">${key('7')}${key('8')}${key('9')}${key('del', '⌫')}
      ${key('4')}${key('5')}${key('6')}${key('neg', '±')}
      ${key('1')}${key('2')}${key('3')}${key('def', 'RESET')}
      ${key('.')}${key('0')}${key('set', 'ENTER', 'wide on')}</div>`;
  render();
}

function render() {
  if (!cur) return;
  const v = document.getElementById('vpVal');
  v.textContent = cur.typed ? `${cur.typed.replace('-', '−')}_` : cur.o.fmt(cur.o.get());
  v.classList.toggle('typing', !!cur.typed);
  cur.o.mark();
}

function commit() {
  const n = parseFloat(cur.typed);
  cur.typed = '';
  if (Number.isFinite(n)) cur.o.set(rawFor(n, cur.o.min, cur.o.max, cur.o.fmt), true);
  render();
}

export function bindPad() {
  const el = document.getElementById('valpad');
  let timer = null, stepped = false;
  const step = d => {
    const { o } = cur;
    cur.typed = '';
    const v = Math.max(o.min, Math.min(o.max, o.get() + d));
    if (v !== o.get()) { o.set(v, false); stepped = true; }
    render();
  };
  const stop = () => {
    clearTimeout(timer); timer = null;
    if (stepped && cur) { stepped = false; cur.o.set(cur.o.get(), true); render(); }
    stepped = false;
  };
  el.addEventListener('pointerdown', e => {
    const b = e.target.closest('[data-s]');
    if (!b || !cur) return;
    e.preventDefault();
    const d = Number(b.dataset.s);
    step(d);
    let wait = 400; // hold to repeat
    const rep = () => { if (!cur) return; step(d); wait = Math.max(50, wait === 400 ? 110 : wait - 5); timer = setTimeout(rep, wait); };
    clearTimeout(timer);
    timer = setTimeout(rep, wait);
  });
  for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => { if (timer) stop(); });
  el.addEventListener('contextmenu', e => e.preventDefault());
  el.addEventListener('click', e => {
    const b = e.target.closest('[data-k]');
    if (!b || !cur) return;
    const k = b.dataset.k;
    if (k === 'ok') { if (cur.typed) commit(); closePad(); return; }
    if (k === 'set') { commit(); return; }
    if (k === 'def') { cur.typed = ''; if (cur.o.def !== undefined) cur.o.set(cur.o.def, true); render(); return; }
    let t = cur.typed;
    if (k === 'del') t = t.slice(0, -1) === '-' ? '' : t.slice(0, -1);
    else if (k === 'neg') t = t.startsWith('-') ? t.slice(1) : '-' + t;
    else if (k === '.') { if (!t.includes('.')) t += t === '' || t === '-' ? '0.' : '.'; }
    else if (t.replace(/\D/g, '').length < 4) t += k;
    cur.typed = t;
    render();
  });
}
