import * as FileSystem from 'expo-file-system';
import { initLlama, type LlamaContext } from 'llama.rn';
import { NativeModules } from 'react-native';

import { markActivePhase } from '../lib/experimentLog';
import { answerWithLocalModel, localModels, releaseActiveModel } from '../lib/localLlm';

jest.mock('expo-file-system', () => ({ documentDirectory: 'file:///documents/', getInfoAsync: jest.fn() }));
jest.mock('llama.rn', () => ({ initLlama: jest.fn() }));
jest.mock('../lib/experimentLog', () => ({ markActivePhase: jest.fn().mockResolvedValue(undefined) }));

const context = { rooms: [], items: [], scans: [] };
const reply = { content: 'Check the shelf in good light.', text: 'Check the shelf in good light.' };
const model = {
  completion: jest.fn(),
  release: jest.fn().mockResolvedValue(undefined),
  stopCompletion: jest.fn().mockResolvedValue(undefined),
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  const file = localModels.qwen17.files[0];
  jest.mocked(FileSystem.getInfoAsync).mockResolvedValue({
    exists: true, isDirectory: false, uri: `file:///documents/${file.name}`, size: file.bytes, modificationTime: 1,
  });
  NativeModules.ArchangelExperimentMetrics = { sha256File: jest.fn().mockResolvedValue(file.sha256) };
  jest.mocked(initLlama).mockResolvedValue(model as unknown as LlamaContext);
  model.completion.mockResolvedValue(reply);
});

afterEach(async () => {
  await releaseActiveModel();
  delete NativeModules.ArchangelExperimentMetrics;
  jest.useRealTimers();
});

test('L2 uses a compact plain answer without taking away detailed or thinking modes', async () => {
  await expect(answerWithLocalModel('What should I try next?', context, [], 'qwen17')).resolves.toBe(reply.content);
  await answerWithLocalModel('What should I try next?', context, [], 'qwen17', { detail: 'detailed' });
  await answerWithLocalModel('What should I try next?', context, [], 'qwen17', {}, { thinking: true });

  expect(model.completion.mock.calls.map(([options]) => ({ tokens: options.n_predict, thinking: options.enable_thinking })))
    .toEqual([{ tokens: 80, thinking: false }, { tokens: 160, thinking: false }, { tokens: 256, thinking: true }]);
  expect(model.completion.mock.calls[0][0].messages[0].content).toContain('Saved records are historical');
  expect(markActivePhase).not.toHaveBeenCalledWith('inference_timeout', expect.anything());
});

test('a stalled L2 answer times out without running another request on the busy native context', async () => {
  let finish!: (answer: typeof reply) => void;
  model.completion.mockImplementationOnce(() => new Promise<typeof reply>(resolve => { finish = resolve; }));

  try {
    const timedOut = expect(answerWithLocalModel('What should I try next?', context, [], 'qwen17'))
      .rejects.toMatchObject({ kind: 'text', message: expect.stringContaining('The offline model took too long to answer.') });
    await jest.advanceTimersByTimeAsync(149_999);
    expect(model.completion).toHaveBeenCalledTimes(1);
    expect(model.stopCompletion).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await timedOut;
    expect(model.stopCompletion).toHaveBeenCalledTimes(1);
    expect(markActivePhase).toHaveBeenCalledWith('inference_timeout', { model: 'qwen17', deadline_ms: 150_000 });

    const next = answerWithLocalModel('What other place should I check?', context, [], 'qwen17');
    await jest.advanceTimersByTimeAsync(1);
    expect(model.completion).toHaveBeenCalledTimes(1);
    finish(reply);
    await expect(next).resolves.toBe(reply.content);
    expect(model.completion).toHaveBeenCalledTimes(2);
  } finally {
    finish?.(reply);
  }
});
