import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

for (const model of [
  { name: 'EfficientDet Lite0', file: 'efficientdet_lite0.tflite', bytes: 4602795,
    sha256: '0720bf247bd76e6594ea28fa9c6f7c5242be774818997dbbeffc4da460c723bb' },
  { name: 'MobileNet V3 Small', file: 'mobilenet_v3_small.tflite', bytes: 4117670,
    sha256: 'bbbb4c51a55a53905af1daec995ca1aae355046f8839bb8c9f5ce9271394bc40' },
]) {
  const path = fileURLToPath(new URL(`../android/app/src/main/assets/${model.file}`, import.meta.url));
  const bytes = readFileSync(path);
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== model.sha256 || bytes.length !== model.bytes) {
    throw new Error(`${model.name} has unexpected size or SHA-256: ${bytes.length} bytes, ${actual}`);
  }
  process.stdout.write(`Bundled ${model.name} verified (${bytes.length} bytes).\n`);
}
