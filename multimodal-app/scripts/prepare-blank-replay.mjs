import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

function pngChunk(type, data) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 'ascii');
  data.copy(chunk, 8);

  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, chunk.length - 4);
  return chunk;
}

export function createBlankScene() {
  const width = 640;
  const height = 480;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;

  const row = Buffer.alloc(1 + width * 4);
  row.fill(Buffer.from([180, 180, 180, 255]), 1);
  const pixels = Buffer.alloc(row.length * height, row);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(pixels)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = new URL('../.expo/blank-scene-replay/', import.meta.url);
  mkdirSync(output, { recursive: true });
  writeFileSync(new URL('blank-scene.png', output), createBlankScene());
  copyFileSync(new URL('../__tests__/fixtures/blank-scene-replay.json', import.meta.url), new URL('cases.json', output));
  console.log('.expo/blank-scene-replay/cases.json');
}
