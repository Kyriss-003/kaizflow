# Kaizflow — Future Updates

Planned work beyond the current single-model (Tiny) build. Nothing here is
implemented yet; this is a roadmap note.

## Multiple local Whisper models (quality tiers)

Offer several offline models so users can trade accuracy against speed,
disk, and memory based on their hardware. The app currently ships with the
Tiny model only.

| Tier    | Approx. size | Relative speed | Accuracy | Suggested for |
|---------|--------------|----------------|----------|---------------|
| Tiny    | ~75 MB       | Fastest        | Lowest   | Low-end PCs, real-time dictation (current default) |
| Base    | ~140 MB      | Fast           | Better   | General-purpose default on modest hardware |
| Small   | ~460 MB      | Moderate       | Good     | Mid-range PCs that want noticeably cleaner text |
| Medium  | ~1.5 GB      | Slower         | High     | Capable machines / accuracy-critical use |
| Large   | ~3 GB        | Slowest        | Best     | High-end machines, maximum accuracy |

Sizes are approximate for the standard whisper.cpp models; quantized
variants are smaller. All run fully offline on CPU (≤8 threads).

### Implementation sketch
- Add a small model registry (id, display name, filename, download URL,
  approx. size) for the tiers above.
- Generalize the existing download flow (`download_whisper_model`) to take a
  model id, download to `<app-data>/models/<file>`, then reload the engine
  (the worker `Reload` message already exists).
- Add a model picker in Settings showing each tier’s size/speed/accuracy,
  the currently installed model, and a Download/Use button per tier.
- Persist the selected model in webview storage (like the microphone choice)
  and load it on startup; fall back to Tiny if the selected file is missing.
- Show download progress and a clear “model not downloaded” prompt when the
  selected model is absent (the dashboard already surfaces engine status).

## Other planned improvements
- Persisted configurable hotkey and transcription language preferences.
- Additional automated tests around the capture → transcribe → insert path.
- Verify native pointer pass-through and four-edge snapping responsiveness
  in a live Windows session.
