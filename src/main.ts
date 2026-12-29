import { Application, Assets, Ticker } from 'pixi.js';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { currentMonitor, getCurrentWindow, primaryMonitor } from '@tauri-apps/api/window';
import { PhysicalPosition, LogicalSize } from '@tauri-apps/api/dpi';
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
  type PetVerticalState,
  type ReactionInfo,
  type SettingsAction,
  type SettingsSnapshot,
} from './character/types';
import { listCharacters, loadCharacter, pickCharacterId, BUILTIN_ID } from './character/manifest';
import { createLive2DCharacter, type Live2DCharacter } from './character/live2d';
import { PetController, type LiftPhase, type LiftVisual } from './character/controller';

const STORAGE_KEY = 'comphi.config';
type PetSizeKey = 'xs' | 's' | 'm' | 'l';
interface PetSizePreset {
  /** Target visible character box inside the window (CSS px); constant across frame padding. */
  charWidth: number;
  charHeight: number;
  /** Dock width token, mirrored in src/style.css. */
  dockWidth: number;
}
// Base margins around the tight content (character box + dock). Horizontal frame padding is
// added on both sides; vertical frame padding is added above the character as headroom so the
// feet, shadow and dock stay anchored while the frame grows.
const PET_LAYOUT = { left: 6, top: 6, right: 6, bottom: 8, dockGap: 4 } as const;
// Character box aspect matches the pose-safe fit box (0.6426 for Zundamon: neutral silhouette
// plus outstretched arms/raised ears from expression poses). Width = height * aspect.
const PET_SIZES: Record<PetSizeKey, PetSizePreset> = {
  xs: { charWidth: 116, charHeight: 180, dockWidth: 36 },
  s: { charWidth: 154, charHeight: 240, dockWidth: 46 },
  m: { charWidth: 193, charHeight: 300, dockWidth: 46 },
  l: { charWidth: 244, charHeight: 380, dockWidth: 46 },
};
const DEFAULT_PET_SIZE: PetSizeKey = 'm';
const DEFAULT_FRAME_PAD_X = 12;
const DEFAULT_FRAME_PAD_Y = 12;
const MAX_FRAME_PAD = 120;
const DEFAULT_HOTKEY = 'Ctrl+Shift+K';
const DEFAULT_CAPTURE_MODE = 'select';
const DEFAULT_LANGUAGE_PAIR = 'ja-en';
const DEFAULT_POMODORO_WORK_MIN = 25;
const DEFAULT_POMODORO_BREAK_MIN = 5;
const DEFAULT_POMODORO_SESSIONS = 4;

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

const stageEl = $('stage');
const loadingEl = $('loading');
const settingsBtn = $<HTMLButtonElement>('settingsBtn');
const shadowEl = $('petShadow');
const stateChipEl = $('stateChip');
const dockToggleBtn = $<HTMLButtonElement>('dockToggle');
const timerBtn = $<HTMLButtonElement>('timerBtn');
const timerTimeEl = $('timerTime');
const timerPlayEl = $('timerPlay');
const studyBtn = $<HTMLButtonElement>('studyBtn');
const idleBtn = $<HTMLButtonElement>('idleBtn');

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
let petYTimer: number | null = null;
let petYQueued: number | null = null;

// Dock: study, Pomodoro, lift visual state (config remains the source of truth for persisted flags).
type PomodoroPhase = 'work' | 'break';
let studyOn = false;
let currentLiftPhase: LiftPhase = 'idle';
let pomodoroPhase: PomodoroPhase = 'work';
let pomodoroCompleted = 0;
let pomodoroSeconds = DEFAULT_POMODORO_WORK_MIN * 60;
let pomodoroRunning = false;
let pomodoroEndsAt = 0;
let pomodoroInterval: number | null = null;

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
    petSize: currentPetSize(),
    framePadX: currentFramePadX(),
    framePadY: currentFramePadY(),
    dockEnabled: currentDockEnabled(),
    idleWander: currentIdleWander(),
    pomodoroWorkMin: currentPomodoroWorkMin(),
    pomodoroBreakMin: currentPomodoroBreakMin(),
    pomodoroSessions: currentPomodoroSessions(),
    perf: perfText,
    renderer: rendererText,
    size: sizeText,
  };
  void emit('settings:state', snapshot);
}

/** Push the pet window's current Y (0–100% of its work area) to the Settings slider. */
async function emitPetVertical(): Promise<void> {
  if (!isTauri() || !controller) return;
  const percent = await controller.readYPercent();
  if (percent === null) return;
  void emit<PetVerticalState>('settings:pet-y', { percent });
}

/**
 * Settings slider → pet window. Coalesce bursts of range `input` events so a drag does not
 * flood the window with setPosition calls; only the latest percent is applied.
 */
function schedulePetVertical(raw: unknown): void {
  const value = Number(raw);
  if (!Number.isFinite(value)) return;
  petYQueued = Math.min(100, Math.max(0, Math.round(value)));
  if (petYTimer !== null) return;
  petYTimer = window.setTimeout(() => {
    petYTimer = null;
    const percent = petYQueued;
    petYQueued = null;
    if (percent !== null) void applyPetVertical(percent);
  }, 30);
}

async function applyPetVertical(percent: number): Promise<void> {
  if (!controller) return;
  const placed = await controller.moveToYPercent(percent);
  if (!placed) return;
  await patchConfig({ window_x: placed.x, window_y: placed.y });
  await emitPetVertical();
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

function isPetSizeKey(value: unknown): value is PetSizeKey {
  return value === 'xs' || value === 's' || value === 'm' || value === 'l';
}

function currentPetSize(): PetSizeKey {
  return isPetSizeKey(config.pet_size) ? config.pet_size : DEFAULT_PET_SIZE;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (value === null || value === undefined || value === '') return fallback;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function currentDockEnabled(): boolean {
  return config.dock_enabled !== false;
}

function currentIdleWander(): boolean {
  return config.idle_wander !== false;
}

function currentPomodoroWorkMin(): number {
  return clampInt(config.pomodoro_work_min, DEFAULT_POMODORO_WORK_MIN, 1, 180);
}

function currentPomodoroBreakMin(): number {
  return clampInt(config.pomodoro_break_min, DEFAULT_POMODORO_BREAK_MIN, 1, 120);
}

function currentPomodoroSessions(): number {
  return clampInt(config.pomodoro_sessions, DEFAULT_POMODORO_SESSIONS, 1, 12);
}

function currentFramePadX(): number {
  return clampInt(config.frame_pad_x, DEFAULT_FRAME_PAD_X, 0, MAX_FRAME_PAD);
}

function currentFramePadY(): number {
  return clampInt(config.frame_pad_y, DEFAULT_FRAME_PAD_Y, 0, MAX_FRAME_PAD);
}

/** Window size = tight content (character box + right dock + base margins) + frame padding. */
function frameSizeFor(size: PetSizeKey): { width: number; height: number } {
  const preset = PET_SIZES[size];
  const padX = currentFramePadX();
  const padY = currentFramePadY();
  return {
    width: PET_LAYOUT.left + preset.charWidth + PET_LAYOUT.dockGap + preset.dockWidth + PET_LAYOUT.right + padX * 2,
    height: PET_LAYOUT.top + preset.charHeight + PET_LAYOUT.bottom + padY,
  };
}

function applyFramePaddingCss(padX: number, padY: number): void {
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--frame-pad-x', `${padX}px`);
  rootStyle.setProperty('--frame-pad-y', `${padY}px`);
}

async function applyPetSize(raw: unknown, persist = true, silent = false): Promise<void> {
  const size = isPetSizeKey(raw) ? raw : DEFAULT_PET_SIZE;
  const frame = frameSizeFor(size);
  document.documentElement.dataset.petSize = size;
  if (persist) await patchConfig({ pet_size: size });
  else config.pet_size = size;
  if (isTauri() && controller) {
    await controller.resizeWindow(frame.width, frame.height);
    fitCharacter();
  }
  if (!silent) {
    setStatus(isTauri() ? `Pet size: ${size.toUpperCase()} (${frame.width}×${frame.height})` : `Pet size: ${size.toUpperCase()} (browser preview)`, 'ok');
  }
  emitSettingsState();
  void emitPetVertical();
}

let framePadTimer: number | null = null;
let framePadQueued: { x: number; y: number } | null = null;

function scheduleFramePadding(rawX: unknown, rawY: unknown): void {
  const nx = clampInt(rawX, currentFramePadX(), 0, MAX_FRAME_PAD);
  const ny = clampInt(rawY, currentFramePadY(), 0, MAX_FRAME_PAD);
  framePadQueued = { x: nx, y: ny };
  if (framePadTimer !== null) return;
  framePadTimer = window.setTimeout(() => {
    framePadTimer = null;
    const next = framePadQueued;
    framePadQueued = null;
    if (next) void applyFramePadding(next.x, next.y);
  }, 30);
}

async function applyFramePadding(rawX: unknown, rawY: unknown, persist = true): Promise<void> {
  const padX = clampInt(rawX, currentFramePadX(), 0, MAX_FRAME_PAD);
  const padY = clampInt(rawY, currentFramePadY(), 0, MAX_FRAME_PAD);
  if (persist) await patchConfig({ frame_pad_x: padX, frame_pad_y: padY });
  else {
    config.frame_pad_x = padX;
    config.frame_pad_y = padY;
  }
  applyFramePaddingCss(padX, padY);
  if (isTauri() && controller) {
    const frame = frameSizeFor(currentPetSize());
    await controller.resizeWindow(frame.width, frame.height);
    fitCharacter();
  }
  emitSettingsState();
  void emitPetVertical();
}

async function applyDockEnabled(enabled: boolean, persist = true, silent = false): Promise<void> {
  if (persist) await patchConfig({ dock_enabled: enabled });
  else config.dock_enabled = enabled;
  document.body.classList.toggle('bar-off', !enabled);
  dockToggleBtn.setAttribute('aria-expanded', String(enabled));
  dockToggleBtn.title = enabled ? 'Hide dock' : 'Show dock';
  if (!silent) setStatus(enabled ? 'Dock shown.' : 'Dock hidden.', 'ok');
  emitSettingsState();
}

async function applyIdleWander(enabled: boolean, persist = true, silent = false): Promise<void> {
  if (persist) await patchConfig({ idle_wander: enabled });
  else config.idle_wander = enabled;
  controller?.setAutoWander(enabled);
  paintDockState();
  if (!silent) setStatus(enabled ? 'Idle auto-wander on.' : 'Idle auto-wander off.', 'ok');
  emitSettingsState();
}

function paintTimer(): void {
  const mins = String(Math.floor(pomodoroSeconds / 60)).padStart(2, '0');
  const secs = String(pomodoroSeconds % 60).padStart(2, '0');
  timerTimeEl.textContent = `${mins}:${secs}`;
  timerBtn.classList.toggle('running', pomodoroRunning);
  timerBtn.classList.toggle('break', pomodoroPhase === 'break');
  timerPlayEl.textContent = pomodoroRunning ? '❚❚' : '▶';
  const total = currentPomodoroSessions();
  if (pomodoroPhase === 'work') {
    const sessionNo = Math.min(total, pomodoroCompleted + 1);
    timerBtn.title = `Work session ${sessionNo}/${total} — click ${pomodoroRunning ? 'pause' : 'start'}`;
  } else {
    timerBtn.title = `Break — click ${pomodoroRunning ? 'pause' : 'start'}`;
  }
}

function stopPomodoroInterval(): void {
  if (pomodoroInterval !== null) {
    window.clearInterval(pomodoroInterval);
    pomodoroInterval = null;
  }
}

function finishPomodoroPhase(): void {
  stopPomodoroInterval();
  pomodoroRunning = false;
  if (pomodoroPhase === 'work') {
    pomodoroCompleted += 1;
    const total = currentPomodoroSessions();
    if (pomodoroCompleted >= total) {
      pomodoroCompleted = 0;
      pomodoroPhase = 'work';
      pomodoroSeconds = currentPomodoroWorkMin() * 60;
      setStatus('Pomodoro cycle complete.', 'ok');
    } else {
      pomodoroPhase = 'break';
      pomodoroSeconds = currentPomodoroBreakMin() * 60;
      setStatus(`Pomodoro break ready (${currentPomodoroBreakMin()} min) — press start.`, 'ok');
    }
  } else {
    pomodoroPhase = 'work';
    pomodoroSeconds = currentPomodoroWorkMin() * 60;
    setStatus('Pomodoro break done — press start for the next work session.', 'ok');
  }
  paintTimer();
}

function tickPomodoro(): void {
  if (!pomodoroRunning) return;
  const remainingMs = pomodoroEndsAt - Date.now();
  if (remainingMs <= 0) {
    pomodoroSeconds = 0;
    paintTimer();
    finishPomodoroPhase();
    return;
  }
  const secs = Math.max(0, Math.ceil(remainingMs / 1000));
  if (secs !== pomodoroSeconds) {
    pomodoroSeconds = secs;
    paintTimer();
  }
}

function setPomodoroRunning(on: boolean): void {
  if (on === pomodoroRunning) {
    paintTimer();
    return;
  }
  if (on) {
    if (pomodoroSeconds <= 0) {
      pomodoroSeconds = (pomodoroPhase === 'work' ? currentPomodoroWorkMin() : currentPomodoroBreakMin()) * 60;
    }
    pomodoroRunning = true;
    pomodoroEndsAt = Date.now() + pomodoroSeconds * 1000;
    stopPomodoroInterval();
    pomodoroInterval = window.setInterval(tickPomodoro, 250);
  } else {
    const remaining = Math.ceil((pomodoroEndsAt - Date.now()) / 1000);
    pomodoroSeconds = Math.max(0, Math.min(pomodoroSeconds, remaining));
    pomodoroRunning = false;
    stopPomodoroInterval();
  }
  paintTimer();
}

function resetPomodoroFromConfig(): void {
  stopPomodoroInterval();
  pomodoroRunning = false;
  pomodoroPhase = 'work';
  pomodoroCompleted = 0;
  pomodoroSeconds = currentPomodoroWorkMin() * 60;
  paintTimer();
}

async function applyPomodoroSettings(rawWork: unknown, rawBreak: unknown, rawSessions: unknown, persist = true): Promise<void> {
  const work = clampInt(rawWork, currentPomodoroWorkMin(), 1, 180);
  const brk = clampInt(rawBreak, currentPomodoroBreakMin(), 1, 120);
  const sessions = clampInt(rawSessions, currentPomodoroSessions(), 1, 12);
  if (persist) {
    await patchConfig({
      pomodoro_work_min: work,
      pomodoro_break_min: brk,
      pomodoro_sessions: sessions,
    });
  } else {
    config.pomodoro_work_min = work;
    config.pomodoro_break_min = brk;
    config.pomodoro_sessions = sessions;
  }
  if (!pomodoroRunning) {
    pomodoroSeconds = (pomodoroPhase === 'work' ? work : brk) * 60;
  }
  pomodoroCompleted = Math.min(pomodoroCompleted, sessions);
  paintTimer();
  emitSettingsState();
}

function updateStateChip(): void {
  if (currentLiftPhase === 'pressed') stateChipEl.textContent = 'pressed';
  else if (currentLiftPhase === 'lifted') stateChipEl.textContent = 'lifted';
  else if (currentLiftPhase === 'falling') stateChipEl.textContent = 'falling';
  else if (currentLiftPhase === 'settle') stateChipEl.textContent = 'settle';
  else if (studyOn) stateChipEl.textContent = 'study · think';
  else if (!currentIdleWander()) stateChipEl.textContent = 'idle · wander off';
  else stateChipEl.textContent = 'idle';
}

function paintDockState(): void {
  studyBtn.classList.toggle('active', studyOn);
  studyBtn.setAttribute('aria-pressed', String(studyOn));
  idleBtn.setAttribute('aria-pressed', String(currentIdleWander()));
  document.body.classList.toggle('studying', studyOn);
  document.body.classList.toggle('state-visible', studyOn || !currentIdleWander());
  updateStateChip();
}

async function toggleStudy(): Promise<void> {
  studyOn = !studyOn;
  if (studyOn) {
    controller?.setState('think');
    if (!pomodoroRunning) setPomodoroRunning(true);
  } else {
    setPomodoroRunning(false);
    controller?.setState('idle');
    if (controller) controller.setAutoWander(currentIdleWander());
  }
  paintDockState();
  setStatus(studyOn ? 'Study mode on.' : 'Study mode off.', 'ok');
}

function handleLiftVisual(visual: LiftVisual): void {
  currentLiftPhase = visual.phase;
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--lift-tilt', `${visual.tilt.toFixed(2)}deg`);
  rootStyle.setProperty('--lift-sx', visual.scaleX.toFixed(3));
  rootStyle.setProperty('--lift-sy', visual.scaleY.toFixed(3));
  const k = visual.maxLift > 0 ? Math.min(1, Math.max(0, visual.lift / visual.maxLift)) : 0;
  shadowEl.style.setProperty('--shadow-opacity', (0.55 * Math.max(0, 1 - k * 2.4)).toFixed(3));
  shadowEl.style.setProperty('--shadow-blur', `${(5 + k * 6).toFixed(1)}px`);
  document.body.classList.toggle('dragging', visual.phase === 'pressed' || visual.phase === 'lifted');
  document.body.classList.toggle('falling', visual.phase === 'falling' || visual.phase === 'settle');
  document.body.classList.toggle('lifted', visual.lift > 8);
  updateStateChip();
}

function restingState(): CharacterStateName {
  return studyOn ? 'think' : 'idle';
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

async function showPanel(focus = false): Promise<WebviewWindow | null> {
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
    if (focus) await panel.setFocus().catch(() => undefined);
  } catch (err) {
    console.warn('[comphi] gagal menampilkan panel', err);
  }
  return panel;
}

async function openChat(): Promise<void> {
  if (!isTauri()) return;
  const panel = await showPanel(true);
  if (!panel) return;
  await emit('chat:open');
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
  controller?.setState(restingState());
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
    pulseTalkState();
    setStatus('Translation finished.', 'ok');
  } catch (err) {
    const message = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
    console.error('[comphi] translate gagal', message);
    if (isTauri()) await emit('bubble:error', { message });
    controller?.setState(restingState());
    setStatus('Translation failed: ' + message, 'error');
  }
}

let talkResetTimer: number | null = null;

function pulseTalkState(): void {
  controller?.setState('talk');
  if (talkResetTimer !== null) window.clearTimeout(talkResetTimer);
  talkResetTimer = window.setTimeout(() => {
    talkResetTimer = null;
    if (controller?.state === 'talk') controller?.setState(restingState());
  }, 3500);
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
    let text: string | null = null;
    try {
      text = await invoke<string | null>('read_selection');
    } catch (err) {
      await showBubbleError(typeof err === 'string' ? err : String(err));
      return;
    }
    if (!text || !text.trim()) {
      await openChat();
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
  void emitPetVertical();
}

function resetTalkState(): void {
  if (talkResetTimer !== null) {
    window.clearTimeout(talkResetTimer);
    talkResetTimer = null;
  }
  const target = restingState();
  if (controller && controller.state !== target && (controller.state === 'talk' || controller.state === 'think')) {
    controller.setState(target);
  }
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
    case 'set-pet-size':
      await applyPetSize(action.size);
      break;
    case 'set-pet-y':
      schedulePetVertical(action.percent);
      break;
    case 'set-frame-padding':
      scheduleFramePadding(action.padX, action.padY);
      break;
    case 'set-dock-enabled':
      await applyDockEnabled(action.enabled === true, true);
      break;
    case 'set-pomodoro-settings':
      await applyPomodoroSettings(action.workMin, action.breakMin, action.sessions, true);
      break;
    case 'test-capture':
      void triggerCapture();
      break;
    case 'close-bubble':
      await hidePanel();
      resetTalkState();
      break;
    case 'open-chat':
      await openChat();
      break;
    case 'clear-chat':
      try {
        await invoke('clear_chat_history');
        if (isTauri()) await emit('chat:cleared');
        setStatus('Chat history cleared.', 'ok');
      } catch (err) {
        setStatus('Failed to clear chat history: ' + (typeof err === 'string' ? err : String(err)), 'error');
      }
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
  // The character box dimensions come from the preset, never from the window size: frame
  // padding grows/shrinks the window around the character without rescaling it.
  const preset = PET_SIZES[currentPetSize()];
  const padX = currentFramePadX();
  const padY = currentFramePadY();
  const charX = PET_LAYOUT.left + padX;
  const charY = PET_LAYOUT.top + padY;
  const charWidth = Math.max(1, preset.charWidth);
  const charHeight = Math.max(1, preset.charHeight);
  character.fit({ x: charX, y: charY, width: charWidth, height: charHeight });
  document.documentElement.style.setProperty('--char-center-x', `${(charX + charWidth / 2).toFixed(1)}px`);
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
    (window as any).__dbg = { app, character };
    fitCharacter();

    const ctrl = new PetController(character, canvasEl, {
      onStateChange,
      onPositionChange: (x, y) => {
        void patchConfig({ window_x: x, window_y: y });
        void emitPetVertical();
      },
      onLiftVisual: handleLiftVisual,
      onTap: () => {
        if (!controller || controller.isDragging) return;
        highlightReaction(controller.triggerReaction());
      },
    });
    controller = ctrl;

    await ctrl.initWindow(config, initial);
    if (initial) await applyPetSize(currentPetSize(), true, true);
    ctrl.setAutoWander(currentIdleWander());
    ctrl.setState(restingState());

    await patchConfig({ selected_character: source.id });

    loadingEl.hidden = true;
    setStatus(`${source.manifest.name || source.id} ready — click for reactions, drag up to lift.`, 'ok');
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
    dockToggleBtn.addEventListener('click', () => {
      void applyDockEnabled(!currentDockEnabled(), true);
    });
    timerBtn.addEventListener('click', () => setPomodoroRunning(!pomodoroRunning));
    studyBtn.addEventListener('click', () => {
      void toggleStudy();
    });
    idleBtn.addEventListener('click', () => {
      void applyIdleWander(!currentIdleWander(), true);
    });

    if (isTauri()) {
      void listen('settings:ready', () => {
        emitSettingsState();
        void emitPetVertical();
      });
      void listen<SettingsAction>('settings:action', (event) => {
        void handleSettingsAction(event.payload);
      });
      void listen('settings:model-changed', () => {
        void refreshModelInfo();
      });
      void listen('bubble:closed', resetTalkState);
      void listen('chat:started', () => {
        if (talkResetTimer !== null) {
          window.clearTimeout(talkResetTimer);
          talkResetTimer = null;
        }
        controller?.setState('think');
      });
      void listen('chat:done', () => pulseTalkState());
      void listen('chat:error', () => {
        if (controller?.state === 'think') controller?.setState(restingState());
      });
    }

    config = await loadConfig();
    config.hotkey = config.hotkey || DEFAULT_HOTKEY;
    config.capture_mode = config.capture_mode || DEFAULT_CAPTURE_MODE;
    config.language_pair = config.language_pair || DEFAULT_LANGUAGE_PAIR;
    document.documentElement.dataset.petSize = currentPetSize();
    applyFramePaddingCss(currentFramePadX(), currentFramePadY());

    // Apply the saved pet size + frame padding before the controller restores the saved
    // position: the window starts at the default M size + default padding (tauri.conf.json),
    // and resizing after the restore would shift X/Y and make window_y drift on every restart.
    if (isTauri()) {
      const frame = frameSizeFor(currentPetSize());
      const win = getCurrentWindow();
      await win.setSize(new LogicalSize(frame.width, frame.height)).catch((err) => {
        console.warn('[comphi] gagal menerapkan ukuran awal', err);
      });
      // GTK applies the resize asynchronously; wait until outerSize reports it so the position
      // restore below does not clamp against the old window size.
      for (let attempt = 0; attempt < 15; attempt++) {
        const size = await win.outerSize().catch(() => null);
        if (size && Math.abs(size.width - frame.width) <= 2 && Math.abs(size.height - frame.height) <= 2) break;
        await new Promise((resolve) => window.setTimeout(resolve, 40));
      }
    }

    await applyDockEnabled(currentDockEnabled(), false, true);
    await applyIdleWander(currentIdleWander(), false, true);
    resetPomodoroFromConfig();
    paintDockState();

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
