import { Application, Assets, Ticker } from 'pixi.js';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { currentMonitor, getCurrentWindow, primaryMonitor } from '@tauri-apps/api/window';
import { PhysicalPosition } from '@tauri-apps/api/dpi';
import { register as registerShortcut, unregister as unregisterShortcut } from '@tauri-apps/plugin-global-shortcut';
import './style.css';
import {
  CHARACTER_STATES,
  STATE_LABEL,
  type AppConfig,
  type CharacterSource,
  type CharacterStateName,
  type CharacterSummary,
  type ModelSettingsInfo,
  type ReactionInfo,
  type SettingsAction,
  type SettingsSnapshot,
} from './character/types';
import { listCharacters, loadCharacter, pickCharacterId, BUILTIN_ID } from './character/manifest';
import { createLive2DCharacter, type Live2DCharacter } from './character/live2d';
import { PetController } from './character/controller';

const STORAGE_KEY = 'comphi.config';
const DEFAULT_HOTKEY = 'Ctrl+Shift+K';
const DEFAULT_CAPTURE_MODE = 'select';
const DEFAULT_LANGUAGE_PAIR = 'ja-en';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

const stageEl = $('stage');
const loadingEl = $('loading');
const settingsBtn = $<HTMLButtonElement>('settingsBtn');

let app: Application | null = null;
let canvasEl: HTMLCanvasElement | null = null;
let character: Live2DCharacter | null = null;
let controller: PetController | null = null;
let source: CharacterSource | null = null;
let summaries: CharacterSummary[] = [];
let charactersDir: string | null = null;
let config: AppConfig = {};
let switching = false;

let registeredHotkey: string | null = null;
let panelWindow: WebviewWindow | null = null;
let settingsWindow: WebviewWindow | null = null;
let settingsPositioned = false;
let capturing = false;
let modelInfo: ModelSettingsInfo | null = null;

let statusText = 'Starting…';
let statusClass = '';
let activeState: CharacterStateName = 'idle';
let activeMotion: string | null = null;
let activeExpression: string | null = null;
let perfText = 'FPS –';
let rendererText = 'WebGL –';
let sizeText = '';

// ---------------------------------------------------------------------------
// Status + snapshot for the settings window
// ---------------------------------------------------------------------------

function setStatus(text: string, cls = ''): void {
  statusText = text;
  statusClass = cls;
  emitSettingsState();
}

function fail(message: string, err?: unknown): void {
  console.error('[comphi]', message, err);
  loadingEl.hidden = false;
  loadingEl.classList.add('error');
  loadingEl.textContent = message;
  setStatus(message, 'error');
}

function isCharacterState(value: unknown): value is CharacterStateName {
  return typeof value === 'string' && (CHARACTER_STATES as string[]).includes(value);
}

function emitPerf(): void {
  if (!isTauri()) return;
  void emit('settings:perf', { perf: perfText, renderer: rendererText, size: sizeText });
}

function emitSettingsState(): void {
  if (!isTauri()) return;
  const snapshot: SettingsSnapshot = {
    status: statusText,
    statusClass,
    characters: summaries.map((c) => ({ id: c.id, name: c.name, source: c.source })),
    selectedCharacterId: source?.id ?? config.selected_character ?? null,
    characterName: character?.manifest.name || source?.manifest.name || '',
    credit: character?.manifest.credit || '',
    charactersDir,
    states: CHARACTER_STATES.map((id) => ({ id, label: STATE_LABEL[id], active: id === activeState })),
    stateNow: STATE_LABEL[activeState],
    motions: character?.motions ?? [],
    expressions: character?.expressions ?? [],
    activeMotion,
    activeExpression,
    hotkey: config.hotkey || DEFAULT_HOTKEY,
    captureMode: currentCaptureMode(),
    languagePair: currentLanguagePair(),
    perf: perfText,
    renderer: rendererText,
    size: sizeText,
  };
  void emit('settings:state', snapshot);
}

// ---------------------------------------------------------------------------
// Config (Rust file; only patch our own keys so the settings window can own model keys)
// ---------------------------------------------------------------------------

async function loadConfig(): Promise<AppConfig> {
  if (isTauri()) {
    try {
      return await invoke<AppConfig>('get_config');
    } catch (err) {
      console.warn('[comphi] gagal membaca config', err);
      return {};
    }
  }
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') as AppConfig;
  } catch {
    return {};
  }
}

async function patchConfig(patch: Partial<AppConfig>): Promise<void> {
  config = { ...config, ...patch };
  if (isTauri()) {
    try {
      const updated = await invoke<AppConfig>('patch_config', { patch });
      config = { ...config, ...updated };
    } catch (err) {
      console.warn('[comphi] gagal menyimpan config', err);
    }
    return;
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// Model + panel + capture
// ---------------------------------------------------------------------------

function currentCaptureMode(): 'select' | 'ocr' {
  return config.capture_mode === 'ocr' ? 'ocr' : DEFAULT_CAPTURE_MODE;
}

function currentLanguagePair(): string {
  return config.language_pair || DEFAULT_LANGUAGE_PAIR;
}

function modelLabel(): string {
  return modelInfo?.modelFull || config.model || 'OpenCode model';
}

async function refreshModelInfo(): Promise<void> {
  if (!isTauri()) return;
  try {
    modelInfo = await invoke<ModelSettingsInfo>('get_model_settings');
  } catch (err) {
    modelInfo = null;
    console.warn('[comphi] gagal membaca setting model', err);
  }
}

async function getPanelWindow(): Promise<WebviewWindow | null> {
  if (!isTauri()) return null;
  if (!panelWindow) panelWindow = await WebviewWindow.getByLabel('panel');
  return panelWindow;
}

async function showPanel(): Promise<WebviewWindow | null> {
  const panel = await getPanelWindow();
  if (!panel) return null;
  try {
    const petWin = getCurrentWindow();
    const [pos, petSize, mon] = await Promise.all([
      petWin.outerPosition(),
      petWin.outerSize(),
      currentMonitor().catch(() => null),
    ]);
    const monitor = mon ?? (await primaryMonitor().catch(() => null));
    // Fixed panel window size (see tauri.conf.json); hidden-window outerSize is unreliable.
    const pw = 424;
    const ph = 470;
    let x = pos.x - pw - 8;
    let y = pos.y + petSize.height - ph - 8;
    if (monitor?.workArea) {
      const wa = monitor.workArea;
      const minX = wa.position.x + 8;
      const maxX = Math.max(minX, wa.position.x + wa.size.width - pw - 8);
      const minY = wa.position.y + 8;
      const maxY = Math.max(minY, wa.position.y + wa.size.height - ph - 8);
      if (x < minX) x = pos.x + petSize.width + 8;
      if (x > maxX) x = maxX;
      if (x < minX) x = minX;
      y = Math.min(Math.max(y, minY), maxY);
    }
    await panel.setPosition(new PhysicalPosition(Math.round(x), Math.round(y))).catch(() => undefined);
    await panel.show();
  } catch (err) {
    console.warn('[comphi] gagal menampilkan panel', err);
  }
  return panel;
}

async function hidePanel(): Promise<void> {
  const panel = await getPanelWindow();
  if (panel) await panel.hide().catch(() => undefined);
}

async function showBubbleError(message: string): Promise<void> {
  if (!isTauri()) {
    setStatus(message, 'error');
    return;
  }
  controller?.setState('idle');
  await showPanel();
  await emit('bubble:begin', {
    quote: `Select text in any app, then press ${config.hotkey || DEFAULT_HOTKEY}.`,
    languagePair: currentLanguagePair(),
    model: modelLabel(),
  });
  await emit('bubble:error', { message });
}

async function runTranslate(text: string): Promise<void> {
  const pair = currentLanguagePair();
  // Stop wander first so the panel is positioned next to a stationary pet.
  controller?.setState('think');
  if (isTauri()) {
    await showPanel();
    await emit('bubble:begin', { quote: text, languagePair: pair, model: modelLabel() });
  }
  try {
    const result = await invoke<string>('translate_text', {
      payload: { text, languagePair: pair },
    });
    if (isTauri()) await emit('bubble:done', { text: result });
    controller?.setState('talk');
    window.setTimeout(() => {
      if (controller?.state === 'talk') controller?.setState('idle');
    }, 3500);
    setStatus('Translation finished.', 'ok');
  } catch (err) {
    const message = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
    console.error('[comphi] translate gagal', message);
    if (isTauri()) await emit('bubble:error', { message });
    controller?.setState('idle');
    setStatus('Translation failed: ' + message, 'error');
  }
}

async function triggerCapture(): Promise<void> {
  if (capturing) return;
  capturing = true;
  try {
    if (!isTauri()) {
      setStatus('Capture is only available in the Tauri app.', 'error');
      return;
    }
    if (currentCaptureMode() === 'ocr') {
      await showBubbleError('Screenshot OCR is not implemented in this build yet — use Select mode for now.');
      return;
    }
    let text = '';
    try {
      text = await invoke<string>('read_selection');
    } catch (err) {
      await showBubbleError(typeof err === 'string' ? err : String(err));
      return;
    }
    await runTranslate(text);
  } finally {
    capturing = false;
  }
}

async function applyHotkey(nextRaw: string, persist = true, silent = false): Promise<boolean> {
  const next = nextRaw.trim() || DEFAULT_HOTKEY;
  if (!isTauri()) {
    config.hotkey = next;
    return true;
  }
  try {
    if (registeredHotkey) {
      await unregisterShortcut(registeredHotkey).catch(() => undefined);
      registeredHotkey = null;
    }
    await registerShortcut(next, (event) => {
      if (event.state === 'Pressed') void triggerCapture();
    });
    registeredHotkey = next;
    if (persist) await patchConfig({ hotkey: next });
    if (!silent) setStatus(`Hotkey active: ${next}`, 'ok');
    return true;
  } catch (err) {
    const msg = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
    if (!silent) setStatus('Failed to register hotkey: ' + msg, 'error');
    const prev = registeredHotkey || config.hotkey || DEFAULT_HOTKEY;
    if (prev && prev !== next) {
      try {
        await registerShortcut(prev, (event) => {
          if (event.state === 'Pressed') void triggerCapture();
        });
        registeredHotkey = prev;
      } catch {
        /* ignore restore failure */
      }
    }
    return false;
  }
}

// ---------------------------------------------------------------------------
// Settings window + actions
// ---------------------------------------------------------------------------

async function showSettingsWindow(): Promise<void> {
  if (!isTauri()) return;
  if (!settingsWindow) settingsWindow = await WebviewWindow.getByLabel('settings');
  if (!settingsWindow) return;
  try {
    if (!settingsPositioned) {
      await settingsWindow.center();
      settingsPositioned = true;
    }
    await settingsWindow.show();
    await settingsWindow.setFocus();
  } catch (err) {
    console.warn('[comphi] gagal menampilkan settings', err);
  }
  await emit('settings:shown');
  emitSettingsState();
}

function resetTalkState(): void {
  if (controller?.state === 'talk' || controller?.state === 'think') controller.setState('idle');
}

async function handleSettingsAction(action: SettingsAction): Promise<void> {
  switch (action.type) {
    case 'apply-hotkey':
      await applyHotkey(String(action.hotkey ?? ''));
      break;
    case 'set-capture-mode':
      await patchConfig({ capture_mode: action.mode === 'ocr' ? 'ocr' : 'select' });
      setStatus(`Capture mode: ${currentCaptureMode()}`, 'ok');
      break;
    case 'set-language-pair':
      await patchConfig({ language_pair: String(action.pair || DEFAULT_LANGUAGE_PAIR) });
      setStatus(`Language: ${currentLanguagePair()}`, 'ok');
      break;
    case 'test-capture':
      void triggerCapture();
      break;
    case 'close-bubble':
      await hidePanel();
      resetTalkState();
      break;
    case 'select-character':
      if (typeof action.id === 'string' && action.id && action.id !== source?.id) {
        await loadAndShowCharacter(action.id, false);
      }
      break;
    case 'refresh-characters':
      await refreshCharacterList();
      setStatus('Character list reloaded.', 'ok');
      break;
    case 'random-reaction':
      if (controller) highlightReaction(controller.triggerReaction());
      break;
    case 'reset-expression':
      character?.resetExpression();
      activeExpression = null;
      emitSettingsState();
      setStatus('Expression reset.', 'ok');
      break;
    case 'set-state':
      if (isCharacterState(action.state)) controller?.setState(action.state);
      break;
    case 'play-motion':
      if (typeof action.motion === 'string' && character) {
        character.playMotion(action.motion);
        activeMotion = action.motion;
        emitSettingsState();
      }
      break;
    case 'play-expression':
      if (typeof action.expression === 'string' && character) {
        character.playExpression(action.expression);
        activeExpression = action.expression;
        emitSettingsState();
      }
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Character loading / state callbacks
// ---------------------------------------------------------------------------

function highlightMotion(label?: string): void {
  activeMotion = label ?? null;
  emitSettingsState();
}

function highlightExpression(name?: string): void {
  activeExpression = name ?? null;
  emitSettingsState();
}

function highlightReaction(info: ReactionInfo): void {
  if (info.motion) activeMotion = info.motion;
  if (info.expression) activeExpression = info.expression;
  emitSettingsState();
}

function onStateChange(state: CharacterStateName, info: ReactionInfo): void {
  activeState = state;
  if (info.motion) activeMotion = info.motion;
  if (info.expression) activeExpression = info.expression;
  emitSettingsState();
}

function fitCharacter(): void {
  if (!app || !character) return;
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (app.screen.width !== width || app.screen.height !== height) {
    app.renderer.resize(width, height);
  }
  character.fit(width, height, 0);
  sizeText = `${width}×${height}`;
  emitPerf();
}

function disposeCurrentCharacter(): void {
  controller?.dispose();
  controller = null;
  character?.dispose();
  character = null;
  source?.cleanup();
  source = null;
}

async function loadAndShowCharacter(id: string, initial: boolean): Promise<void> {
  if (!app || !canvasEl || switching) return;
  switching = true;
  setStatus(`Loading ${id}…`);
  try {
    disposeCurrentCharacter();
    activeMotion = null;
    activeExpression = null;
    source = await loadCharacter(id);
    character = await createLive2DCharacter(app, source.modelUrl, source.manifest);
    fitCharacter();

    const ctrl = new PetController(character, canvasEl, {
      onStateChange,
      onPositionChange: (x, y) => {
        void patchConfig({ window_x: x, window_y: y });
      },
    });
    controller = ctrl;

    character.l2d.on('pointertap', () => {
      if (!controller || controller.isDragging) return;
      highlightReaction(controller.triggerReaction());
    });

    await ctrl.initWindow(config, initial);
    ctrl.setAutoWander(true);
    ctrl.setState('idle');

    await patchConfig({ selected_character: source.id });

    loadingEl.hidden = true;
    setStatus(`${source.manifest.name || source.id} ready — click for reactions, drag to move.`, 'ok');
    console.log('[comphi] character loaded', {
      id: source.id,
      motions: character.motions.length,
      expressions: character.expressions.length,
    });
  } catch (err) {
    console.error('[comphi] gagal memuat karakter', id, err);
    if (id !== BUILTIN_ID && summaries.some((c) => c.id === BUILTIN_ID)) {
      setStatus(`Failed to load '${id}', falling back to ${BUILTIN_ID}.`, 'error');
      switching = false;
      await loadAndShowCharacter(BUILTIN_ID, initial);
      return;
    }
    fail('Failed to load character: ' + (err instanceof Error ? err.message : String(err)), err);
  } finally {
    switching = false;
  }
}

async function refreshCharacterList(): Promise<void> {
  const result = await listCharacters();
  summaries = result.characters;
  charactersDir = result.dir;
  emitSettingsState();
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function boot(): Promise<void> {
  if (!(window as unknown as { Live2DCubismCore?: unknown }).Live2DCubismCore) {
    fail('Live2DCubismCore did not load — check public/vendor/live2dcubismcore.min.js.');
    return;
  }

  try {
    await Assets.init();
    // Decode textures through HTMLImageElement instead of createImageBitmap: WebKitGTK's
    // createImageBitmap fails to decode from Tauri's custom protocol in production builds.
    Assets.setPreferences({ preferCreateImageBitmap: false, preferWorkers: false });

    canvasEl = document.createElement('canvas');
    canvasEl.id = 'live2d-canvas';
    stageEl.appendChild(canvasEl);

    app = new Application();
    await app.init({
      canvas: canvasEl,
      width: window.innerWidth,
      height: window.innerHeight,
      backgroundAlpha: 0,
      backgroundColor: 0x000000,
      antialias: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
    });

    // Transparency workaround (see private docs PROGRESS.md): pixi-live2d-display leaves
    // gl.clearColor(1,1,1,0) after its clipping-mask pass while Pixi's adaptor cache
    // believes it is [0,0,0,0]. Invalidate the cache before each render so Pixi
    // re-issues gl.clearColor(0,0,0,0).
    const rendererAny = app.renderer as unknown as {
      renderTarget?: { adaptor?: { _clearColorCache?: number[] } };
      runners?: { prerender?: { add: (item: { prerender: () => void }) => void } };
    };
    const adaptorAny = rendererAny.renderTarget?.adaptor;
    if (adaptorAny && typeof adaptorAny._clearColorCache === 'object') {
      adaptorAny._clearColorCache = [-1, -1, -1, -1];
    }
    rendererAny.runners?.prerender?.add({
      prerender: () => {
        if (adaptorAny) adaptorAny._clearColorCache = [-1, -1, -1, -1];
      },
    });

    sizeText = `${window.innerWidth}×${window.innerHeight}`;
    const gl = (app.renderer as unknown as { gl?: WebGL2RenderingContext }).gl;
    if (gl) {
      const dbgInfo = gl.getExtension('WEBGL_debug_renderer_info');
      const renderer = dbgInfo ? gl.getParameter(dbgInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      rendererText = String(renderer).slice(0, 38);
    }

    window.addEventListener('resize', () => fitCharacter());

    // FPS + footer updates (separate event so the settings panels are not re-rendered every second).
    let frames = 0;
    let last = performance.now();
    app.ticker.add(() => {
      frames++;
      const now = performance.now();
      if (now - last >= 1000) {
        perfText = `${frames} FPS`;
        frames = 0;
        last = now;
        emitPerf();
      }
    });

    settingsBtn.addEventListener('click', () => {
      void showSettingsWindow();
    });

    if (isTauri()) {
      void listen('settings:ready', () => emitSettingsState());
      void listen<SettingsAction>('settings:action', (event) => {
        void handleSettingsAction(event.payload);
      });
      void listen('settings:model-changed', () => {
        void refreshModelInfo();
      });
      void listen('bubble:closed', resetTalkState);
    }

    config = await loadConfig();
    config.hotkey = config.hotkey || DEFAULT_HOTKEY;
    config.capture_mode = config.capture_mode || DEFAULT_CAPTURE_MODE;
    config.language_pair = config.language_pair || DEFAULT_LANGUAGE_PAIR;

    const listed = await listCharacters();
    summaries = listed.characters;
    charactersDir = listed.dir;
    if (summaries.length === 0) {
      fail('No characters available to load.');
      return;
    }
    const initialId = pickCharacterId(config, summaries);
    await refreshModelInfo();
    await loadAndShowCharacter(initialId, true);
    await applyHotkey(config.hotkey, false, true);
  } catch (err) {
    fail('Failed to start Comphi: ' + (err instanceof Error ? err.message : String(err)), err);
  }
}

boot();
