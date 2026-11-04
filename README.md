# Project Archangel

Project Archangel is an Android-first assistive mobile prototype for helping visually impaired users find personal items and keep track of room layouts.

The app is built with Expo and React Native, but it is intended to run as a local development build, not Expo Go. That keeps the workflow free while still allowing native modules such as camera, SQLite, speech, and the Android room-scanner bridge.

## Current Features

- Clean assistive dashboard with large actions for finding items and scanning rooms.
- Local user profile seeded on first launch.
- Local SQLite storage for rooms, item memories, lookup counts, and room scans.
- Save frequently searched items with name, room, likely zone, notes, and optional camera photo.
- Save room layouts using a phone-camera photo fallback.
- Android native `ArchangelRoomScanner` bridge and ARCore scan activity for estimated room layouts.
- Text-to-speech feedback for saved memories and item guidance.

## App Location

The mobile app lives in:

```bash
multimodal-app
```

## Free Android Development Build

Install dependencies:

```bash
cd multimodal-app
npm install
```

Build and run on an Android emulator or connected Android phone:

```bash
npx expo run:android
```

After the first native build, JavaScript-only changes can usually be tested with:

```bash
npx expo start --dev-client
```

Re-run `npx expo run:android` after adding native packages, changing Android code, or changing build-time permissions.

## Useful Commands

```bash
cd multimodal-app
npm run lint
npx tsc --noEmit
npx expo run:android
```

## Data And Privacy

The current implementation is local-first:

- SQLite database: user profiles, rooms, item memories, lookup history, room scans.
- App document storage: captured item and room images.
- No cloud account, sync, or remote vision API is configured.

## AR Room Scanning Status

The app targets Android first. It includes a native Android room scanner module boundary so the JavaScript screens can call:

- `getRoomScanCapabilities()`
- `startRoomScan(roomId)`

The current native implementation uses ARCore to start an Android scan activity, show the AR camera feed, collect tracked planes, collect camera path points, and collect Depth API samples when the device supports depth. Saved scans return estimated layout JSON to the React Native app. Unsupported devices or failed scans still use the photo-based room layout fallback.

AR scan output is intentionally labeled as estimated. It should not be treated as a precise floor plan or safety-certified navigation map.

## Project Brief

The original brief is included as `Project Brief.pdf`. It describes a multimodal assistant with voice interaction, object detection, confidence-aware guidance, scene description, and local-first data handling.
