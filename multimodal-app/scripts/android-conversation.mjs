import { readFileSync } from 'node:fs';

const modeLabel = /^(?:Offline saved memories|Offline · .+|Online conversation)$/;
const localModelLabel = /^Offline · .+$/;
const replyId = /^(?:[^:]+:id\/)?archangel-assistant-reply-1-([a-z-]+)$/;
const up = { direction: 'up' };
const down = { direction: 'down' };

export function readConversationCases(path) {
  const manifest = JSON.parse(readFileSync(path, 'utf8').replace(/^\ufeff/, ''));
  if (!Array.isArray(manifest) || !manifest.length) {
    throw new Error('Conversation manifest must contain one or more cases.');
  }
  const ids = new Set();
  return manifest.map((entry) => {
    const { id, request, expectedPattern, expectedBackend } = entry ?? {};
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) {
      throw new Error('Conversation cases need unique nonempty IDs.');
    }
    ids.add(id);
    if (typeof request !== 'string' || !request.trim()) {
      throw new Error(`Conversation case ${id} needs a nonempty request.`);
    }
    if (expectedBackend !== undefined && !['offline', 'local-model'].includes(expectedBackend)) {
      throw new Error(`Conversation case ${id} has an unsupported expectedBackend.`);
    }
    if (expectedPattern !== undefined && (typeof expectedPattern !== 'string' || !expectedPattern.trim())) {
      throw new Error(`Conversation case ${id} has an invalid expectedPattern.`);
    }
    return { id, request, expected: expectedPattern && new RegExp(expectedPattern, 'i'), expectedBackend };
  });
}

function nodeText({ attrs }) {
  return attrs.text || attrs['content-desc'] || '';
}

function findFirstReply(nodes) {
  return nodes.find(({ attrs, bounds: [left, top, right, bottom] }) =>
    attrs['visible-to-user'] !== 'false' && right > left && bottom > top &&
    replyId.test(attrs['resource-id']) && (attrs.text || attrs['content-desc']));
}

export async function askTypedConversation(android, { request, expected, expectedBackend }, timeout = 180_000) {
  let mode = nodeText(await android.see(modeLabel, up));
  if (mode === 'Online conversation') {
    return { status: 'blocked', detail: 'Conversation replay requires offline mode.', request, mode };
  }
  if (expectedBackend === 'local-model' && !localModelLabel.test(mode)) {
    try {
      mode = nodeText(await android.see(localModelLabel, { ...up, timeout: 20_000 }));
    } catch {
      return { status: 'blocked', detail: 'The local conversation model is not ready.', request, mode };
    }
  }
  await android.tap('Pause automatic listening', down);
  await android.enter('Type a reply', request, up);
  const responseStarted = performance.now();
  await android.tap('Send typed reply', down);
  const result = await android.locate(findFirstReply, 'the Archangel debug reply', { ...up, timeout });
  const reply = nodeText(result);
  const backend = result.attrs['resource-id'].match(replyId)?.[1];
  const observed = { detail: reply, request, mode, backend, responseUiMs: Math.round(performance.now() - responseStarted) };
  if (backend === 'model-error' || (expectedBackend && backend !== expectedBackend)) {
    return { ...observed, status: 'failed', expectedBackend,
      failure: backend === 'model-error' ? 'The local model failed.' : 'The reply came from a different backend.' };
  }
  if (expected && !expected.test(reply)) {
    return { ...observed, status: 'failed', expectedPattern: expected.source,
      failure: 'The reply did not match the expected pattern.' };
  }
  return { ...observed, status: expected || expectedBackend ? 'passed' : 'observed' };
}

export async function runConversations(android, cases, check) {
  for (const config of cases) {
    await check(`Conversation ${config.id}`, async () => {
      await android.launch();
      await android.tap('Talk to Archangel', down);
      return askTypedConversation(android, config);
    });
  }
}
