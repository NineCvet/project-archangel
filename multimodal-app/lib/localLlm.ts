import * as FileSystem from 'expo-file-system';
import { initLlama, type CompletionParams, type CompletionResponseFormat, type LlamaContext,
  type RNLlamaOAICompatibleMessage } from 'llama.rn';
import { NativeModules } from 'react-native';

import type { AssistantContext } from './assistantLogic';
import { markActivePhase } from './experimentLog';
import { localModels, type LocalModelId, type ModelFile, type VisualModelId } from './modelCatalog';
import { makeConversationPrompt, makeStructuredVisualEvidencePrompt, makeVisualEvidencePrompt, type ConversationTurn,
  type PromptProfile } from './promptRegistry';

export { localModels } from './modelCatalog';
export type { LocalModelId, VisualModelId } from './modelCatalog';

const modelDirectory = `${FileSystem.documentDirectory}models/`;
const modelPath = (id: LocalModelId, file: ModelFile) => `${modelDirectory}${id}/${file.name}`;
// SmolVLM2's role and image markers with string input support for llama.rn's template probes.
const smolVlmChatTemplate = [
  '<|im_start|>{% for message in messages %}{{ message.role | capitalize }}: ',
  '{% if message.content is string %}{{ message.content }}{% else %}',
  "{% for part in message.content %}{% if part.type == 'image' %}<image>{% else %}{{ part.text }}{% endif %}{% endfor %}",
  '{% endif %}<end_of_utterance>\n{% endfor %}{% if add_generation_prompt %}Assistant:{% endif %}',
].join('');
// Qwen3 text turns use ChatML. The 1.7B GGUF template reads optional content during native probes.
const qwen17ChatTemplate = [
  "{% for message in messages %}<|im_start|>{{ message.role }}\n{{ message.content if message.content is defined and message.content is not none else '' }}<|im_end|>\n{% endfor %}",
  '{% if add_generation_prompt %}<|im_start|>assistant\n',
  '{% if enable_thinking is defined and not enable_thinking %}<think>\n\n</think>\n\n{% endif %}{% endif %}',
].join('');
let active: { id: LocalModelId; context: LlamaContext } | null = null;
let queue: Promise<unknown> = Promise.resolve();
const verifiedHashes = new Map<string, string>();
type HashVerifier = { sha256File?: (fileUri: string) => Promise<string> };

function serialized<T>(action: () => Promise<T>): Promise<T> {
  const next = queue.then(action, action);
  queue = next.catch(() => undefined);
  return next;
}

async function verifiedFile(id: LocalModelId, file: ModelFile): Promise<boolean> {
  const path = modelPath(id, file);
  let info = await FileSystem.getInfoAsync(path);
  if (!info.exists && !file.name.startsWith('mmproj-F16')) {
    const legacy = `${modelDirectory}${file.name}`;
    const old = await FileSystem.getInfoAsync(legacy);
    if (old.exists && !old.isDirectory && old.size === file.bytes) {
      await FileSystem.makeDirectoryAsync(`${modelDirectory}${id}/`, { intermediates: true });
      await FileSystem.moveAsync({ from: legacy, to: path });
      info = await FileSystem.getInfoAsync(path);
    }
  }
  if (!info.exists || info.isDirectory || info.size !== file.bytes) return false;
  if (!file.sha256) return true;
  const fingerprint = `${path}:${info.size}:${info.modificationTime || 0}`;
  if (verifiedHashes.get(fingerprint) === file.sha256) return true;
  const verifier = NativeModules.ArchangelExperimentMetrics as HashVerifier | undefined;
  if (!verifier?.sha256File) throw new Error('This Android build cannot verify model hashes. Update the app before downloading this model.');
  const actual = (await verifier.sha256File(path)).toLowerCase();
  if (actual !== file.sha256) return false;
  verifiedHashes.set(fingerprint, actual);
  return true;
}

export async function isOfflineModelReady(id: LocalModelId = 'qwen3'): Promise<boolean> {
  return (await Promise.all(localModels[id].files.map((file) => verifiedFile(id, file)))).every(Boolean);
}

export async function downloadOfflineModel(id: LocalModelId, onProgress: (fraction: number) => void): Promise<void> {
  await FileSystem.makeDirectoryAsync(`${modelDirectory}${id}/`, { intermediates: true });
  const files = localModels[id].files;
  const total = files.reduce((sum, file) => sum + file.bytes, 0);
  let completed = 0;
  for (const file of files) {
    const destination = modelPath(id, file);
    if (await verifiedFile(id, file)) {
      completed += file.bytes;
      onProgress(completed / total);
      continue;
    }
    await FileSystem.deleteAsync(destination, { idempotent: true });
    const partial = `${destination}.part`;
    await FileSystem.deleteAsync(partial, { idempotent: true });
    const transfer = FileSystem.createDownloadResumable(file.url, partial, {}, (progress) => {
      onProgress(Math.min(1, (completed + progress.totalBytesWritten) / total));
    });
    const result = await transfer.downloadAsync();
    if (!result || result.status !== 200) throw new Error('The model download did not finish. Please retry on Wi-Fi.');
    const info = await FileSystem.getInfoAsync(partial);
    if (!info.exists || info.isDirectory || info.size !== file.bytes) {
      await FileSystem.deleteAsync(partial, { idempotent: true });
      throw new Error('The model file was incomplete or has an unexpected size. Please retry.');
    }
    await FileSystem.moveAsync({ from: partial, to: destination });
    if (!(await verifiedFile(id, file))) {
      await FileSystem.deleteAsync(destination, { idempotent: true });
      throw new Error('The model file failed SHA-256 verification. Please retry the download.');
    }
    completed += file.bytes;
    onProgress(completed / total);
  }
}

export async function releaseActiveModel(): Promise<void> {
  await serialized(async () => {
    if (active) {
      await markActivePhase('model_unload_start', { model: active.id });
      await active.context.release();
      await markActivePhase('model_unloaded', { model: active.id });
      active = null;
    }
  });
}

export async function removeOfflineModel(id: LocalModelId): Promise<void> {
  await serialized(async () => {
    if (active?.id === id) { await active.context.release(); active = null; }
    for (const file of localModels[id].files) {
      for (const key of verifiedHashes.keys()) if (key.startsWith(modelPath(id, file))) verifiedHashes.delete(key);
      await FileSystem.deleteAsync(modelPath(id, file), { idempotent: true });
      await FileSystem.deleteAsync(`${modelPath(id, file)}.part`, { idempotent: true });
    }
  });
}

async function getContext(id: LocalModelId): Promise<LlamaContext> {
  if (active?.id === id) return active.context;
  if (!(await isOfflineModelReady(id))) throw new Error(`Download ${localModels[id].name} in Settings first.`);
  if (active) {
    await markActivePhase('model_unload_start', { model: active.id });
    await active.context.release();
    await markActivePhase('model_unloaded', { model: active.id });
    active = null;
  }
  await markActivePhase('model_load_start', { model: id });
  const spec = localModels[id];
  const chatTemplate = id === 'qwen17' ? qwen17ChatTemplate
    : id === 'smol256' || id === 'smol500' ? smolVlmChatTemplate : undefined;
  const model = await initLlama({
    model: modelPath(id, spec.files[0]), n_ctx: spec.kind === 'vlm' ? 3072 : 2048,
    n_batch: 256, n_threads: 4, n_gpu_layers: 0, use_mlock: false,
    ctx_shift: spec.kind === 'llm',
    ...(chatTemplate ? { chat_template: chatTemplate } : {}),
  });
  try {
    if (spec.kind === 'vlm') {
      const ready = await model.initMultimodal({ path: modelPath(id, spec.files[1]), use_gpu: false,
        image_max_tokens: 512 });
      if (!ready) throw new Error(`${spec.name} vision is not supported by this llama.rn build. Try SmolVLM2 instead.`);
    }
    active = { id, context: model };
    await markActivePhase('model_ready', { model: id });
    return model;
  } catch (error) {
    await model.release();
    throw error;
  }
}

export function cleanModelReply(content: string, raw: string): string {
  const answer = (content || raw.replace(/<think>[\s\S]*?<\/think>/g, ''))
    .replace(/<\|im_end\|>/g, '').trim();
  return answer.startsWith('<think>') || !answer ? '' : answer;
}

type CompletionOptions = { thinking?: boolean; maxOutputTokens?: number; promptId?: string; promptHash?: string };
type CompletionDeadline = { milliseconds: number; message: string } &
  ({ kind: 'text' } | { kind: 'visual'; imageUri: string });

const qwen17ReplyDeadline: CompletionDeadline = { kind: 'text', milliseconds: 150_000,
  message: 'The offline model took too long to answer. Please try a shorter question.' };

export class LocalModelTimeoutError extends Error {
  constructor(message: string, readonly kind: CompletionDeadline['kind'], readonly nativeSettled: Promise<void>,
    readonly imageUri?: string) {
    super(message);
    this.name = 'LocalModelTimeoutError';
  }
}

let timedOutVisual: LocalModelTimeoutError | undefined;

function runCompletion(id: LocalModelId, parameters: CompletionParams,
  { promptId, promptHash, deadline }: { promptId: string; promptHash?: string; deadline?: CompletionDeadline }) {
  if (deadline?.kind === 'visual' && timedOutVisual) return Promise.reject(timedOutVisual);
  let timeoutError: LocalModelTimeoutError | undefined;
  let completing: LlamaContext | undefined;
  const completion = serialized(async () => {
    if (timeoutError) throw timeoutError;
    const model = await getContext(id);
    if (timeoutError) throw timeoutError;
    await markActivePhase('inference_start', { model: id, prompt_id: promptId,
      ...(promptHash !== undefined ? { prompt_hash: promptHash } : {}) });
    if (timeoutError) throw timeoutError;
    let firstToken = false;
    completing = model;
    const result = await model.completion(parameters, () => {
      if (!firstToken && !timeoutError) { firstToken = true; void markActivePhase('first_token', { model: id }); }
    }).finally(() => { completing = undefined; });
    if (timeoutError) throw timeoutError;
    await markActivePhase('inference_end', { model: id, input_tokens: result.tokens_evaluated || 0,
      output_tokens: result.tokens_predicted || 0, cached_tokens: result.tokens_cached || 0,
      ...(promptHash !== undefined ? { truncated: !!result.truncated } : {}) });
    return result;
  });
  if (!deadline) return completion;

  // Resolve the UI deadline independently. The serialized queue still waits for native completion before reusing its context.
  let timer: ReturnType<typeof setTimeout>;
  const deadlineReached = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const nativeSettled = completion.then(() => undefined, () => undefined);
      timeoutError = new LocalModelTimeoutError(deadline.message, deadline.kind, nativeSettled,
        deadline.kind === 'visual' ? deadline.imageUri : undefined);
      if (deadline.kind === 'visual') {
        timedOutVisual = timeoutError;
        void nativeSettled.then(() => {
          if (timedOutVisual === timeoutError) timedOutVisual = undefined;
        });
      }
      if (completing) void Promise.resolve().then(() => completing?.stopCompletion()).catch(() => undefined);
      void markActivePhase('inference_timeout', { model: id, deadline_ms: deadline.milliseconds }).catch(() => undefined);
      reject(timeoutError);
    }, deadline.milliseconds);
  });
  return Promise.race([completion, deadlineReached]).finally(() => clearTimeout(timer));
}

async function completeMessages(id: LocalModelId, messages: RNLlamaOAICompatibleMessage[],
  options: CompletionOptions = {}): Promise<string> {
  const thinking = !!options.thinking && (id === 'qwen3' || id === 'qwen17');
  const result = await runCompletion(id, {
    messages, jinja: true, enable_thinking: thinking, reasoning_format: 'auto',
    thinking_budget_tokens: thinking ? 128 : 0,
    n_predict: options.maxOutputTokens || (thinking ? 256 : 160),
    temperature: thinking ? 0.5 : 0.2, top_p: 0.9, top_k: 20,
    stop: ['<|im_end|>'],
  }, { promptId: options.promptId || 'ad_hoc', promptHash: options.promptHash || '',
    deadline: id === 'qwen17' ? qwen17ReplyDeadline : undefined });
  const answer = cleanModelReply(result.content, result.text);
  if (!answer) throw new Error('The offline model could not finish its answer. Please try a shorter question.');
  return answer;
}

export async function completeTextWithLocalModel(id: LocalModelId, system: string, user: string,
  options: CompletionOptions = {}): Promise<string> {
  return completeMessages(id, [{ role: 'system', content: system }, { role: 'user', content: user }], options);
}

export async function answerWithLocalModel(question: string, context: AssistantContext,
  history: ConversationTurn[], id: LocalModelId = 'qwen3', profile: PromptProfile = {},
  options: { thinking?: boolean; cameraEvidence?: string } = {}): Promise<string> {
  const compact = id === 'qwen17';
  const prompt = makeConversationPrompt(question, context, history, profile, options.cameraEvidence, compact);
  await markActivePhase('prompt_ready', { promptId: prompt.id, promptHash: prompt.hash });
  return completeMessages(id, [{ role: 'system', content: prompt.system },
    ...prompt.history.map((turn) => ({ role: turn.role, content: turn.text })),
    { role: 'user', content: prompt.question }],
  { thinking: options.thinking, maxOutputTokens: compact && !options.thinking && profile.detail !== 'detailed' ? 80 : undefined,
    promptId: prompt.id, promptHash: prompt.hash });
}

const namedItemEvidenceFormat: CompletionResponseFormat = {
  type: 'json_schema',
  json_schema: {
    strict: true,
    schema: {
      type: 'object',
      properties: {
        objectLabel: { type: 'string' },
        region: { enum: ['', 'left', 'center', 'right', 'top', 'bottom'] },
        evidence: { type: 'string' },
        uncertainty: { enum: ['present', 'absent', 'uncertain'] },
      },
      required: ['objectLabel', 'region', 'evidence', 'uncertainty'],
      additionalProperties: false,
    },
  },
};

function makeNamedItemEvidencePrompt(question: string): string {
  return `Look for ${question} Reply only with JSON. Copy only the exact printed brand into evidence and objectLabel. ` +
    'Use empty evidence and objectLabel when the print is unreadable. Use uncertainty present for readable text, absent for no object, ' +
    'or uncertain otherwise. Use an empty region if the location is unclear.';
}

export async function analyzeImageWithLocalModel(imageUri: string, question: string,
  id: Exclude<VisualModelId, 'detector'>, structured: boolean | 'named-item' = false): Promise<string> {
  const namedItem = structured === 'named-item';
  const promptId = namedItem ? 'archangel-local-v2.2:visible-mark-json' : structured ? 'archangel-local-v2.1:visual-json' : 'archangel-local-v2.1:visual';
  const prompt = namedItem ? makeNamedItemEvidencePrompt(question)
    : structured ? makeStructuredVisualEvidencePrompt(question) : makeVisualEvidencePrompt(question);
  const result = await runCompletion(id, {
    messages: [{ role: 'user', content: [
      { type: 'text', text: prompt },
      { type: 'image_url', image_url: { url: imageUri } },
    ] }],
    jinja: true, enable_thinking: false, n_predict: namedItem ? 64 : 128, temperature: namedItem ? 0 : 0.1,
    stop: id === 'smol256' || id === 'smol500' ? ['<|im_end|>', '<end_of_utterance>'] : ['<|im_end|>'],
    ...(namedItem ? { response_format: namedItemEvidenceFormat } : {}),
  }, { promptId, deadline: { kind: 'visual', milliseconds: 45_000, imageUri,
    message: 'The visual model took too long to check this photo.' } });
  const answer = cleanModelReply(result.content, result.text);
  if (!answer) throw new Error('The visual model did not return an answer.');
  return answer;
}

export type VisualEvidence = { objectLabel: string; region: string; evidence: string;
  uncertainty: 'present' | 'absent' | 'uncertain' };

export function parseVisualEvidence(raw: string, requireCompleteRecord = false): VisualEvidence {
  const fallback: VisualEvidence = { objectLabel: '', region: '', evidence: raw.slice(0, 150),
    uncertainty: 'uncertain' };
  const payload = raw.trim().replace(/^(?:Assistant:\s*|<\|im_start\|>assistant[ \t]*\r?\n)/i, '');
  const fencedJson = payload.match(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i)?.[1];
  const json = requireCompleteRecord ? (fencedJson ?? payload) : raw.match(/\{[\s\S]*?\}/)?.[0];
  if (!json) return fallback;
  try {
    const value = JSON.parse(json) as Record<string, unknown>;
    if (requireCompleteRecord && (Object.keys(value).length !== 4 || typeof value.objectLabel !== 'string' ||
      typeof value.region !== 'string' || typeof value.evidence !== 'string' ||
      !['present', 'absent', 'uncertain'].includes(value.uncertainty as string))) return fallback;
    const uncertainty = value.uncertainty === 'present' || value.uncertainty === 'absent'
      ? value.uncertainty : 'uncertain';
    const region = typeof value.region === 'string' && /^(left|center|right|top|bottom)$/i.test(value.region.trim())
      ? value.region.trim().toLowerCase() : '';
    return { objectLabel: typeof value.objectLabel === 'string' ? value.objectLabel.slice(0, 70) : '',
      region: uncertainty === 'present' ? region : '',
      evidence: typeof value.evidence === 'string' ? value.evidence.slice(0, 150) : '',
      uncertainty };
  } catch { return fallback; }
}

export async function answerWithVisualAndTextModel(imageUri: string, question: string,
  context: AssistantContext, history: ConversationTurn[], profile: PromptProfile = {},
  visualId: Exclude<VisualModelId, 'detector'> = 'smol500', textId: LocalModelId = 'qwen3') {
  const visualReply = await analyzeImageWithLocalModel(imageUri, question, visualId, true);
  const visualEvidence = parseVisualEvidence(visualReply);
  // The next completion releases the VLM before loading the LLM.
  const answer = await answerWithLocalModel(question, context, history, textId, profile,
    { cameraEvidence: JSON.stringify(visualEvidence) });
  return { answer, visualEvidence, visualReply };
}
