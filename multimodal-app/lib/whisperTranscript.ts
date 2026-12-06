export function cleanWhisperTranscript(text: string): string {
  const transcript = text.trim();
  // Whisper can emit only sound descriptions when there are no recognized words.
  return /^(?:\[(?:blank_audio|beeping|music)\]\s*)+$/i.test(transcript) ? '' : transcript;
}
