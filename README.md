# Comphi

A desktop companion for reading light novels: a chibi Live2D character that lives on your desktop, and (planned for Stage 2+) helps translate and explain the nuance of text you are reading through a compact bubble or a chatbox.

**Status: Stage 1** — desktop pet with custom Live2D characters (default: Ayumu mascot when installed, Zundamon fallback), character state machine, auto-wander, drag, click reactions, and persisted settings. Text capture, LLM providers, and chat UI are planned for Stages 2–3.

## Stack

- **Tauri v2** (Rust core + system webview; WebKitGTK on Linux)
- **Vite + TypeScript** (vanilla, no UI framework)
- **PixiJS 8** + `@jannchie/pixi-live2d-display` (Cubism 4) + `live2dcubismcore.min.js`

## Requirements (Linux, tested on Pop!_OS 24.04)

```bash
sudo apt update && sudo apt install -y libwebkit2gtk-4.1-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev build-essential
rustup update stable   # Tauri dependency chain currently needs rustc >= 1.97
```

## Development

```bash
bun install --backend=copyfile
bun run tauri dev
```

Build a debug binary without bundling:

```bash
bun run tauri build --debug --no-bundle
# output: src-tauri/target/debug/comphi
```

## Using Comphi

- The pet window is a transparent, frameless, always-on-top desktop overlay.
- **Drag** the window to move the character; **click** the character for a reaction.
- The character wanders along the monitor work area when idle.
- Window position and the selected character are saved in `~/.config/com.raychi.comphi/config.json`.
- Click the gear button (top-left) to open the dev panel: character picker, state buttons (`idle`, `walk`, `think`, `talk`, `listen`, `sleep`), motion/expression testers, and the custom characters folder path. The panel is hidden by default.

## Custom characters

Put a Live2D Cubism 4 model folder at:

```
~/.local/share/com.raychi.comphi/characters/<id>/
```

The folder needs `*.model3.json`, `.moc3`, textures, expressions and motions. Optionally add a `character.json` manifest (see the automatically generated `README.md` inside the `characters/` folder) to set:

- `name`, `credit`, `license`
- `model` (relative path to the model3 JSON)
- `tuning`: `scale`, `offsetX`, `offsetY`
- `states`: motion/expression mapping for `idle`, `walk`, `think`, `talk`, `listen`, `sleep`
- `reactions`: motion/expression pairs for click reactions

Without `character.json`, Comphi uses the first `*.model3.json` it finds and maps states heuristically.

Character selection order: saved `selected_character` if present → `ayumu` if installed → `zundamon` → first available.

## Linux / WebKitGTK workarounds baked into the app

- `WEBKIT_DISABLE_DMABUF_RENDERER=1` is set from `src-tauri/src/main.rs`; without it the WebGL canvas stays blank on this hybrid Intel/NVIDIA setup.
- Pixi's clear-color cache is invalidated in a `prerender` hook; without it the transparent window clears to non-premultiplied white instead of staying transparent.
- Textures decode through `HTMLImageElement` (`Assets.setPreferences({ preferCreateImageBitmap: false, preferWorkers: false })`) and the model URL is relative; without these, textures fail to load from Tauri's `tauri://` custom protocol in production builds.
- X11/GTK `outerPosition()` vs `setPosition()` disagree by the invisible frame offset, so `PetController.setOuterPosition()` calibrates the offset once to keep wandering from drifting.

## Credits & asset licenses

- **Zundamon** (Live2D sample model): illustration by 坂本アヒル (Sakamoto Ahiru) · modeling by Live2D Inc. — subject to the Live2D Free Material License / sample data terms and the Tohoku Zunko Project character guidelines; see `public/models/zundamon/ReadMe.txt`. Individuals and small businesses may use it commercially; medium/large businesses are limited to private testing.
- Project code license: not chosen yet.

## Docs & translations

Internal PRD and progress notes live in the private `.docs/` folder (git-ignored).
English is the primary documentation language; Indonesian and Japanese versions will follow.
