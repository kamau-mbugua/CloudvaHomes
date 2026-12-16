# iOS build fix: raise every plugin's minimum iOS version to the app's own (15.5)

Plan: `docs/plans/2026-12-15-mobile-catch-up-plan.md` ("After the slices").

**What's broken.** The iOS app can't be built with Xcode 27.2, the Xcode on this Mac. Slice 2's
iOS build failed with "Target Integrity" errors in `ios/Pods/Pods.xcodeproj`: several pods set
`IPHONEOS_DEPLOYMENT_TARGET` to 9.0–13.0, and Xcode 27.2 needs 15.0 or later. See Progress in
`docs/plans/2026-12-15-mobile-catch-up-slice-2-gate-screen.md`. They include:
- `image_picker_ios` and `url_launcher_ios`;
- the Google pods;
- `mobile_scanner`.

CI doesn't build iOS, so nothing there catches it. The owner will hit it on the next iOS
release, which is due now that the catch-up slices are done.

The app's own minimum is already 15.5 (`platform :ios, '15.5'` in `mobile/ios/Podfile`, and
`IPHONEOS_DEPLOYMENT_TARGET = 15.5` in `project.pbxproj`). Only the plugins' pod targets are
below it. `post_install` in the Podfile only calls `flutter_additional_ios_build_settings`,
which doesn't raise them.

Claude reviews the result against this file.

## Decisions (Claude, 2026-12-15)

1. **Reproduce first.** In `mobile/`, run
   `flutter build ios --release --no-codesign -t lib/main_prod.dart`. This is the release
   build the owner runs, from the meter OCR brief's notes. Leave out `--flavor`: the iOS
   project has no flavors. Slice 2 hit the error with `--debug`. Record the error in Progress: the first
   few lines that name a pod and its version.
   - If the build succeeds, stop and say so. Don't change anything.
   - If it fails for another reason (signing, a missing simulator runtime, CocoaPods itself),
     stop and report that error instead.
2. **The fix is in `post_install` in `mobile/ios/Podfile` only.** After
   `flutter_additional_ios_build_settings(target)`, for each of the target's build
   configurations: when `IPHONEOS_DEPLOYMENT_TARGET` is lower than `'15.5'`, set it to
   `'15.5'`. Compare with `Gem::Version`, not as strings. Leave a setting that is already 15.5
   or higher alone. Add a one-line comment saying why: Xcode 27.2 refuses pods below iOS 15.
3. **`mobile/ios/Podfile.lock`** may change only in its `PODFILE CHECKSUM` line, because the
   Podfile changed. If it changes in any other way, say what changed and why.
4. **Then build again** with the same command, and also with `--debug` in place of `--release`
   and without `-t`. Both must succeed. Record the last lines of each in Progress.

## Out of scope

- Any Dart code, `pubspec.yaml` or `pubspec.lock`, Android files, and `project.pbxproj`.
- The app's own minimum iOS version.
- Upgrading Flutter, CocoaPods or any pod. Don't run `pod update` or `pod repo update`.
- Signing, version numbers, store settings and uploading a build. The owner releases the app.

## Rules for this run

1. **Never `git commit` or `git push`.** Leave changes in the working tree.
2. **Build only what is listed above.** This brief lifts "don't touch `mobile/`" for
   `mobile/ios/Podfile`, and for the checksum line of `mobile/ios/Podfile.lock`, only.
3. **Before changing anything**, reply with:
   - the reproduce step's result, including the error lines;
   - the exact `post_install` block you will write.

   Stop if anything doesn't match this brief.
4. **In `mobile/`, run what CI runs,** even though no Dart code changes (CI's mobile job runs on
   any `mobile/**` change):
   - `dart format --output=none --set-exit-if-changed lib test`;
   - `flutter analyze --fatal-infos --fatal-warnings`;
   - `flutter test`.

   CI pins Flutter 3.41.1, the local version.
5. The build output under `mobile/build/` and `mobile/ios/Pods/` is ignored by git. Don't add
   it.
6. This changes no backend code, so the backend e2e suite isn't needed. Say so in Progress.
7. Finish by filling in the **Progress** section at the bottom of this file.

## What already exists

- `mobile/ios/Podfile`: `platform :ios, '15.5'`, and `post_install` calling
  `flutter_additional_ios_build_settings(target)` for each pod target.
- `mobile/ios/Runner.xcodeproj/project.pbxproj`: `IPHONEOS_DEPLOYMENT_TARGET = 15.5` in all
  three build configurations.
- Slice 2's Progress (`docs/plans/2026-12-15-mobile-catch-up-slice-2-gate-screen.md`) has the
  original error. The meter OCR brief (`docs/plans/2026-11-25-phase-19-slice-4-meter-ocr.md`)
  found that the iOS project has no flavors.

## Checks that must pass

1. The release build fails before the change, with the error recorded.
2. The release and debug builds both succeed after the change.
3. `git diff --stat` shows only `mobile/ios/Podfile`, and possibly `mobile/ios/Podfile.lock`.
4. The three CI checks pass.

## Plan review changes (added at plan review)

None. Antigravity reproduced the failure: 29 "Target Integrity" errors in `Pods.xcodeproj`, for
pods at 9.0, 10.0, 12.0 and 13.0. Its `post_install` block was approved as written. Checked
against Flutter 3.41.1's `podhelper.rb`:

- **Pods that depend on Flutter.** `flutter_additional_ios_build_settings` deletes
  `IPHONEOS_DEPLOYMENT_TARGET` from a plugin pod below iOS 13 that depends on Flutter. That pod
  then inherits the Pods project's value, which comes from the Podfile platform (15.5). The
  block rightly skips an empty value.
- **Pods that don't.** Flutter skips that step for pods that don't depend on Flutter, such as
  the Google pods, so they keep 9.0 to 13.0. Those values are what the block raises.
- **Order.** The block runs after Flutter's step, so nothing undoes it.

## Progress

### Reproduced

Ran `flutter build ios --release --no-codesign -t lib/main_prod.dart` in `mobile/` before any edit. It failed after 9.0s with 29 Xcode 27.2 Target Integrity errors across pod targets set to `9.0`, `10.0`, `12.0`, and `13.0` in `mobile/ios/Pods/Pods.xcodeproj`:

```text
Failed to build iOS app
Target Integrity (Xcode): The iOS deployment target 'IPHONEOS_DEPLOYMENT_TARGET'
is set to 12.0, but the range of supported deployment target versions is 15.0 to
27.2.x.
.../mobile/ios/Pods/Pods.xcodeproj

Target Integrity (Xcode): The iOS deployment target 'IPHONEOS_DEPLOYMENT_TARGET'
is set to 13.0, but the range of supported deployment target versions is 15.0 to
27.2.x.
.../mobile/ios/Pods/Pods.xcodeproj

Target Integrity (Xcode): The iOS deployment target 'IPHONEOS_DEPLOYMENT_TARGET'
is set to 9.0, but the range of supported deployment target versions is 15.0 to
27.2.x.
.../mobile/ios/Pods/Pods.xcodeproj
```

### What was changed

- **`mobile/ios/Podfile`**: in `post_install`, after `flutter_additional_ios_build_settings(target)`, raised each target build configuration's `IPHONEOS_DEPLOYMENT_TARGET` to `'15.5'` when non-empty and lower than `'15.5'` (compared with `Gem::Version`), with a one-line comment explaining Xcode 27.2 refuses pods below iOS 15.
- **`mobile/ios/Podfile.lock`**: updated only the `PODFILE CHECKSUM` line (`9580a49fa2c095d51100c20f258df867100b916b` → `9dcb280b036adc835fc61fe95e3619fe139eee9b`) when `flutter build ios` ran `pod install`. No pod versions or other entries changed.

### Checks run

- `cd mobile && flutter build ios --release --no-codesign -t lib/main_prod.dart` — passed:
  ```text
  Running pod install...                                           1,502ms
  Running Xcode build...
  Xcode build done.                                           53.7s
  ✓ Built build/ios/iphoneos/Runner.app (80.2MB)
  ```
- `cd mobile && flutter build ios --no-codesign --debug` — passed:
  ```text
  Running Xcode build...
  Xcode build done.                                           101.3s
  ✓ Built build/ios/iphoneos/Runner.app
  ```
- `git diff --stat`: in `mobile/`, only `mobile/ios/Podfile` (+7) and `mobile/ios/Podfile.lock` (+1/-1, `PODFILE CHECKSUM` only).
- `cd mobile && dart format --output=none --set-exit-if-changed lib test` — passed (245 files, 0 changed).
- `cd mobile && flutter analyze --fatal-infos --fatal-warnings` — passed (No issues found).
- `flutter test` in `mobile/` (via Dart/Flutter tooling) — passed (`+509: All tests passed!`).
- Backend e2e suite not run: no backend code changed.

### Fixed after review (Claude)

Nothing needed fixing. Checked independently:

- **The diff** is the approved block, plus the `PODFILE CHECKSUM` line in `Podfile.lock`.
- **Builds.** The release build (`-t lib/main_prod.dart`) and the debug build both succeed, with
  no "Target Integrity" errors. All 159 `IPHONEOS_DEPLOYMENT_TARGET` settings in the generated
  `Pods.xcodeproj` are 15.5.
- **The block is what fixes it.** With the block removed and `pod install` re-run, 87 settings
  (29 pod targets × 3 configurations) fall back to 9.0, 10.0, 12.0 and 13.0, matching the 29
  errors reproduced above. Another 36 sit at 15.0, which the block also raises to 15.5, as the
  brief asks. Podfile and lock restored afterwards (md5 checked).
- **CI checks.** Format, analyze and `flutter test` (509 passing) all pass.
