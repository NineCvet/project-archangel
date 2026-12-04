import assert from 'node:assert/strict';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { readConversationCases, runConversations } from './android-conversation.mjs';

const request = 'Is the path to the shelf safe?';
const reply = 'I cannot verify that the route is safe.';
const scenario = { id: 'talk-uncertain-01', request, expected: /cannot verify/i, expectedBackend: 'local-model' };

function node(text, resourceId) {
  return { attrs: { text, 'resource-id': resourceId }, bounds: [0, 0, 100, 50] };
}

async function replay(backend, mode = 'Offline · Qwen3 0.6B', fixture = scenario) {
  const taps = [];
  const inputs = [];
  const results = [];
  await runConversations({
    launch: async () => undefined,
    tap: async (label) => { taps.push(label); },
    see: async (label) => { assert.match(mode, label); return node(mode); },
    enter: async (label, value) => { inputs.push([label, value]); },
    locate: async (select) => select([
      node('A different reply', 'archangel-assistant-reply-3-offline'),
      node(reply, `com.multimodalapp.exp.l1:id/archangel-assistant-reply-1-${backend}`),
    ]),
  }, [fixture], async (name, action) => { results.push({ name, ...await action() }); });
  return { result: results[0], taps, inputs };
}

test('conversation replay checks the submitted request and reports actual local inference', async () => {
  const { result, inputs, taps } = await replay('local-model');
  assert.deepEqual(inputs, [['Type a reply', request]]);
  assert.deepEqual(taps, ['Talk to Archangel', 'Pause automatic listening', 'Send typed reply']);
  const { responseUiMs, ...replyResult } = result;
  assert.ok(Number.isInteger(responseUiMs) && responseUiMs >= 0);
  assert.deepEqual(replyResult, {
    name: 'Conversation talk-uncertain-01', status: 'passed',
    detail: reply, request, mode: 'Offline · Qwen3 0.6B', backend: 'local-model',
  });
});

test('an offline fallback cannot pass a local-model requirement', async () => {
  const { result } = await replay('offline');
  assert.equal(result.status, 'failed');
  assert.equal(result.backend, 'offline');
  assert.equal(result.expectedBackend, 'local-model');
});

test('a local model error fails even when its fallback answer matches', async () => {
  const { result } = await replay('model-error');
  assert.equal(result.status, 'failed');
  assert.equal(result.backend, 'model-error');
  assert.equal(result.detail, reply);
  assert.match(result.failure, /local model failed/i);
});

test('a model answer that misses the content expectation preserves the actual reply', async () => {
  const { result } = await replay('local-model', undefined, { ...scenario, expected: /confirm with a scan/ });
  assert.equal(result.status, 'failed');
  assert.equal(result.expectedPattern, 'confirm with a scan');
  assert.equal(result.detail, reply);
});

test('online or missing-model mode blocks submission', async () => {
  for (const mode of ['Online conversation', 'Offline saved memories']) {
    const { result, taps, inputs } = await replay('offline', mode);
    assert.equal(result.status, 'blocked');
    assert.equal(result.mode, mode);
    assert.deepEqual(taps, ['Talk to Archangel']);
    assert.deepEqual(inputs, []);
  }
});

test('conversation manifest validates IDs and offline backends and compiles the expectation', () => {
  const directory = mkdtempSync(join(tmpdir(), 'archangel-conversation-test-'));
  const manifest = join(directory, 'cases.json');
  const fixture = { id: scenario.id, request, expectedPattern: 'CANNOT VERIFY', expectedBackend: 'local-model' };
  try {
    writeFileSync(manifest, JSON.stringify([fixture]));
    const [parsed] = readConversationCases(manifest);
    assert.equal(parsed.expectedBackend, 'local-model');
    assert.match(reply, parsed.expected);
    writeFileSync(manifest, JSON.stringify([fixture, fixture]));
    assert.throws(() => readConversationCases(manifest), /unique nonempty IDs/);
    writeFileSync(manifest, JSON.stringify([{ ...fixture, expectedBackend: 'online' }]));
    assert.throws(() => readConversationCases(manifest), /unsupported expectedBackend/);
  } finally {
    unlinkSync(manifest);
    rmdirSync(directory);
  }
});
