# Archangel experiment test guide

The APKs in `multimodal-app/apk_builds` install side by side. Their names include the build ID. `build-manifest.json` lists the package ID, byte size, SHA-256, required model files, and experiment limits for every signed APK. Test Lab exports use schema version 3. The APKs use a test signing key. Manual phone trials can run offline in Test Lab, with logs exported afterward. Use the [live Redmi pilot](PILOT_SCENARIOS.md) for the first 10 item scenes and 5 conversations.

The [QA results](QA_RESULTS.md) link the original room replay, the before-and-after fix results, and the proposed held-out evaluation.

## Run the automated checks

Run these commands from `multimodal-app`.

```powershell
npm run check
npm run test:pilot
npm run test:apks
npm run test:android -- --probe
npm run test:android -- --dedicated --apk apk_builds/Archangel-1.1.1-B0-arm64-test.apk --json
```

`check` includes the original Stanley Cup simulation, and `test:pilot` runs that simulation on its own. Its visual cases simulate detections and test Archangel's guidance. Its conversation cases exercise the deterministic offline assistant. `test:apks` verifies the existing signed test builds on Windows. The Android smoke command uses ADB with an emulator or dedicated test device. It creates a room and item, restarts the app, changes the test app's microphone and camera permissions, and exercises Test Lab export. Use `--serial` to choose a target when more than one is connected and `--report <path>` to save results as the checks finish. The runner reports blocked checks when the Android target or an app prerequisite is unavailable.

Current Android builds extract native libraries during installation. The ARM64 B0 test APK built with this setting reached Home under Android 35 ARM translation. Keep this setting when rebuilding the signed test APKs and repeat storage measurements for any new build.

`npm ci` applies the pinned llama.rn chat-template support used by V1 and V2. If dependencies are already installed, run `npm run postinstall` before rebuilding the APK. A visual model replay on an emulator can take several minutes. Record hardware response times on the target phone.

## Start with three builds

1. Install **B0**, **L1**, and **V1**. B0 needs no local LLM/VLM download. On Wi-Fi, open **Settings** and download **Qwen3 0.6B** in L1 and **SmolVLM2 256M** in V1. Wait for **Ready**. Each APK stores its own items, rooms, photos, and models.
2. In all three apps, save the same physical bottle or thermos with a clear photo under the name **Stanley Bottle**, in **Bedroom** at **Desk**. Keep the same profile, voice, and speech settings. Use offline mode and type each request. The Redmi Note 12 Pro 4G has 8 GB RAM. Keep **V4** for a later 12 GB phone unless measured V3 memory results justify testing it.
3. Open **Test Lab** and choose **Find an item**. Enter `pilot-bottle-visible-01` for **Scenario ID** and `bottle` for **Target item or question**. Tap **Start trial → Open find an item** and type `bottle` in **Item to find**. On the signed 1.1.1 APKs, use that category for every visual trial. Use the saved name **Stanley Bottle** in conversation questions.
4. Scan once. Return to Test Lab and record whether the real Stanley was in view and whether the app offered a bottle candidate. Record a lookalike in Notes and judge factual accuracy from the exact reply. Save the result, then repeat that same case in the other APKs with the scene still in place. For conversations, copy the exact question into Test Lab and type it again in the conversation. Leave the transcript rating blank for typed questions. Use the [pilot tables](PILOT_SCENARIOS.md) for all items and questions.
5. Share the detailed JSONL from each build. Keep the raw exports and use copies with the `pilot-bottle-` IDs for the pilot and `main-bottle-` IDs for the main study. Run `node multimodal-app/scripts/analyze-trials.mjs <B0.jsonl> <L1.jsonl> <V1.jsonl>` from the project folder. The analyzer pairs cases by scenario ID, exact expected text, target presence, task, and settings. Review Notes for wrong-bottle candidates since a category hit alone cannot confirm the physical Stanley.

## Replay photos on Android

With an Android B0 development build connected to Metro and no active Test Lab trial, run these commands from `multimodal-app`.

```powershell
node scripts/prepare-blank-replay.mjs
node scripts/android-smoke.mjs --dedicated --package com.multimodalapp.exp.b0 --replay .expo/blank-scene-replay/cases.json
```

The first command generates a gray test image and copies its case manifest into the local `.expo` folder. The replay checks the detector's response to a missing cup and a scene with no visible objects. Add scene photos and expected responses to a separate replay manifest. The manifest is a JSON array with a unique `id` and a `file` relative to that manifest for each case. Set `mode` to `item` or `scene`, and provide a `request` for item cases. Set an `expectedPattern` to assert the response, or omit it to capture the app's response for review. D1 cases can supply a separate `reference` photo path. Local model builds require their configured model files in Settings.

Use a disposable test app because the smoke runner restarts it. Photo replay uses the app's local inference path with a staged file. A gallery photo does not measure live camera capture, microphone behavior, or room tracking.

For a development build, add `--metro http://10.0.2.2:8081` to launch the emulator against a Metro server on the PC. Use the port shown by Expo. On a test phone with ADB reverse, use the forwarded loopback URL.

### Keep image evidence

Save each Android report alongside its case manifest with `--report`. The report records the image filename relative to the manifest, its byte count and SHA-256, the expected result, the app's reply, and the observed build identity. If you reuse the same scene in several cases, each case identifies the exact image separately in the JSON.

Add `--screenshots .expo/replay/screens` to capture the Android result screen after each completed case. Each screenshot has its own SHA-256. The runner records time from case start to reading the result and time from tapping **Analyze test photo** to reading the result. The second measurement includes Android UI polling. Current development bundles also include backend timing and details in the JSON. B0 records detector classes, scores, and regions. D1 records the reference crop, the best candidate box, and cosine similarity. V1 records the visual question and cleaned model reply before the app adds any uncertainty wording.

Use the current runner and development bundle together for visual proof. The runner stages each image under a filename derived from its SHA-256. The saved-photo screen publishes its result for capture after the preview loads. If the preview fails to load, the runner records the reply and backend evidence with a failed visual check. Earlier screenshots can contain a cached preview even when the fixture hash and native result are correct.

```powershell
npm run test:evidence -- --output .expo/replay-evidence.html .expo/replay/replay-results.json
```

The HTML report embeds verified copies of the images and links each outcome to its scene and optional reference. Each embedded file must match the image hash recorded by the replay runner.

### Prepare a room video for replay

Use local FFmpeg and FFprobe on `PATH` or supply their executable paths with `--ffmpeg` and `--ffprobe`. The output directory needs a new name for each export.

```powershell
npm run prepare:video -- --input room.mp4 --out .expo/room-replay --count 6 --request "Find my Stanley Cup"
npm run test:android -- --dedicated --metro http://10.0.2.2:8081 --replay .expo/room-replay/cases.json --report .expo/room-replay/replay-results.json
npm run test:evidence -- --output .expo/room-evidence.html .expo/room-replay/replay-results.json
```

Use `--at 1.5 --at 4.2` to select specific timestamps. Use `--count` to sample throughout the video. The manifest includes the source video's SHA-256 and the timestamp of each decoded frame. Review the frames and add expected responses to grade a case. For D1, use a clear reference image and a different scene as the test input. ARCore geometry measurements still use a live scan on a supported device.

For a D1 diagnostic comparison, set `references` to up to three saved views in place of `reference`. An optional `oracleRegion` takes normalized `x`, `y`, `width`, and `height` values for a human-labeled visible target. The report records each proposed region and the score of the human-labeled crop separately. The labeled crop stays outside the search and match decision. Review proposal coverage, the winning region, false alerts on lookalikes, and timing as separate measures. Keep exact-reference and near-duplicate controls separate from held-out clips.

For a live comparison, give each physical item a distinct name in Memory. Save extra angles of the same object under that same name. Archangel compares up to three recent photos for that name in the saved-photo search.

For personal-object evaluation, label the exact target, visibility, visible position, and similar objects in each frame before reading the model results. Record both the requested timestamp and the first decoded frame at or after it. If a model needs smaller images, keep the source frame fingerprint and derived image fingerprint together. Grade target identity and location separately from generic object detection. A result marked `observed` means the app returned a reply. Use the input and reply together to judge whether it succeeded at the task. Near-duplicate frames from the same room sweep share visual content, so report fractions for the replay set and measured emulator latencies with their sample sizes.

### Score identity and visible marks

Use the D1 development bundle and an identity dataset like the [room example](multimodal-app/.android-sdk/archangel-test-user/room-identity/identity-suite.json). Each case has a unique ID and a normalized `oracleRegion`, plus `sessionId`, `recordingId`, `captureId`, `datasetSplit`, and `targetPresent`. Use the same capture ID for separately labeled target and lookalike regions in one scene. Set `oracleIdentity` to `target` or `lookalike` for a labeled region. Use `role: "control"` for exact-reference and near-duplicate cases and `role: "uncertain"` with `targetPresent: null` when the scene truth is unclear. Keep every capture from a session in the same split.

```powershell
node scripts/identity-eval.mjs prepare --dataset .expo/identity-suite.json --output .expo/identity-replay.json
node scripts/android-smoke.mjs --dedicated --metro http://10.0.2.2:8081 --replay .expo/identity-replay.json --report .expo/identity-android.json --screenshots .expo/identity-screens
node scripts/identity-eval.mjs analyze --dataset .expo/identity-suite.json --report .expo/identity-android.json --output .expo/identity-results.json
```

Select the D1 Metro bundle before running those commands. The analyzer checks the scene, reference, and diagnostic region against the dataset. It counts app alerts once per capture, scores the chosen location against the target, and reports printed-mark checks alongside photo similarity. The marked crop supplies a diagnostic measurement. Candidate OCR uses separate detector crops during replay. The runner retains `oracleIdentity` for grading. `oracleMarkPresent: false` means the OCR check completed without a qualifying word. An absent field means no usable check was completed. Review V1's `modelReply`, `structuredEvidence`, input dimensions, and app wording together.

### Compare a second image matcher offline

Install Node ONNX Runtime 1.22.0 in a local experiment directory and use the pinned DINOv2 Small quantized export from the recovery experiment. The desktop script uses the app workspace's image decoder. It reuses a verified Android report's existing boxes. Select a labeled development control for the enrollment crop and keep its derivatives out of the evaluation. It reports crop and proposal results by split. It sends no footage to the model provider. [ONNX Runtime for Node](https://onnxruntime.ai/docs/get-started/with-javascript/node.html) · [DINOv2 export used for the comparison](https://huggingface.co/Xenova/dinov2-small/tree/c2bb04a/onnx)

```powershell
$caseRoot = '.android-sdk/archangel-test-user/room-identity'
$modelRoot = "$caseRoot/dino-experiment"
node scripts/compare-identity-matcher.mjs --dataset "$caseRoot/identity-suite.json" --report "$caseRoot/runs/d1-confirmed.json" --model "$modelRoot/dinov2-quantized.onnx" --runtime "$modelRoot/node_modules/onnxruntime-node" --reference-case P01-target --output "$modelRoot/dino-comparison-final.json"
```

### Record a separate recognition clip

Use the earlier photos for enrollment and record a new clip against a different background or in different lighting. Start close enough to see the lid, the whole cup, and its mark. Pull back slowly, briefly hide it, then show the actual cup out of frame with another cup in the scene. Another Stanley of the same style tests whether matching the mark confuses two physical objects. There is no need to run the app while recording. Use the video sampler and Android replay to collect timestamps, model replies, and evidence from the clip. Keep the complete clip together in one split.

### Test D1 mark confirmation and tracking

In a D1 build, save a clear item photo, open the item scan, and choose **Select a mark on the saved photo**. Tap two opposite corners around the printed mark. Scan while that feature is visible. The advisory asks for confirmation. Choose **Yes, found it** and **Start tracking** for a short sequence of captures. A lost track shows a last-seen location and allows another scan.

In a replay manifest, `referenceMarkRegion` is the normalized rectangle on the first saved reference. For a tracking case, add `trackingFrames` with each `file`, increasing `atMs` since the seed, and `expectedStatus` of `tracked` or `lost`. The runner simulates the explicit confirmation and records each frame. The bundled local example follows two small translations, then substitutes a target-removed frame. These logical timestamps measure the app's decisions on staged images. [P08 manifest](multimodal-app/.android-sdk/archangel-test-user/room-identity/new-app-validation/p08-advisory-tracking.json) · [Source and frame lineage](multimodal-app/.android-sdk/archangel-test-user/room-identity/new-app-validation/p08-tracking-frame-lineage.json)

```powershell
$cases = '.android-sdk/archangel-test-user/room-identity/new-app-validation'
node scripts/android-smoke.mjs --dedicated --metro http://10.0.2.2:18320 --replay "$cases/p08-advisory-tracking.json" --report "$cases/p08-retest.json" --screenshots "$cases/screens-p08-retest"
node scripts/render-replay-evidence.mjs --output "$cases/p08-retest.html" "$cases/p08-retest.json"
```

## Replay typed conversations on Android

Use `npm run test:android -- --dedicated --conversation <cases.json> --metro <url> --json` with a B0 or L1 development build. Set `--package com.multimodalapp.exp.l1` when L1 is installed under its own app ID. Each case includes an `id` and `request`, plus optional `expectedBackend` (`offline` or `local-model`) and `expectedPattern`. The runner opens a fresh chat for each case and records the exact answer, its source, and `responseUiMs` from send to visible reply. The UI measurement includes Android polling. An L1 test requires its verified Qwen model files.

### Reproduce the room-video model comparison

Use the saved manifests in the local evidence directory with the corresponding offline model files staged on a dedicated app. Point `--metro` to the bundle for each variant. V1 and V2 use the same `vlm-replay.json`; D1 uses `d1-frames.json` for independent stills and `d1-track-pullback.json` for sequential captures after simulated confirmation. L1 uses `l1-questions.json`. Use a fresh `--report` path and a fresh screenshot directory for each run. The evidence index records native frame timestamps and simulated schedule offsets separately. [Room-video manifests and results](QA_RESULTS.md#phone-emulator-and-model-comparison)

## Run a replay on a Firebase physical device

### Build the QA APKs

From `multimodal-app`, install the app dependencies and configure Java and the Android SDK as for a local Android build. Build D1 first for the smoke suite. Repeat with `V3` for the visual model suite.

```powershell
$variant = 'D1'
$env:EXPO_PUBLIC_ARCHANGEL_VARIANT = $variant
$env:EXPO_OFFLINE = '1'
$env:NODE_ENV = 'production'
Push-Location android
try {
  .\gradlew.bat :app:assembleQa :app:assembleQaAndroidTest -ParchangelQa=true `
    "-ParchangelVariant=$variant" "-PreactNativeArchitectures=arm64-v8a,x86_64" -PrnllamaBuildFromSource=false
  if ($LASTEXITCODE -ne 0) { throw 'QA build failed.' }
} finally {
  Pop-Location
}
```

Keep `android/app/build/outputs/apk/qa/app-qa.apk` and `android/app/build/outputs/apk/androidTest/qa/app-qa-androidTest.apk` together under the variant name before switching variants. These test-signed QA packages include the JavaScript bundle and use `com.multimodalapp.exp.d1.replay` and `com.multimodalapp.exp.v3.replay`. They can run the replay without Metro.

### Check cloud access and run the smoke suite

Use an authorized Firebase project with Test Lab and results access. Start `gcloud auth login` from the test terminal and complete Google sign-in in the browser window. If you want a separate QA sign-in, set `CLOUDSDK_CONFIG` to a private, ignored directory before signing in. Pass the project ID explicitly. The published Spark quota requires no billing setup and includes 5 physical and 10 virtual test runs per project per day. Check the project's remaining quota. [Google Cloud sign-in](https://docs.cloud.google.com/sdk/gcloud/reference/auth/login) · [Test Lab IAM](https://firebase.google.com/docs/test-lab/android/iam-permissions-reference) · [Test Lab quotas](https://firebase.google.com/docs/test-lab/usage-quotas-pricing)

Use the D1 QA APK pair and the one-case app-icon smoke suite first. Set `-Gcloud` to the local `gcloud.cmd` path if the CLI is outside `PATH`. Choose a physical ARM64 model ID and an API level it supports from the catalog.

```powershell
$gcloud = 'gcloud'
$projectId = 'YOUR_FIREBASE_PROJECT_ID'
& $gcloud firebase test android models list "--project=$projectId" '--filter=form=PHYSICAL'

node scripts/prepare-firebase-replay.mjs --suite smoke --output .expo/firebase-smoke
.\scripts\run-device-replay.ps1 -SuiteDirectory .expo/firebase-smoke `
  -AppApk android/app/build/outputs/apk/qa/app-qa.apk `
  -TestApk android/app/build/outputs/apk/androidTest/qa/app-qa-androidTest.apk `
  -EvidenceDirectory .expo/firebase-smoke-evidence `
  -ProjectId $projectId -DeviceModel YOUR_CATALOG_MODEL -DeviceVersion 35 -Gcloud $gcloud -PlanOnly
```

Set the API level to match the chosen model. `-PlanOnly` checks the archive and model hashes, records APK hashes, and prints the request without launching a test. Once the plan is correct, remove `-PlanOnly` to submit the smoke instrumentation run. The wrapper checks the physical device and ABI against the catalog before submission. [Test Lab Android CLI](https://firebase.google.com/docs/test-lab/android/command-line)

### Replay the supplied fixtures and review results

After the smoke case passes with matching artifacts, prepare `--suite d1` for the six saved-photo wording cases and `--suite v3` for the eight visual wording cases. Use a new `--output` directory and the matching APK pair and a fresh `-EvidenceDirectory` for each run. The optional `--evidence-root` points to the local `stanley-next` evidence tree if it is outside its default location. The preparer verifies the fixture manifests and images and writes `replay-suite.zip` and `upload-plan.json`. V3 also requires the two pinned Qwen files in `weights/V3` under that evidence root. The cloud submission stages the archive and any listed weights on the selected device.

Pass multiple catalog IDs such as `-DeviceModel shiba,o1q` to test the same fixtures on two phones at the chosen API level. Each phone counts as one execution.

Keep `request.json`, `device-models.json`, `firebase-run.txt`, and the downloaded `firebase-artifacts`. Match the report's archive and APK digests to the request and use the Firebase execution folder and catalog to identify the handset. Firebase records one instrumentation test per device. Its downloaded `report.json` lists every replay case in that test. A case marked `passed` matched its assertion. `observed` means the app captured a reply for review. Score identity, localization, and lookalike abstention against the frame labels. `analysisUiMs` includes the UI wait. The report preserves inference timing where the backend provides it. Live camera, speech, and AR use separate tests.

Extract `replay-suite.zip` into a local fixture directory and render each downloaded report with its adjacent screenshots. The renderer checks the image hashes and shows the frame provenance, exact app and model output, timings, and diagnostic screenshots.

```powershell
New-Item -ItemType Directory .expo/replay-fixtures
tar.exe -xf .expo/firebase-smoke/replay-suite.zip -C .expo/replay-fixtures
node scripts/render-replay-evidence.mjs --output .expo/replay-evidence.html `
  --fixtures .expo/replay-fixtures YOUR_DOWNLOADED_REPORT_JSON
```

Firebase Test Lab is scheduled to shut down September 30, 2027. Its successor, Google Cloud Developer Device Platform, requires a billing-enabled project. [Migration FAQ](https://firebase.google.com/docs/test-lab/migrate-faq)

## What Test Lab measures

The app automatically timestamps microphone readiness, speech/transcript completion, accepted requests, camera captures, model load and inference, answer readiness, first answer audio, and speech completion or interruption when those events occur. **Request/capture to first answer audio** is the main response-time metric. It requires an `answer_ready` event and excludes spoken setup hints. The CSV also has trial-start-to-first-answer-audio and trial-start-to-any-audio columns, so setup time remains visible without being mislabeled as answer time. Local model token counts, peak app memory, battery/thermal readings, installed app/data/cache bytes, and app-UID network byte deltas are logged where Android exposes them. Some fields may be blank on a device or in a run without that phase.

Label target presence, task completion, answer quality, grounding, uncertainty, transcript correctness, and recognition. Put box or region accuracy, wrong-button taps, TalkBack and font-scaling findings, interruptions, and one-sentence usability feedback in Notes. Recorded-frame timings and recognition judgments are in the [Firebase results](QA_RESULTS.md#firebase-test-lab-preparation-and-device-replay). Live capture, speech, and installed storage measurements use device trials that exercise those phases.

## Later build sequence

- **L2/L3:** compare a larger Qwen text model with a similarly sized SmolLM family model. Watch latency, heat, and peak PSS.
- **V2/V3:** compare a larger SmolVLM2 with a unified Qwen3.5 vision-language model. The Firebase replay covers the V3 saved-frame runtime.
- **C1/A1/A2:** compare structured visual evidence passed to a text model, a constrained read-only tool agent, and a verifier pass. Look for useful follow-up questions and unsupported claims, alongside added time.
- **O1:** compare online model quality. Use [the private server guide](multimodal-app/server/README.md). Ollama on the PC works without an OpenAI account; GPT models and GPT-Transcribe need an API project. Keep the server and PC on during trials. Online camera scans send one user-selected frame.
- **S1:** scan one measured room in good light. Follow the slow sweep instructions, then compare the saved top-down preview, coverage, tracking losses, and estimated dimensions with a tape measure. It is a room reference, not a safe route.
- **D1:** save a clear, close item photo in Memory first. Search for that saved item and scan a scene containing it and a scene without it. Treat the highlighted region as a possible match and confirm it yourself. Test similar-looking cups for false matches.

The full hypothesis and resource budget table is in [EXPERIMENT_PLAN.md](EXPERIMENT_PLAN.md). These builds are for measured experiments; offline model and camera accuracy, exact installed storage, and live phone latency remain to be established by the phone trials.
