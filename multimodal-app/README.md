# Archangel Android app

This Expo and React Native app provides spoken and typed item search, saved item and room records, and experimental camera and conversation models.

## Run locally

From this directory, install dependencies, run checks, and install a development build on an emulator or connected Android device.

```sh
npm ci
npm run check
npx expo run:android --device
```

The development build includes the custom Android modules for vision, AR, and speech. Use `npm start` to reconnect an installed development build to Metro for JavaScript and TypeScript development. Rebuild after native or Android configuration changes.

| Command | What it checks |
| --- | --- |
| `npm run check` | Lint, TypeScript, Jest, Node tests, and checksums for bundled models |
| `npm run lint` and `npm run typecheck` | Lint and TypeScript individually |
| `npm run android:check` | Native Android debug build on Windows with a JDK and Android SDK |
| `npm run test:pilot` | Automated pilot fixtures |
| `npm run test:apks` | Packaged experiment APKs |

## Choose a build

The main Archangel app lets you choose from its on-device model and speech options. Experiment APKs set a particular architecture and can be installed alongside one another. Each keeps its own model downloads and app data. B0 ships with the EfficientDet-Lite0 COCO detector and runs without a language or vision-language model download.

| Build | Main purpose |
| --- | --- |
| B0 | Fast category detection and saved-record lookup |
| L1, L2, L3 | Text conversation with Qwen3 0.6B, Qwen3 1.7B, or SmolLM2 1.7B, using the same camera detector as B0 |
| V1, V2 | Camera analysis with SmolVLM2 256M or 500M |
| V3, V4 | One Qwen3.5 model for camera and conversation, at 0.8B or 2B |
| C1, A1, A2 | Hand visual observations to a text model, with read-only tool use in A1 and added verification in A2 |
| D1 | Look for a named item using a saved photo and an optional selected mark |
| S1 | Capture approximate room geometry with ARCore |
| O1 | Compare a private online backend |

The text downloads for L1 and L2 are about 397 MB and 1.11 GB. V1 and V2 download about 235 MB and 546 MB including the image projector. These are disk sizes. See exact file sizes, checksums, and recommended device memory in the [model catalog](lib/modelCatalog.ts).

Smaller models use less storage and may load or respond faster on a constrained device. Larger models can have more capacity to follow complex instructions or describe scenes, with potential costs in memory and latency. Input quality, model family, and quantization also affect the result. V1 and V2 differ in both parameter count and weight quantization. The December photo replay tested V1 on a sample and measured the shared B0/L1 camera detector. The larger models still need matched runs on these photos. [Photo replay results](../README.md#photo-replay-results) · [Experiment plan](../EXPERIMENT_PLAN.md)

The two bundled TFLite models come from MediaPipe and are published under Apache 2.0. The model check verifies their size and SHA-256. [EfficientDet-Lite0](https://huggingface.co/litert-community/MediaPipe-ObjectDetector-EfficientDet-Lite0) · [MobileNet V3 Small](https://huggingface.co/litert-community/MediaPipe-ImageEmbedder-MobileNet-V3-Small)

### Build experiment APKs

On the configured Windows build PC, run from this directory.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-variants.ps1 -OutputBatch my-local-build
```

The script builds and signs the APKs and validates their package IDs, versions, labels, and signatures. In this example, it writes `apk_builds/my-local-build/build-manifest.json` with checksums and model download details. The test installers use the debug key. General distribution requires a production signing key.

## How the app is organized

| Path | What it owns |
| --- | --- |
| [`app/assistant.tsx`](app/assistant.tsx) | Voice and text conversation backed by saved records |
| [`app/find.tsx`](app/find.tsx) and [`app/detect.tsx`](app/detect.tsx) | Item requests, camera search, and confirmation |
| [`app/test-lab.tsx`](app/test-lab.tsx) | Guided trials, quality ratings, timing, and JSONL/CSV export |
| [`lib/database.ts`](lib/database.ts) and [`lib/fileStorage.ts`](lib/fileStorage.ts) | SQLite migrations, saved records, and files in app storage |
| [`lib/localLlm.ts`](lib/localLlm.ts), [`lib/vision.ts`](lib/vision.ts), and [`lib/photoMatch.ts`](lib/photoMatch.ts) | Local inference, object detection, and saved-photo matching |
| [`lib/roomScan.ts`](lib/roomScan.ts) and [Android code](android/app/src/main/java/com/multimodalapp) | ARCore capability checks, native scanner, and photo fallback |

Local generative inference runs on CPU and keeps one model context loaded at a time. In D1, the Android matcher checks candidate image crops against a saved reference and may ask the user to confirm the match. With a selected mark, bring that area into view. After confirmation the app can track briefly and report the last observed spot. Follow the [mark and tracking test](../TESTING_GUIDE.md#test-d1-mark-confirmation-and-tracking).

Settings offers per-profile controls for age range, explanation detail, vocabulary, and speaking pace. Speech options include Android services, local Whisper recognition, and local Piper text-to-speech. Optional server-backed requests can use a self-hosted model or OpenAI. Child profiles use offline mode. Keep service credentials on the private server. See the [server README](server/README.md) for setup.

## Verify on Android

1. Save a room and item, restart the app, and check both records persist. Update the same item and delete it again to check that any saved photo is removed.
2. Try an item search with a clear target, a partly hidden target, and a lookalike. Confirm or reject suggestions and compare the camera result with the saved location hint.
3. Deny camera and microphone permissions in turn and try the recovery options. Check local speech in airplane mode and correct a mistaken transcript.
4. Try the room scan and photo fallback. Check that each result is labeled as an estimate or a photo reference.
5. Background the app during guided scanning and verify that it stops. Clear local data and verify that rooms, items, scans, and photos are removed.
6. Repeat the primary flows with TalkBack and large text. Use Test Lab to record detection errors, timing, and accessibility issues.

For replay commands, fixtures, and evidence exports, see the [testing guide](../TESTING_GUIDE.md).
