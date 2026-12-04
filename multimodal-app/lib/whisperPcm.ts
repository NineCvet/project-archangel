export function encodeWhisperPcm16(samples: Float32Array): ArrayBuffer {
  const bytes = new ArrayBuffer(samples.length * Int16Array.BYTES_PER_ELEMENT);
  const pcm = new DataView(bytes);
  for (let i = 0; i < samples.length; i++) {
    const scaled = Math.round(samples[i] * 32768);
    pcm.setInt16(i * 2, Math.max(-32768, Math.min(32767, scaled)), true);
  }
  return bytes;
}
