jest.mock('../lib/database', () => ({
  getModelSelections: jest.fn(async () => ({ conversation: 'qwen3', camera: 'detector' })),
  getSpeechEngineSettings: jest.fn(async () => ({ input: 'whisper', output: 'sherpa' })),
  getAssistantSettings: jest.fn(async () => ({ mode: 'offline', serverUrl: 'private.example', accessCode: 'secret' })),
  getProfilePreferences: jest.fn(async () => ({ ageBand: 'adult', detail: 'balanced' })),
}));

jest.mock('expo-file-system', () => {
  const files = new Map<string, string>();
  return {
    documentDirectory: 'file:///documents/',
    getInfoAsync: jest.fn(async (uri: string) => ({ exists: uri.endsWith('/runs/') || files.has(uri) })),
    makeDirectoryAsync: jest.fn(async () => undefined),
    writeAsStringAsync: jest.fn(async (uri: string, content: string) => { files.set(uri, content); }),
    readAsStringAsync: jest.fn(async (uri: string) => {
      const content = files.get(uri);
      if (content === undefined) throw new Error('missing');
      return content;
    }),
    readDirectoryAsync: jest.fn(async (uri: string) => [...files.keys()]
      .filter((path) => path.startsWith(uri) && path.endsWith('.json'))
      .map((path) => path.slice(uri.length))),
    deleteAsync: jest.fn(async (uri: string) => { files.delete(uri); }),
    __files: files,
  };
});

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));

import * as FileSystem from 'expo-file-system';
import { createExportFile, finishRun, getRuns, markActivePhase, startRun } from '../lib/experimentLog';

test('guided trial survives local persistence and exports metadata without server secrets', async () => {
  const run = await startRun({ task: 'item', scenarioId: 'cup-visible-01', expected: 'Stanley Cup' });
  await markActivePhase('inference_start', { model: 'qwen3' });
  await markActivePhase('first_token');
  await markActivePhase('server_response', { provider: 'openai', model: 'test-model',
    inputTokens: 20, outputTokens: 5, estimatedCostUsd: 0.001 });
  await finishRun(run.id, { targetPresent: true, found: false, taskCompleted: false, notes: '=bad()' });

  const history = await getRuns();
  expect(history).toHaveLength(1);
  expect(history[0].events.map((event) => event.phase)).toEqual([
    'trial_start', 'inference_start', 'first_token', 'server_response', 'trial_end',
  ]);
  expect(history[0].manifest.modelFiles[0].name).toContain('Qwen3');
  expect(history[0].manifest.explanation?.ageBand).toBe('adult');
  const jsonPath = await createExportFile('jsonl');
  const csvPath = await createExportFile('csv');
  const json = await FileSystem.readAsStringAsync(jsonPath);
  const csv = await FileSystem.readAsStringAsync(csvPath);
  expect(json).toContain('cup-visible-01');
  expect(csv).toContain('"\'=bad()"');
  expect(csv).toContain('"0.001"');
  expect(json).not.toContain('private.example');
  expect(json).not.toContain('secret');
});
