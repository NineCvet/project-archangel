import * as Speech from 'expo-speech';

export function speak(message: string) {
  Speech.stop();
  Speech.speak(message, {
    rate: 0.95,
    pitch: 1,
  });
}
