import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = resolve(process.argv[2] || resolve(appRoot, 'apk_builds/build-manifest.json'));
const { experimentVariants, requiredLocalModelIds } = await import(pathToFileURL(resolve(appRoot, 'lib/experimentCatalog.ts')).href);
const { localModels } = await import(pathToFileURL(resolve(appRoot, 'lib/modelCatalog.ts')).href);

const checklist = [
  'Install this APK beside the other builds and select the same age range, explanation detail, vocabulary, speaking pace, and speech engines.',
  'In Test Lab, use the same scenario IDs and target-present/target-absent scenes across builds.',
  'Record transcript errors separately from answer errors and rate correctness, grounding, clarity, next step, and uncertainty.',
  'Export JSONL and CSV; compare matched scenarios, latency percentiles, memory, storage, network use, and failures.',
];
const limits = {
  BASE: 'Model selection is flexible, so hold the chosen model pair constant when comparing other builds.',
  B0: 'The fixed detector recognizes predefined object classes; it cannot identify a Stanley brand or a specific personal cup.',
  L1: 'Text reasoning uses saved records only; it has no camera input. Thinking mode adds latency.',
  L2: 'Text reasoning uses saved records only; it has no camera input. The larger model may be slow on an 8 GB phone.',
  L3: 'Text reasoning uses saved records only; it has no camera input. Tool use is tested separately.',
  V1: 'A visual description is not a verified object identity or exact location.',
  V2: 'A visual description is not a verified object identity or exact location.',
  V3: 'Qwen3.5 vision runtime compatibility and memory use are unverified on the target phone.',
  V4: 'Stretch build for a 12 GB phone; 8 GB performance and stability are unverified.',
  C1: 'Visual evidence and text reasoning run sequentially; an image description remains uncertain.',
  A1: 'The agent has read-only tools and requests camera capture from the user; it cannot save or navigate autonomously.',
  A2: 'The verifier adds another model pass; benefit and latency cost await phone trials.',
  O1: 'Requires a private HTTPS proxy and either an OpenAI account or a PC running Ollama.',
  S1: 'Raw Depth needs device support and good tracking; the map is a reference, not a safe route.',
  D1: 'Saved-photo similarity threshold is a pilot value; visually similar objects may produce false matches.',
};

const parsed = JSON.parse(await readFile(manifestPath, 'utf8'));
const entries = Array.isArray(parsed) ? parsed : [parsed];
for (const entry of entries) {
  const variant = experimentVariants[entry.variant];
  if (!variant) throw new Error(`Unknown variant in ${manifestPath}: ${entry.variant}`);
  const fixedModelIds = entry.variant === 'BASE' ? [] : requiredLocalModelIds(variant, {
    conversation: variant.conversationModel, camera: variant.cameraModel,
  });
  const modelFiles = fixedModelIds.flatMap((modelId) => localModels[modelId].files.map((file) => ({
    modelId, name: file.name, bytes: file.bytes, url: file.url, sha256: file.sha256,
  })));
  entry.name = variant.name;
  entry.architecture = variant.architecture;
  entry.hypothesis = variant.hypothesis;
  entry.minAdvisedRamGb = variant.minRamGb;
  entry.requiredModelFiles = modelFiles;
  entry.requiredModelDownloadBytes = modelFiles.reduce((sum, file) => sum + file.bytes, 0);
  entry.selectableModelIds = entry.variant === 'BASE' ? Object.keys(localModels) : fixedModelIds;
  entry.selectableModelFiles = entry.variant === 'BASE'
    ? Object.entries(localModels).flatMap(([modelId, spec]) => spec.files.map((file) => ({
      modelId, name: file.name, bytes: file.bytes, url: file.url, sha256: file.sha256,
    }))) : modelFiles;
  entry.defaultModelDownloadBytes = entry.variant === 'BASE'
    ? localModels.qwen3.files.reduce((sum, file) => sum + file.bytes, 0) : entry.requiredModelDownloadBytes;
  entry.optionalSpeechDownloads = [
    { engine: 'Whisper offline STT', approxBytes: 43_550_000 },
    { engine: 'Sherpa ONNX Piper voice', approxArchiveBytes: 67_220_000 },
  ];
  entry.knownLimits = limits[entry.variant];
  entry.testChecklist = checklist;
  entry.exportFormatVersion = 3;
  entry.phoneValidated = false;
}
await writeFile(manifestPath, `${JSON.stringify(entries, null, 2)}\n`);
console.log(`Enriched ${entries.length} signed APK manifest entries: ${manifestPath}`);
