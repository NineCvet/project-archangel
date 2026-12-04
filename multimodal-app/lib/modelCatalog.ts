export type LocalModelId = 'qwen3' | 'qwen17' | 'smollm17' | 'smol256' | 'smol500' | 'qwen35_08' | 'qwen35_2b';
export type VisualModelId = 'detector' | 'smol256' | 'smol500' | 'qwen35_08' | 'qwen35_2b';
export type ModelFile = { name: string; bytes: number; url: string; sha256?: string };
export type ModelSpec = { name: string; kind: 'llm' | 'vlm'; description: string; files: ModelFile[];
  minRamGb: number; experimental?: boolean };
const hf = (repo: string, file: string, revision = 'main') =>
  `https://huggingface.co/${repo}/resolve/${revision}/${file}?download=true`;

// Exact LFS sizes and SHA-256 values are retained in this manifest for reproducible trials.
export const localModels: Record<LocalModelId, ModelSpec> = {
  qwen3: { name: 'Qwen3 0.6B', kind: 'llm', description: 'Small text conversation · 397 MB', minRamGb: 6,
    files: [{ name: 'Qwen3-0.6B-Q4_K_M.gguf', bytes: 396705472,
      sha256: 'ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a',
      url: hf('unsloth/Qwen3-0.6B-GGUF', 'Qwen3-0.6B-Q4_K_M.gguf',
        'f2d6f9ca53a254cc379437c49e4b2eb447f779df') }] },
  qwen17: { name: 'Qwen3 1.7B', kind: 'llm', description: 'Larger text conversation · 1.11 GB', minRamGb: 8,
    files: [{ name: 'Qwen3-1.7B-Q4_K_M.gguf', bytes: 1107409472,
      sha256: 'b139949c5bd74937ad8ed8c8cf3d9ffb1e99c866c823204dc42c0d91fa181897',
      url: hf('unsloth/Qwen3-1.7B-GGUF', 'Qwen3-1.7B-Q4_K_M.gguf',
        'bd59ef4c1c7af8b7ade0d473f3ab0d48b9f1d338') }] },
  smollm17: { name: 'SmolLM2 1.7B', kind: 'llm', description: 'Alternative text model · 1.06 GB', minRamGb: 8,
    files: [{ name: 'SmolLM2-1.7B-Instruct-Q4_K_M.gguf', bytes: 1055609344,
      sha256: '5ac93b9ab47d7b3069282f1cef65e1534e68b2c97d1ec129288bc792fa33ec5c',
      url: hf('backpack-run/SmolLM2-1.7B-Instruct-GGUF', 'SmolLM2-1.7B-Instruct-Q4_K_M.gguf',
        '4dfc1ddad07b23f1993f204c645a61874b927efb') }] },
  smol256: { name: 'SmolVLM2 256M', kind: 'vlm', description: 'Small visual model · 235 MB', minRamGb: 6,
    files: [
      { name: 'SmolVLM2-256M-Video-Instruct-Q4_K_M.gguf', bytes: 131234176,
        sha256: '1d86050bd8ef9b4404ba682dcbf0f37a3144070c32e8825402c0b99a8e89f48e',
        url: hf('ggml-org/SmolVLM2-256M-Video-Instruct-GGUF', 'SmolVLM2-256M-Video-Instruct-Q4_K_M.gguf',
          '2fd73d28c10a108a723cbf6f348114977cd488c1') },
      { name: 'mmproj-SmolVLM2-256M-Video-Instruct-Q8_0.gguf', bytes: 103771616,
        sha256: '05d5751132244a6ebd64cba9b34898c0d874b2cb78159d758e1d4da3aad91581',
        url: hf('ggml-org/SmolVLM2-256M-Video-Instruct-GGUF', 'mmproj-SmolVLM2-256M-Video-Instruct-Q8_0.gguf',
          '2fd73d28c10a108a723cbf6f348114977cd488c1') },
    ] },
  smol500: { name: 'SmolVLM2 500M', kind: 'vlm', description: 'Larger visual model · 546 MB', minRamGb: 8,
    files: [
      { name: 'SmolVLM2-500M-Video-Instruct-Q8_0.gguf', bytes: 436808704,
        sha256: '6f67b8036b2469fcd71728702720c6b51aebd759b78137a8120733b4d66438bc',
        url: hf('ggml-org/SmolVLM2-500M-Video-Instruct-GGUF', 'SmolVLM2-500M-Video-Instruct-Q8_0.gguf',
          'ccd7aae53bcb1997355c2f094959e72b3642ce17') },
      { name: 'mmproj-SmolVLM2-500M-Video-Instruct-Q8_0.gguf', bytes: 108785184,
        sha256: '921dc7e259f308e5b027111fa185efcbf33db13f6e35749ddf7f5cdb60ef520b',
        url: hf('ggml-org/SmolVLM2-500M-Video-Instruct-GGUF', 'mmproj-SmolVLM2-500M-Video-Instruct-Q8_0.gguf',
          'ccd7aae53bcb1997355c2f094959e72b3642ce17') },
    ] },
  qwen35_08: { name: 'Qwen3.5 0.8B vision', kind: 'vlm', description: 'Unified image and text · 738 MB · experimental',
    minRamGb: 8, experimental: true, files: [
      { name: 'Qwen3.5-0.8B-Q4_K_M.gguf', bytes: 532517120,
        sha256: 'bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517',
        url: hf('unsloth/Qwen3.5-0.8B-GGUF', 'Qwen3.5-0.8B-Q4_K_M.gguf',
          '6ab461498e2023f6e3c1baea90a8f0fe38ab64d0') },
      { name: 'mmproj-F16.gguf', bytes: 204987232,
        sha256: '56e4c6cfe73b0c82e3e82bc518d7591997e61d81f723fc41a586f4fa69ea2453',
        url: hf('unsloth/Qwen3.5-0.8B-GGUF', 'mmproj-F16.gguf',
          '6ab461498e2023f6e3c1baea90a8f0fe38ab64d0') },
    ] },
  qwen35_2b: { name: 'Qwen3.5 2B vision', kind: 'vlm', description: 'Large unified model · 1.95 GB · experimental',
    minRamGb: 12, experimental: true, files: [
      { name: 'Qwen3.5-2B-Q4_K_M.gguf', bytes: 1280835840,
        sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
        url: hf('unsloth/Qwen3.5-2B-GGUF', 'Qwen3.5-2B-Q4_K_M.gguf',
          'f6d5376be1edb4d416d56da11e5397a961aca8ae') },
      { name: 'mmproj-F16.gguf', bytes: 668227264,
        sha256: '7035e9cb8d7c6a9681d07eef9a364783e86ea4cd73faab2eabb4f43a101830c7',
        url: hf('unsloth/Qwen3.5-2B-GGUF', 'mmproj-F16.gguf',
          'f6d5376be1edb4d416d56da11e5397a961aca8ae') },
    ] },
};
