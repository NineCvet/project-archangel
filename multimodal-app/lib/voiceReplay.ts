import { File, Paths } from 'expo-file-system/next';
import { isNativeQaReplayBuild } from './buildVariant';
import { transcribePcm } from './offlineSpeech';

const sampleBytes = Float32Array.BYTES_PER_ELEMENT;
const maxFixtureBytes = 45 * 16000 * sampleBytes;

export async function replayWhisperFixture(): Promise<string> {
  if (!isNativeQaReplayBuild) throw new Error('Audio replay requires an Android QA build.');
  const file = new File(Paths.cache, 'archangel-replay', 'voice.f32le');
  const size = file.size;
  if (!file.exists || size === null || size === 0 || size > maxFixtureBytes || size % sampleBytes !== 0) {
    throw new Error('Stage a 16 kHz mono float PCM test file before replay.');
  }
  const bytes = file.bytes();
  if (bytes.byteLength !== size) throw new Error('The test audio changed during replay.');
  const pcm = new Float32Array(Uint8Array.from(bytes).buffer);
  if (pcm.some(sample => !Number.isFinite(sample) || Math.abs(sample) > 1)) {
    throw new Error('Test audio samples must be finite and between −1 and 1.');
  }
  const transcript = await transcribePcm(pcm, 'fixture');
  if (!transcript) throw new Error('I could not make out that speech. Please try again or type it.');
  return transcript;
}
