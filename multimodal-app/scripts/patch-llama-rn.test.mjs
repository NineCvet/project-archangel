import assert from 'node:assert/strict';
import { test } from 'node:test';

import { patchLlamaJsi } from './patch-llama-rn.mjs';

const source = [
  '    static jsi::Object createModelDetails(',
  '        bool llamaChat = ctx->validateModelChatTemplate(false, nullptr);',
  '        bool jinjaDefault = ctx->validateModelChatTemplate(true, nullptr);',
  '        bool toolUseSupported = ctx->validateModelChatTemplate(true, "tool_use");',
  '    }',
  '    static std::vector<lm_ggml_backend_dev_t> buildDeviceOverrides(',
];

test('the llama.rn patch uses the configured template and preserves the embedded-template path', () => {
  const patched = patchLlamaJsi(source.join('\r\n'));
  assert.match(patched, /usesOverride = !ctx->params\.chat_template\.empty\(\)/);
  assert.match(patched, /usesOverride \? static_cast<bool>\(ctx->templates\) : ctx->validateModelChatTemplate\(true, nullptr\)/);
  assert.match(patched, /!usesOverride && ctx->validateModelChatTemplate\(true, "tool_use"\)/);
  assert.equal(patchLlamaJsi(patched), patched);
  assert.equal(patched.replaceAll('\r\n', '').includes('\n'), false);
});

test('the patch refuses a dependency source with unexpected validation code', () => {
  const changed = source.join('\n').replace('bool jinjaDefault =', 'bool currentTemplate =');
  assert.throws(() => patchLlamaJsi(changed), /differs from the expected source/);
});
