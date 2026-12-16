# Kaizflow — agent notes

## What this is
Windows-first, local-first voice transcription overlay (Tauri 2 + React + Rust).
An Android build also exists. See `README.md` for the authoritative feature docs.

## Build / test commands
- Frontend: `pnpm build` (typecheck `tsc -b` + vite build), `pnpm dev`
- Rust: `pnpm test` (cargo test), `pnpm lint` (tsc + eslint + cargo fmt/clippy)
- Android debug APK: `pnpm android:build:debug` (runs `gradlew.bat assembleDebug` in `android/`)
- Android release APK: `pnpm android:build` (needs signing env vars, see below)

## Android build — key facts
- Native Kotlin app, **no WebView**. Package/identifier `com.kaizflow.desktop`, minSdk 26, targetSdk 36.
- Talks to the Rust core via JNI (`src-tauri/src/android_jni.rs` → `libkaizflow.so`, built per ABI by Gradle in `android/app/build.gradle.kts`).
- Gradle compiles Rust with cargo per ABI and packages `libkaizflow.so` + NDK `libc++_shared.so` into jniLibs.
- Required env: `JAVA_HOME` (JDK 17), `ANDROID_HOME`, `NDK_HOME`, `LIBCLANG_PATH` (LLVM bin with libclang.dll). Optional `CMAKE`.
- Default ABI is `arm64-v8a`; pass `-Pabis=arm64-v8a,armeabi-v7a,x86,x86_64` for a universal build (slow: Whisper compiles per ABI).
- Rust targets needed: `aarch64-linux-android` (+ others for universal).
- Release signing via `TAURI_ANDROID_KEYSTORE_PATH`, `TAURI_ANDROID_KEYSTORE_PASSWORD`, `TAURI_ANDROID_KEY_ALIAS`, `TAURI_ANDROID_KEY_PASSWORD`. Without them the release APK is unsigned and un-installable. Never commit keystore/passwords (gitignored).
- Output: `android/app/build/outputs/apk/{release,debug}/app-*.apk`.
- `android/app/src/main/jniLibs/` is empty and gitignored — populated by the `copyNativeLib-<abi>` task, so that's expected.

## Known issues / gotchas
- **Version metadata is stale**: `android/app/build.gradle.kts` has `versionCode = 1002000`, `versionName = "1.2.0"`, while `package.json` and `src-tauri/tauri.conf.json` are `1.4.0`. Keep in sync (the Gradle comment says to keep versionName in sync with tauri.conf.json).
- `MainActivity.kt`, `PillService.kt`, and `LivePreview.kt` each define their own `unwrap()` helper — duplicated, worth consolidating.
- `android_jni.rs` and `NativeBridge.kt` must stay in sync (19 `native*` functions; string results are JSON on success or `ERR:<message>` on failure).
- `whisper-rs-sys` is patched via `src-tauri/vendor/whisper-rs-sys` (TARGET-based Android cross-compile fix). Keep in sync with the resolved whisper-rs version.
- Desktop-only deps (`tauri-plugin-global-shortcut`, `arboard`) are gated to non-mobile targets; Android uses in-process HTTPS (ureq/rustls) instead of `curl.exe`.

## Conventions
- Commit messages: imperative subject ≤50 chars, capitalized, no trailing period; body only when it adds useful info, wrapped at 72.
- Don't commit secrets (keystores, API keys).