# Comphi

A desktop companion for reading light novels: a chibi Live2D character that lives on your desktop, and (planned for Stage 2+) helps translate and explain the nuance of text you are reading through a compact bubble or a chatbox.

**Status: Stage 2a** — desktop pet with custom Live2D characters (default: Ayumu mascot when installed, Zundamon fallback), character state machine, auto-wander, drag, click reactions, persisted settings, select-text + global hotkey → LLM bubble (streaming) with selectable language pairs, and a separate tabbed Settings window with provider/model management (OpenCode auto-read or custom OpenAI-compatible provider with `/models` auto-fetch). Screenshot OCR and chat UI are next.

## Stack

- **Tauri v2** (Rust core + system webview; WebKitGTK on Linux)
- **Vite + TypeScript** (vanilla, no UI framework)
- **PixiJS 8** + `@jannchie/pixi-live2d-display` (Cubism 4) + `live2dcubismcore.min.js`

## Requirements (Linux, tested on Pop!_OS 24.04)

```bash
sudo apt update && sudo apt install -y libwebkit2gtk-4.1-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev build-essential \
  xclip
rustup update stable   # Tauri dependency chain currently needs rustc >= 1.97
```

`xclip` (or `xsel`) is used to read the selected text on X11.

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

- The pet window is a transparent, frameless, always-on-top desktop overlay with a clean frame: just the character and a settings gear in the top-right corner.
- **Drag** the window to move the character; **click** the character for a reaction.
- The character wanders along the monitor work area when idle.
- Window position, selected character, Hotkey/capture/language and model settings are saved in `~/.config/com.raychi.comphi/config.json`.
- Click the **gear button (top-right)** to open the separate **Settings** window with four tabs:
  - **General** — global hotkey, capture mode (`Select text + hotkey` / `Screenshot OCR`), language pair, `Test capture`, `Close bubble`, model summary.
  - **Character** — character picker + custom folder path, state buttons (`Idle`, `Walk`, `Think`, `Talk`, `Listen`, `Sleep`), `Random reaction` / `Reset expression`, motions and expressions.
  - **Model** — provider preset (`OpenCode (auto-read)` or `Custom OpenAI-compatible`), Base URL, API key (masked; stored locally with `600` permissions when typed), `Check & load models` which calls `GET {base_url}/models` and populates the searchable model list, `Save model`, and `Reset to OpenCode`.
  - **About** — version, shortcuts, character credit, repository link.

### Translate a selection (Stage 2a)

1. Select text in any app (for example Yatsu Reader) — Comphi reads the X11 PRIMARY selection, falling back to the clipboard.
2. Press the global hotkey (default `Ctrl+Shift+K`; change it in **Settings → General** and click **Set**).
3. Comphi opens the bubble panel next to the character and streams the translation + nuance notes from the configured model.
4. The **language pair** dropdown switches the translation target and nuance language (Japanese → English, Japanese → Indonesian, Indonesian → English, Indonesian → Japanese, English → Indonesian, English → Japanese).
5. **Test capture** in Settings triggers the same capture flow without the hotkey.

By default the LLM is resolved from the local OpenCode setup: Comphi reads the active `model` and provider `baseURL` from `~/.config/opencode/opencode.json` and the API key from `~/.local/share/opencode/auth.json` (or `provider.<name>.options.apiKey`). The **Model** tab can override this with a custom OpenAI-compatible provider: it fetches the provider's `/models` list automatically from the Base URL + API key, saves the selected model, and stores typed API keys only in Comphi's local config (never in the repository). `Reset to OpenCode` clears those overrides.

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
- PixiJS 8.15+ texture GC (`autoGarbageCollect`) is disabled for the Live2D model's texture sources because `pixi-live2d-display` draws through its own WebGL path and does not update Pixi's new GC bookkeeping; otherwise the model turned into a black silhouette after ~90 seconds.

## Credits & asset licenses

- **Zundamon** (Live2D sample model): illustration by 坂本アヒル (Sakamoto Ahiru) · modeling by Live2D Inc. — subject to the Live2D Free Material License / sample data terms and the Tohoku Zunko Project character guidelines; see `public/models/zundamon/ReadMe.txt`. Individuals and small businesses may use it commercially; medium/large businesses are limited to private testing.
- Project code license: not chosen yet.

## Docs & translations

Internal PRD and progress notes live in the private `.docs/` folder (git-ignored).
English is the primary documentation language; Indonesian and Japanese versions will follow.
