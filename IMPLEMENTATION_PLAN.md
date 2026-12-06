# Archangel implementation plan

This plan uses the Project Brief in the parent `Archangel` folder as the product target. Android is the first supported platform. The app must remain useful without an Expo cloud subscription or a remote inference API.

## Status on 2026-11-04

The existing `feature/experimental` branch keeps its dashboard, saved rooms, item photos, and ARCore room scanner. The find and detect routes add request → camera scan → on-device detection → spoken/visible guidance → confirmation, plus scene summary. Individual item deletion, saved-photo cleanup, location-hint updates, one-time database initialization, and scan-loop cleanup on app backgrounding are implemented. Speech listeners now follow screen focus and stop recording on backgrounding. The JavaScript checks pass. The remaining release gates are an Android native compile, hands-on device tests, TalkBack review, and model evaluation on labeled real-world scenes. This machine does not currently have a JDK or Android SDK, so those gates must be run once the Android toolchain and a test phone or emulator are available.

## 1. Establish a repeatable baseline

- Install the locked JavaScript dependencies with `npm ci`.
- Add scripts for type checking and automated tests; run lint, type checking, tests, and dependency compatibility checks.
- Keep the native Android project under version control, and document the local development build path. Expo Go cannot load the custom native detector or speech module.
- Replace the starter README and screens with project instructions and product flows.

**Exit gate:** a new developer can install dependencies and launch the Android development build using documented commands.

## 2. Implement the first complete object-search flow

- Receive a typed or spoken request. Keep the transcript editable so speech recognition mistakes can be corrected.
- Parse a request into a target item without silently substituting a different object.
- Open the rear camera, capture a frame on demand, and run an on-device object detector. Bundle the model in the Android app; send no camera images to a server.
- Match detections to the requested object, including common aliases. Distinguish no match, uncertain match, and likely match.
- Convert a bounding box into a coarse left/center/right and upper/middle/lower direction. Avoid claiming distance in centimeters from a 2D image.
- Speak and display the same guidance. Let the user scan again, confirm the item, or cancel.
- Provide a short scene-summary mode based only on detected classes. Person presence is informational, never a safety guarantee.

**Exit gate:** a user can ask for a supported object, scan, hear guidance, rescan, and confirm or cancel without navigating through a demo screen.

## 3. Add local memory and privacy controls

- Persist saved item locations and lookup history in local SQLite.
- Use saved hints to suggest likely locations before scanning. Label hints as remembered locations rather than current detections.
- Keep scans temporary by default. Only save a photo when the user explicitly requests it.
- Add a clear-data action and explain exactly what stays on device. Verify offline behavior of the speech recognizer instead of promising offline STT without evidence.

**Exit gate:** memories survive restart, can be deleted, and do not create network traffic from the app's own code.

## 4. Make the experience accessible and honest

- Give controls clear accessibility labels, large touch targets, readable contrast, and visible as well as spoken status.
- Test all flows with TalkBack, microphone and camera permissions denied, and a user who cannot see the camera preview.
- Show confidence as uncertainty language. Never describe a model score as a calibrated probability or use the app for hazard-free navigation.
- Remove unused Android permissions and replace debug signing before release distribution.

**Exit gate:** primary actions work with TalkBack and denial or device limitations produce actionable recovery instructions.

## 5. Test and release gates

- Unit tests: request parsing, matching and aliases, guidance regions, confidence thresholds, scene phrasing, and local-memory queries.
- Component tests: permission states, speech states, scan states, confirmation, and errors.
- Device tests: fresh install, repeated microphone start/stop, camera denial, no-object/ambiguous-object scans, offline mode, app backgrounding, and persistence after restart.
- Accessibility testing: TalkBack traversal and announcements, large font, screen rotation where supported, and one handed operation.
- Model evaluation: use a fixed set of labeled images and physical-device scenarios. Record recall, false positives, inference latency, and examples of incorrect guidance before calling detection reliable.
- Build gate: lint, typecheck, unit tests, Android debug build, and manual end-to-end device run. A release build is a separate gate after signing is configured.

## Known boundaries

- The bundled COCO detector recognizes only its trained categories. Arbitrary personal objects require a different or custom model.
- A single camera image gives image position, not safe walking directions or precise distance.
- Native Android functionality requires an Android development build; iOS parity needs its own implementation and device checks.

## Recommended next work after device testing

1. Record false positives, missed objects, and scan latency across a labeled set of real rooms and lighting conditions; adjust thresholds only from those results.
2. Verify whether the test phone's speech recognizer works in airplane mode. If strict offline voice input is required, select and integrate an on-device recognizer.
3. Test TalkBack focus order, status announcements, and large text on the actual phone; fix any controls that become unreachable or clipped.
4. Run the native Android build and test both ARCore support and photo fallback. Check that estimated room geometry is never presented as safe navigation.
5. Configure a production signing key and complete a release build only after the device and model gates pass.
