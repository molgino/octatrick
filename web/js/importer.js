// Decode any audio file the browser can read and convert it to 44.1 kHz (the Octatrack's rate).
export async function decodeTo44k(ctx, arrayBuffer) {
  const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
  const chCount = Math.min(2, decoded.numberOfChannels);
  if (decoded.sampleRate === 44100) {
    return Array.from({ length: chCount }, (_, c) => decoded.getChannelData(c).slice());
  }
  const frames = Math.ceil(decoded.duration * 44100);
  const off = new OfflineAudioContext(chCount, frames, 44100);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const out = await off.startRendering();
  return Array.from({ length: chCount }, (_, c) => out.getChannelData(c).slice());
}

// Equal-length slice grid
export function gridSlices(frames, count) {
  if (!count || count < 2) return [];
  const out = [];
  for (let i = 0; i < count; i++) out.push([Math.round((frames * i) / count), Math.round((frames * (i + 1)) / count)]);
  return out;
}

// Mic recording (returns an encoded audio Blob when stopped)
export async function startRecording() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  const rec = new MediaRecorder(stream);
  const chunks = [];
  rec.ondataavailable = e => chunks.push(e.data);
  rec.start();
  return {
    stop: () => new Promise(res => {
      rec.onstop = () => { stream.getTracks().forEach(t => t.stop()); res(new Blob(chunks, { type: rec.mimeType })); };
      rec.stop();
    }),
  };
}

export function trimSilence(channels, threshold = 0.003) {
  const n = channels[0].length;
  let s = 0, e = n - 1;
  const loud = i => channels.some(c => Math.abs(c[i]) > threshold);
  while (s < n && !loud(s)) s++;
  while (e > s && !loud(e)) e--;
  if (e <= s) return channels;
  return channels.map(c => c.slice(s, e + 1));
}
