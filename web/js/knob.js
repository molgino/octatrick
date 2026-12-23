// Rotary knobs for the parameter page. Each knob drives a hidden <input type=range>, so all
// existing input/change handling keeps working. Drag up/down (or sideways) to turn; slow drags are
// finer; double-tap resets to the default value. data-snap: drags stop on multiples of this many
// steps around the default (PTCH: whole semitones). Tap the value to type it (valuepad.js).
const START = -135, SWEEP = 270; // degrees, 0 = up

function polar(cx, cy, r, deg) {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}
function arc(cx, cy, r, d0, d1) {
  if (Math.abs(d1 - d0) < 0.01) return '';
  const [x0, y0] = polar(cx, cy, r, Math.min(d0, d1)), [x1, y1] = polar(cx, cy, r, Math.max(d0, d1));
  const large = Math.abs(d1 - d0) > 180 ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

export function knobSvg(frac, bip) {
  const deg = START + SWEEP * Math.max(0, Math.min(1, frac));
  const from = bip ? 0 : START;
  const [px, py] = polar(30, 30, 15, deg);
  const [qx, qy] = polar(30, 30, 6, deg);
  return `<svg viewBox="0 0 60 60" aria-hidden="true">
    <path class="k-track" d="${arc(30, 30, 25, START, START + SWEEP)}"/>
    <path class="k-val" d="${arc(30, 30, 25, from, deg)}"/>
    <circle class="k-body" cx="30" cy="30" r="19"/>
    <circle class="k-cap" cx="30" cy="30" r="15"/>
    <line class="k-ptr" x1="${qx.toFixed(2)}" y1="${qy.toFixed(2)}" x2="${px.toFixed(2)}" y2="${py.toFixed(2)}"/>
  </svg>`;
}

const fracOf = inp => (Number(inp.value) - Number(inp.min || 0)) / ((Number(inp.max) - Number(inp.min || 0)) || 1);

function redraw(kn) {
  const inp = kn.parentElement.querySelector('input[type=range]');
  if (inp) kn.innerHTML = knobSvg(fracOf(inp), kn.dataset.bip === '1');
}

// container: element holding .kn knobs (delegated, call once)
export function bindKnobs(container) {
  let drag = null;
  let lastTap = { kn: null, t: 0 };
  container.addEventListener('pointerdown', e => {
    const kn = e.target.closest('.kn');
    if (!kn || drag) return; // one finger turns one knob
    e.preventDefault();
    const inp = kn.parentElement.querySelector('input[type=range]');
    const now = performance.now();
    if (lastTap.kn === kn && now - lastTap.t < 300 && kn.dataset.def !== undefined) {
      set(inp, Number(kn.dataset.def));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      lastTap = { kn: null, t: 0 };
      return;
    }
    lastTap = { kn, t: now };
    kn.setPointerCapture(e.pointerId);
    kn.classList.add('turning');
    drag = { id: e.pointerId, kn, inp, x: e.clientX, y: e.clientY, v: Number(inp.value), snap: Number(kn.dataset.snap || 1),
      def: Number(kn.dataset.def || 0), moved: false, hist: [{ t: now, v: Number(inp.value) }] };
  });
  container.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = drag.y - e.clientY;
    drag.x = e.clientX; drag.y = e.clientY;
    const min = Number(drag.inp.min || 0), max = Number(drag.inp.max);
    const range = max - min;
    const speed = Math.hypot(dx, dy);
    // ~240 px for the full range; slow movements are finer
    const gain = (range / 240) * (speed < 2 ? 0.35 : speed > 12 ? 1.6 : 1);
    drag.v = Math.max(min, Math.min(max, drag.v + (dy + dx) * gain)); // stops at the ends, so turning back reacts at once
    let nv = Math.round(drag.v);
    if (drag.snap > 1) nv = Math.max(min, Math.min(max, drag.def + Math.round((drag.v - drag.def) / drag.snap) * drag.snap));
    if (nv === Number(drag.inp.value)) return;
    if (drag.snap > 1 && Math.abs(drag.v - Number(drag.inp.value)) < drag.snap / 2) return; // keep a fine-tuned value until a real turn
    drag.moved = true;
    drag.hist.push({ t: performance.now(), v: nv });
    if (drag.hist.length > 8) drag.hist.shift();
    set(drag.inp, nv);
  });
  const end = e => {
    if (!drag || e.pointerId !== drag.id) return;
    // lifting the finger often rolls it a little: go back to the value that was held before that
    const now = performance.now(), h = drag.hist;
    let k = h.length - 1;
    while (k > 0 && now - h[k].t < 70) k--;
    const next = h[k + 1];
    if (next && next.t - h[k].t > 150 && Math.abs(h[h.length - 1].v - h[k].v) <= 2 * drag.snap) set(drag.inp, h[k].v);
    drag.kn.classList.remove('turning');
    if (drag.moved) drag.inp.dispatchEvent(new Event('change', { bubbles: true }));
    drag = null;
  };
  container.addEventListener('pointerup', end);
  container.addEventListener('pointercancel', end);
  // keep the drawing in sync with the value
  container.addEventListener('input', e => {
    const kn = e.target.parentElement && e.target.parentElement.querySelector('.kn');
    if (kn) redraw(kn);
  });
  function set(inp, v) {
    inp.value = String(v);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
