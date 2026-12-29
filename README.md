# Comphi

A desktop companion for reading light novels: a chibi Live2D character that lives on your desktop, and (planned for Stage 2+) helps translate and explain the nuance of text you are reading through a compact bubble or a chatbox.

**Status: Stage 3** — desktop pet with custom Live2D characters (default: Ayumu mascot when installed, Zundamon fallback), character state machine, auto-wander, click reactions, window lift interaction, a compact right-side dock (Pomodoro timer, Study, Idle, gear), tight-fit pet window with a live Horizontal/Vertical frame padding setting, persisted settings (pet size `XS`–`L`, frame padding, vertical position, dock visibility, idle wander, Pomodoro), select-text + global hotkey → LLM bubble (streaming) with selectable language pairs, global editable soul persona, friendly chat inside the bubble panel (empty-selection hotkey) with persisted history across restarts, and a separate tabbed Settings window with provider/model management (OpenCode auto-read or custom OpenAI-compatible provider with `/models` auto-fetch). Screenshot OCR is next.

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

- The pet window is a transparent, frameless, always-on-top desktop overlay: just the character, its soft ground shadow, and a compact vertical dock on its right side. The window is tight-fit to the measured character silhouette (no huge transparent top/left margins, no clipped head/hair/arms/tail/feet) and resizes around the character as you change the frame padding.
- **Click** the character for a reaction; **click-hold then drag** to move it — dragging up lifts the character (the pet window itself rises as far as the work area allows, up to the very top of the screen, the shadow fades, and releasing drops it back with a small bounce), while dragging sideways walks the window left/right, also while it is on the floor. The lift and the sideways move are both clamped inside the work area of the monitor the pet is on, and the new X position is saved. Clicking without moving just plays a reaction.
- The character wanders along the monitor work area when idle (toggle **Idle** in the dock).
- Window position, selected character, Hotkey/capture/language, pet size, frame padding, vertical position, dock visibility, idle wander and Pomodoro settings are saved in `~/.config/com.raychi.comphi/config.json`; the global soul is saved separately in `soul.md`, and chat history in `chat-history.json` (both `0600`).
- The **dock** sits vertically on the right of the character, top to bottom: chevron toggle, Pomodoro timer, **Study**, **Idle**, gear (opens the Settings window). Click the chevron to collapse the dock to a small pill at the bottom-right; **Settings → General → Pet dock** hides it persistently. Size tokens shrink for the `XS` preset.
- Click the **gear in the dock** to open the separate **Settings** window with five tabs:
  - **General** — global hotkey, capture mode (`Select text + hotkey` / `Screenshot OCR`), language pair, **Pet size** (`XS`/`S`/`M`/`L` = 141×194/180×254/210×314/249×394px window at 0 frame padding, saved as `pet_size` in `config.json`; default `M`), **Pet frame** sliders **Horizontal** and **Vertical** (0–120px of extra transparent frame added on each side, default 12px each; live window resize while the character keeps its size and screen position, saved as `frame_pad_x`/`frame_pad_y`), **Pet position** slider (0–100% = top to bottom of the work area on the monitor the pet is currently on; dragging it moves the window live and saves `window_x`/`window_y`), **Pet dock** visibility toggle, **Pomodoro** work/break minutes and session count (defaults 25/5/4, saved in `config.json`), `Test capture`, `Open chat`, `Close bubble`, model summary.
  - **Character** — character picker + custom folder path, state buttons (`Idle`, `Walk`, `Think`, `Talk`, `Listen`, `Sleep`), `Random reaction` / `Reset expression`, motions and expressions.
  - **Soul** — global persona textarea (`soul.md`, saved with `600` permissions, default built-in persona), `Save soul`, `Reset to default` (deletes `soul.md`), plus `Open chat` and `Clear chat history`.
  - **Model** — provider preset (`OpenCode (auto-read)` or `Custom OpenAI-compatible`), Base URL, API key (masked; stored locally with `600` permissions when typed), `Check & load models` which calls `GET {base_url}/models` and populates the searchable model list, `Save model`, and `Reset to OpenCode`.
  - **About** — version, shortcuts, character credit, repository link.

### Dock: Pomodoro, Study, Idle

- **Pomodoro timer** — click to start/pause. When work time ends the timer switches to break and waits for you to start it; after the configured number of work sessions the cycle completes and resets, showing `Work session 1/N`. Work duration, break duration and session count live in **Settings → General → Pomodoro** (1–180 min work, 1–120 min break, 1–12 sessions). The running timer itself is in-memory only.
- **Study** — turns the character into the quiet `think` state (no wandering) and starts the Pomodoro timer; clicking again stops the timer and returns to idle. A small `study · think` chip appears over the character's feet.
- **Idle** — auto-wander on/off. Off makes the character stay where it is (the `idle · wander off` chip shows while the dock is open), and the setting persists in `config.json`.

### Translate a selection (Stage 2a)

1. Select text in any app (for example Yatsu Reader) — Comphi reads the X11 PRIMARY selection, falling back to the clipboard.
2. Press the global hotkey (default `Ctrl+Shift+K`; change it in **Settings → General** and click **Set**).
3. Comphi opens the bubble panel next to the character and streams the translation + nuance notes from the configured model. When nothing is selected (both PRIMARY and clipboard empty), the same hotkey opens the panel in **Chat** mode instead.
4. The **language pair** dropdown switches the translation target and nuance language (Japanese → English, Japanese → Indonesian, Indonesian → English, Indonesian → Japanese, English → Indonesian, English → Japanese).
5. **Test capture** in Settings triggers the same capture flow without the hotkey.

### Chat with the companion (Stage 3)

1. Press the global hotkey with **nothing selected** (both X11 PRIMARY and clipboard empty) to open the bubble panel in chat mode with the input focused. `Settings → Soul → Open chat` or `Settings → General → Open chat` does the same.
2. The reply streams into the panel in 1–3 short paragraphs, in the language you wrote in. Recent turns (last 20 messages) are sent as context so follow-ups work, and the pet enters `think` while waiting and `talk` while replying.
3. The **global soul** in `Settings → Soul` is the system prompt for chat and lightly colors translation nuance notes. It lives in `~/.config/com.raychi.comphi/soul.md` (`0600`); the default is an original Zundamon-ish reading companion. `Reset to default` removes the file.
4. Chat history is saved to `~/.config/com.raychi.comphi/chat-history.json` (`0600`), keeps the last 100 messages, and is restored when the app restarts. Clear it with **Clear chat** in the panel or `Settings → Soul → Clear chat history`.
5. Chat and translation share the same panel: while a translation is showing, the composer can be used for follow-up questions, and the current quote/translation/nuance is passed as extra context to the model.

By default the LLM is resolved from the local OpenCode setup: Comphi reads the active `model` and provider `baseURL` from `~/.config/opencode/opencode.json` and the API key from `~/.local/share/opencode/auth.json` (or `provider.<name>.options.apiKey`). The **Model** tab can override this with a custom OpenAI-compatible provider: it fetches the provider's `/models` list automatically from the Base URL + API key, saves the selected model, and stores typed API keys only in Comphi's local config (never in the repository). `Reset to OpenCode` clears those overrides. Chat uses the same resolved provider/model.

Chat, translation and the dock were verified live with the debug build on Linux (X11): streaming replies, follow-ups, restart persistence, translation + chat coexistence, pet size presets, tight-fit window with live frame padding (Horizontal/Vertical), dock collapse/hide, Pomodoro work → break → cycle reset, Study/Idle states, and window lift/drop with bounce.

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
