import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const version = '0.12.9';
const sourcePath = 'cpp/jsi/RNLlamaJSI.cpp';
const modelDetailsStart = '    static jsi::Object createModelDetails(';
const modelDetailsEnd = '    static std::vector<lm_ggml_backend_dev_t> buildDeviceOverrides(';

// Keep models without an override on the library's original validation path.
export function patchLlamaJsi(source) {
  const start = source.indexOf(modelDetailsStart);
  const end = source.indexOf(modelDetailsEnd, start + modelDetailsStart.length);
  if (start < 0 || end < 0) throw new Error('Could not locate createModelDetails in llama.rn.');

  const section = source.slice(start, end);
  const newline = section.includes('\r\n') ? '\r\n' : '\n';
  const replacements = [
    [
      '        bool llamaChat = ctx->validateModelChatTemplate(false, nullptr);',
      [
        '        const bool usesOverride = !ctx->params.chat_template.empty();',
        '        bool llamaChat = usesOverride ? common_chat_verify_template(ctx->params.chat_template, false) : ctx->validateModelChatTemplate(false, nullptr);',
      ].join(newline),
    ],
    [
      '        bool jinjaDefault = ctx->validateModelChatTemplate(true, nullptr);',
      '        bool jinjaDefault = usesOverride ? static_cast<bool>(ctx->templates) : ctx->validateModelChatTemplate(true, nullptr);',
    ],
    [
      '        bool toolUseSupported = ctx->validateModelChatTemplate(true, "tool_use");',
      '        bool toolUseSupported = !usesOverride && ctx->validateModelChatTemplate(true, "tool_use");',
    ],
  ];
  const count = (line) => section.split(line).length - 1;
  if (replacements.every(([before, after]) => count(before) === 0 && count(after) === 1)) return source;
  if (!replacements.every(([before, after]) => count(before) === 1 && count(after) === 0)) {
    throw new Error('llama.rn createModelDetails differs from the expected source.');
  }

  const patched = replacements.reduce((text, [before, after]) => text.replace(before, after), section);
  return source.slice(0, start) + patched + source.slice(end);
}

function main() {
  const packageRoot = new URL('../node_modules/llama.rn/', import.meta.url);
  const installed = JSON.parse(readFileSync(new URL('package.json', packageRoot), 'utf8'));
  if (installed.name !== 'llama.rn' || installed.version !== version) {
    throw new Error(`Review the llama.rn patch for ${installed.name}@${installed.version}. It targets llama.rn@${version}.`);
  }

  const path = fileURLToPath(new URL(sourcePath, packageRoot));
  const source = readFileSync(path, 'utf8');
  const patched = patchLlamaJsi(source);
  if (patched === source) return;

  const temporary = resolve(dirname(path), `.archangel-rnllama-patch-${process.pid}.tmp`);
  try {
    writeFileSync(temporary, patched, { flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
  console.log(`Applied the chat template metadata patch to llama.rn@${version}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
