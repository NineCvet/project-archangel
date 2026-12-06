# Project Archangel

Archangel is an Android-first assistive app for people with low vision. It helps users find personal items, recall saved locations, and keep approximate room references. The app accepts spoken or typed requests and reads guidance aloud.

## Get started

Install Node.js and npm, a JDK, and the Android SDK. Start an emulator or connect an Android device with USB debugging, then run from the repository root.

```sh
cd multimodal-app
npm ci
npm run check
npx expo run:android --device
```

Use an Expo development build so the app can load its native camera, vision, speech, and AR modules. After the first installation, `npm start` starts Metro for JavaScript and TypeScript changes. Rebuild the app after changing native code, dependencies, or Android permissions. On Windows, `npm run android:check` compiles the Android debug app.

For build variants, model downloads, and source layout, see the [app README](multimodal-app/README.md).

## What the app does

- **Find items.** Save an item name, room, likely location, and optional photo. Search the saved record or use the camera to check the current view. A possible match needs user confirmation.
- **Talk to Archangel.** Ask about saved items and rooms by voice or text. The default setup works offline. Some builds add an on-device language model or an optional private server.
- **Save rooms.** On supported Android devices, ARCore records the camera path and estimates room boundaries. The photo fallback stores a visual reference for recall.
- **Run tests.** Test Lab guides trials and exports timings, user ratings, and device metrics as JSONL or CSV.

## Photo replay results

The December 2026 evaluation used 23 pilot photos and 99 main-study photos captured with a Xiaomi 17T. The APKs ran on an Android 15 emulator configured for the Xiaomi 14 display.

| Build | What happened |
| --- | --- |
| B0 and L1 | Both completed all 122 generic `bottle` requests with identical results from the shared detector. All eight boxes highlighted distractors, for zero correct Stanley locations. |
| V1 | The original build timed out on all 12 sampled photos at the 65-second replay limit. Two repeats on the updated build displayed the category-detector fallback, which found no reliable candidate in either photo. |
| D1 | Four named-item checks used a saved Stanley logo. The app suggested a match for the nearby Stanley, missed the distant one, and withheld a match in both target-absent photos. |

These runs measure behavior on recorded frames. Live camera, speech, accessibility, battery, and thermal testing on the target phone remain future work. The [QA archive](QA_RESULTS.md) contains earlier checks, and the [testing guide](TESTING_GUIDE.md) explains how to repeat them.

## Data and privacy

The app stores profiles, rooms, scans, item records, and lookup history in local SQLite. Saved photos stay in app storage. Camera search frames are temporary unless saved. The optional private server handles explicit online requests, and Android speech recognition may use a network service depending on the device configuration. See the [server README](multimodal-app/server/README.md) for online setup.

## Project documents

- [Experiment plan](EXPERIMENT_PLAN.md)
- [Pilot scenarios](PILOT_SCENARIOS.md)
- [Project brief](Project%20Brief.pdf)
