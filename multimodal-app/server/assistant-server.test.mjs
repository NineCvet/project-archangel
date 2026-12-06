import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAssistantServer } from './assistant-server.mjs';

const ACCESS_CODE = 'test-access-code-123456';

function wav(seconds = 1) {
  const samples = 16000 * seconds;
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40);
  return bytes;
}

async function withServer(fetchImpl, run, envExtra = {}) {
  const upstream = [];
  const logs = [];
  const server = createAssistantServer({
    env: { ARCHANGEL_ACCESS_CODE: ACCESS_CODE, OPENAI_API_KEY: 'server-only-test-key', ...envExtra },
    fetchImpl: async (url, options) => { upstream.push({ url, options }); return fetchImpl(url, options); },
    log: (entry) => logs.push(entry),
  });
  await run(server, upstream, logs);
}

async function post(server, route, body, code = ACCESS_CODE) {
  return new Promise((resolve) => {
    const request = { method: 'POST', url: route,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${code}` },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); } };
    const response = { status: 200,
      writeHead(status) { this.status = status; },
      end(data) { resolve({ status: this.status, body: JSON.parse(data) }); } };
    server.emit('request', request, response);
  });
}

test('rejects unauthenticated and non-allowlisted model requests before any upstream call', async () => {
  await withServer(async () => { throw new Error('unexpected upstream'); }, async (server, upstream) => {
    assert.equal((await post(server, '/assistant', { message: 'Find my cup' }, 'wrong')).status, 401);
    assert.equal((await post(server, '/assistant', { message: 'Find my cup', model: 'arbitrary-model' })).status, 400);
    assert.equal((await post(server, '/assistant', { message: 'Find my cup', ageBand: 'child' })).status, 403);
    assert.equal(upstream.length, 0);
  });
});

test('sends one selected image with store false, bounded context, and usage-only logs', async () => {
  const imageBase64 = Buffer.from('example jpeg data').toString('base64');
  await withServer(async () => ({ ok: true, json: async () => ({ output_text: 'I see a cup on the left, but cannot confirm its owner.',
    usage: { input_tokens: 500, output_tokens: 100,
      input_tokens_details: { cached_tokens: 200, cache_write_tokens: 100 },
      output_tokens_details: { reasoning_tokens: 20 } } }) }), async (server, upstream, logs) => {
    const result = await post(server, '/vision', { question: 'Find Stanley Cup', imageBase64,
      model: 'gpt-6.1-terra', ageBand: 'adult', detail: 'simple', context: { items: [{ name: 'Stanley Cup' }] } });
    assert.equal(result.status, 200);
    assert.match(result.body.reply, /cup on the left/);
    assert.equal(result.body.usage.inputTokens, 500);
    assert.equal(result.body.usage.cachedInputTokens, 200);
    assert.equal(result.body.usage.cacheWriteTokens, 100);
    assert.equal(result.body.usage.reasoningTokens, 20);
    assert.equal(result.body.usage.estimatedCostUsd, 0.000835);
    const payload = JSON.parse(upstream[0].options.body);
    assert.equal(payload.store, false);
    assert.equal(payload.model, 'gpt-6.1-terra');
    assert.equal(payload.input.at(-1).content[1].type, 'input_image');
    assert.ok(payload.input.at(-1).content[1].image_url.includes(imageBase64));
    assert.ok(!logs.join('').includes(imageBase64));
    assert.ok(!logs.join('').includes('Stanley Cup'));
  });
});

test('supports local Ollama text and vision without an OpenAI key', async () => {
  await withServer(async () => ({ ok: true, json: async () => ({ message: { content: 'A cup is visible.' },
    prompt_eval_count: 40, eval_count: 8 }) }), async (server, upstream) => {
    const result = await post(server, '/vision', { question: 'What is visible?', model: 'ollama',
      imageBase64: Buffer.from('jpeg').toString('base64') });
    assert.equal(result.status, 200);
    assert.equal(result.body.usage.provider, 'ollama');
    assert.equal(result.body.usage.estimatedCostUsd, 0);
    assert.ok(upstream[0].url.endsWith('/api/chat'));
    const payload = JSON.parse(upstream[0].options.body);
    assert.equal(payload.stream, false);
    assert.equal(payload.messages.at(-1).images.length, 1);
  }, { OPENAI_API_KEY: '' });
});

test('transcription forwards local item keywords without logging speech', async () => {
  await withServer(async () => ({ ok: true, json: async () => ({ text: 'Where is my Stanley Cup?' }) }),
    async (server, upstream, logs) => {
      const result = await post(server, '/transcribe', { audioBase64: wav().toString('base64'),
        mimeType: 'audio/wav', keywords: ['Stanley Cup'] });
      assert.equal(result.status, 200);
      assert.equal(result.body.text, 'Where is my Stanley Cup?');
      assert.equal(result.body.usage.audioSeconds, 1);
      assert.equal(result.body.usage.estimatedCostUsd, 0.000075);
      assert.ok(upstream[0].url.endsWith('/audio/transcriptions'));
      assert.equal(upstream[0].options.body.get('model'), 'gpt-transcribe');
      assert.deepEqual(upstream[0].options.body.getAll('keywords[]'), ['Stanley Cup']);
      assert.ok(!logs.join('').includes('Stanley Cup'));
    });
});

test('transcription enforces the server spending gate before upstream use', async () => {
  await withServer(async () => { throw new Error('unexpected upstream'); }, async (server, upstream) => {
    const result = await post(server, '/transcribe', { audioBase64: wav().toString('base64'),
      mimeType: 'audio/wav' });
    assert.equal(result.status, 429);
    assert.equal(upstream.length, 0);
  }, { ARCHANGEL_DAILY_USD_CAP: '0.00001' });
});
