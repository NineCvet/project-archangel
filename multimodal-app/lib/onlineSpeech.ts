import { getAssistantSettings, getMemoryItems, getProfilePreferences } from './database';

const SAMPLE_RATE = 16000;
const MAX_SECONDS = 45;
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  let chunk = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const value = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
    chunk += alphabet[(value >>> 18) & 63] + alphabet[(value >>> 12) & 63] +
      (i + 1 < bytes.length ? alphabet[(value >>> 6) & 63] : '=') +
      (i + 2 < bytes.length ? alphabet[value & 63] : '=');
    if (chunk.length >= 8192) { parts.push(chunk); chunk = ''; }
  }
  if (chunk) parts.push(chunk);
  return parts.join('');
}

function pcmToWav(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const label = (at: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i)); };
  label(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); label(8, 'WAVE');
  label(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  label(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(value < 0 ? value * 32768 : value * 32767), true);
  }
  return bytes;
}

export type OnlineTranscription = { text: string; usage?: { latencyMs?: number; model?: string; provider?: string } };

export async function transcribeOnline(samples: Float32Array): Promise<OnlineTranscription> {
  if (samples.length < SAMPLE_RATE / 2) throw new Error('I did not hear enough speech. Please try again.');
  if (samples.length > SAMPLE_RATE * MAX_SECONDS) throw new Error('Please keep each spoken turn under 45 seconds.');
  const [settings, profile, memories] = await Promise.all([
    getAssistantSettings(), getProfilePreferences(), getMemoryItems().catch(() => []),
  ]);
  if (profile.ageBand === 'child') throw new Error('Online transcription is unavailable for child profiles.');
  if (!/^https:\/\//i.test(settings.serverUrl) || !settings.accessCode)
    throw new Error('Set up a private HTTPS server in Settings before choosing online transcription.');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 50_000);
  try {
    const response = await fetch(`${settings.serverUrl}/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.accessCode}` },
      body: JSON.stringify({ audioBase64: encodeBase64(pcmToWav(samples)), mimeType: 'audio/wav',
        keywords: memories.slice(0, 10).map((item) => item.name).filter((name) => !/[<>\r\n]/.test(name)),
        ageBand: profile.ageBand }),
      signal: controller.signal,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Online transcription failed.');
    return { text: String(result.text || '').trim(), usage: result.usage };
  } finally { clearTimeout(timeout); }
}
