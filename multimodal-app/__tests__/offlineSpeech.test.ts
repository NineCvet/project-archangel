import { cleanWhisperTranscript } from '../lib/whisperTranscript';
import { encodeWhisperPcm16 } from '../lib/whisperPcm';

test.each(['[BEEPING]', '[BLANK_AUDIO]', '[MUSIC]', ' [BLANK_AUDIO]\n[Beeping] '])(
  'does not turn the Whisper marker %j into a user request', (result) => {
    expect(cleanWhisperTranscript(result)).toBe('');
  }
);

test('encodes only the supplied microphone samples as signed little-endian PCM16', () => {
  const capture = Float32Array.of(0.25, -1.5, -0.5, 0, 0.5, 1.5, 0.25);
  const bytes = encodeWhisperPcm16(capture.subarray(1, 6));
  expect([...new Uint8Array(bytes)]).toEqual([0, 128, 0, 192, 0, 0, 0, 64, 255, 127]);
});

test.each(['Where did I save my Stanley bottle?', '[BEEPING] Where did I save my Stanley bottle?'])(
  'preserves recognized words in %j', (result) => {
    expect(cleanWhisperTranscript(result)).toBe(result);
  }
);
