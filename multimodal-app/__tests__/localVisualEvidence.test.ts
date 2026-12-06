import * as FileSystem from 'expo-file-system';
import { initLlama, type LlamaContext } from 'llama.rn';
import { NativeModules } from 'react-native';

import { markActivePhase } from '../lib/experimentLog';
import { analyzeImageWithLocalModel, LocalModelTimeoutError, localModels, parseVisualEvidence,
  releaseActiveModel } from '../lib/localLlm';

jest.mock('expo-file-system', () => ({ documentDirectory: 'file:///documents/', getInfoAsync: jest.fn() }));
jest.mock('llama.rn', () => ({ initLlama: jest.fn() }));
jest.mock('../lib/experimentLog', () => ({ markActivePhase: jest.fn().mockResolvedValue(undefined) }));

const evidence = { objectLabel: 'Stanley tumbler', region: 'left', evidence: 'STANLEY', uncertainty: 'present' };
const record = JSON.stringify(evidence);

test('named-item evidence accepts the SmolVLM assistant wrapper around one complete record', () => {
  expect(parseVisualEvidence(record, true)).toEqual(evidence);
  expect(parseVisualEvidence(`Assistant: \n\`\`\`json\n${record}\n\`\`\``, true)).toEqual(evidence);
});

test('named-item evidence rejects prose, multiple records, and incomplete or ill-typed fields', () => {
  for (const reply of [`Look left. ${record}`, `${record}\n${record}`, `\`\`\`json\n${record}\n\`\`\`\nLook left.`,
    '{"objectLabel":"Stanley tumbler"}', record.replace('"left"', '42'), record.replace('"present"', '"maybe"')]) {
    expect(parseVisualEvidence(reply, true)).toMatchObject({ objectLabel: '', region: '', uncertainty: 'uncertain' });
  }
});

test('named-item evidence handles the Qwen assistant header observed on Android', () => {
  expect(parseVisualEvidence(`<|im_start|>assistant\n${record}`, true)).toEqual(evidence);
  expect(parseVisualEvidence(`<|im_start|>user\n${record}`, true).uncertainty).toBe('uncertain');
  expect(parseVisualEvidence(`<|im_start|>assistant\n${record}\n${record}`, true).uncertainty).toBe('uncertain');
});

test('visual timeout returns promptly, preserves the active photo, and bypasses new work until native unwinds', async () => {
  jest.useFakeTimers();
  const previousMetrics = NativeModules.ArchangelExperimentMetrics;
  const files = localModels.smol256.files;
  const fileAt = (uri: string) => files.find(file => uri.endsWith(`/${file.name}`));
  jest.mocked(FileSystem.getInfoAsync).mockImplementation(async uri => {
    const file = fileAt(uri);
    return file ? { exists: true, isDirectory: false, uri, size: file.bytes, modificationTime: 1 }
      : { exists: false, isDirectory: false, uri };
  });
  NativeModules.ArchangelExperimentMetrics = { sha256File: async (uri: string) => fileAt(uri)?.sha256 };

  const reply = { content: record, text: record };
  let finishNative: (() => void) | undefined;
  const completion = jest.fn().mockResolvedValue(reply).mockImplementationOnce(() =>
    new Promise<typeof reply>(resolve => { finishNative = () => resolve(reply); }));
  const model = { completion, initMultimodal: jest.fn().mockResolvedValue(true), release: jest.fn(),
    stopCompletion: jest.fn().mockResolvedValue(undefined) };
  jest.mocked(initLlama).mockResolvedValue(model as unknown as LlamaContext);

  try {
    const uri = 'file:///camera/first.jpg';
    const original = analyzeImageWithLocalModel(uri, 'bottle', 'smol256').catch((error: unknown) => error);
    await jest.advanceTimersByTimeAsync(44_999);
    expect(completion).toHaveBeenCalledTimes(1);
    expect(model.stopCompletion).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    const error = await original;
    if (!(error instanceof LocalModelTimeoutError)) throw new Error('Expected a visual model timeout');
    expect(error).toMatchObject({ kind: 'visual', imageUri: uri });
    expect(markActivePhase).toHaveBeenCalledWith('inference_timeout', { model: 'smol256', deadline_ms: 45_000 });
    expect(model.stopCompletion).toHaveBeenCalledTimes(1);
    const settled = jest.fn();
    void error.nativeSettled.then(settled);

    await expect(analyzeImageWithLocalModel('file:///camera/second.jpg', 'bottle', 'smol256')).rejects.toBe(error);
    expect(completion).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();

    finishNative?.();
    await error.nativeSettled;
    expect(settled).toHaveBeenCalledTimes(1);
    await expect(analyzeImageWithLocalModel('file:///camera/retry.jpg', 'bottle', 'smol256', 'named-item'))
      .resolves.toBe(record);
    expect(completion).toHaveBeenCalledTimes(2);
  } finally {
    finishNative?.();
    await releaseActiveModel();
    NativeModules.ArchangelExperimentMetrics = previousMetrics;
    jest.useRealTimers();
  }
});
