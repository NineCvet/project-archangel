# Archangel Mobile App

Expo/React Native app for the Project Archangel assistive mobile prototype.

## Run Locally

```bash
npm install
npx expo run:android
```

Daily JS-only development after the app is installed:

```bash
npx expo start --dev-client
```

## Main Screens

- `Home`: large assistive actions, frequent items, rooms.
- `Memory`: save and search local item memories.
- `Rooms`: add rooms and review room scans.
- `Settings`: local profile, privacy, and room-scan capability status.
- `scan`: modal camera flow for item photos and room scan fallback.

## Storage

- `lib/database.ts`: SQLite schema, migrations, seed data, queries.
- `lib/fileStorage.ts`: captured image persistence in app document storage.
- `lib/roomScan.ts`: JS facade for Android AR room scan support and fallback layout generation.
- `lib/speech.ts`: text-to-speech feedback.

## Android Notes

This app is not designed for Expo Go. It uses a development build so native modules and Android code can be included.

The native room scanner bridge and scan activity are registered in Android under:

```bash
android/app/src/main/java/com/multimodalapp
```

The scanner uses ARCore as an optional Android capability. It returns estimated layout JSON from tracked planes, camera path points, and Depth API samples when supported. Unsupported devices keep the photo scan fallback.
