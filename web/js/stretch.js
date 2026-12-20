// Offline timestretch for the preview engine (WSOLA-lite: overlap-add of Hann windowed grains,
// each grain nudged to the best-matching position so the waveform stays continuous).
// factor > 1 makes the audio longer (slower), < 1 shorter (faster); pitch is unchanged.
// mode: 'norm' (longer grains, smooth) or 'beat' (short grains, keeps drum transients tighter).
// sens (0..127, TSNS) shortens the grains further: higher = tighter transients.

export function stretchChannels(channels, factor, mode = 'norm', sens = 64) {
  if (Math.abs(factor - 1) < 0.005) return channels.map(c => c.slice());
  const base = mode === 'beat' ? 1024 : 2048;
  const N = Math.max(256, Math.round(base * (1.25 - (sens / 127) * 0.5) / 2) * 2); // grain length
  const Hs = N / 2;                         // synthesis hop
  const Ha = Hs / factor;                   // analysis hop
  const tol = mode === 'beat' ? 64 : 160;   // search range for alignment
  const len = channels[0].length;
  const outLen = Math.max(1, Math.round(len * factor));
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const out = channels.map(() => new Float32Array(outLen + N));
  const norm = new Float32Array(outLen + N);
  const ref = channels[0];
  let prevEnd = 0; // analysis position following the previous grain (natural continuation)
  for (let k = 0, o = 0; o < outLen; k++, o += Hs) {
    const nominal = Math.round(k * Ha);
    let pos = nominal;
    if (k > 0) {
      // choose the offset whose start best matches the natural continuation of the last grain
      let best = -Infinity;
      for (let d = -tol; d <= tol; d += 4) {
        const q = nominal + d;
        if (q < 0 || q + 256 >= len) continue;
        let c = 0;
        for (let i = 0; i < 256; i += 2) c += ref[q + i] * ref[prevEnd + i < len ? prevEnd + i : len - 1];
        if (c > best) { best = c; pos = q; }
      }
    }
    pos = Math.max(0, Math.min(len - 1, pos));
    for (let ch = 0; ch < channels.length; ch++) {
      const src = channels[ch], dst = out[ch];
      for (let i = 0; i < N && pos + i < len; i++) dst[o + i] += src[pos + i] * win[i];
    }
    for (let i = 0; i < N; i++) norm[o + i] += win[i];
    prevEnd = pos + Hs;
  }
  return out.map(c => {
    const r = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) r[i] = norm[i] > 1e-3 ? c[i] / norm[i] : c[i];
    return r;
  });
}
