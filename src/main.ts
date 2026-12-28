import { Application, Assets, Ticker } from 'pixi.js';
import { invoke, isTauri } from '@tauri-apps/api/core';
import './style.css';
import {
  CHARACTER_STATES,
  STATE_LABEL,
  type AppConfig,
  type CharacterSource,
  type CharacterStateName,
  type CharacterSummary,
  type ReactionInfo,
} from './character/types';
import { listCharacters, loadCharacter, pickCharacterId, BUILTIN_ID } from './character/manifest';
import { createLive2DCharacter, type Live2DCharacter } from './character/live2d';
import { PetController } from './character/controller';

const STORAGE_KEY = 'comphi.config';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

const stageEl = $('stage');
const loadingEl = $('loading');
const panelEl = $('devPanel');
const panelToggle = $<HTMLButtonElement>('panelToggle');
const panelClose = $<HTMLButtonElement>('panelClose');
const statusEl = $('status');
const modelNameEl = $('modelName');
const characterSelect = $<HTMLSelectElement>('characterSelect');
const refreshCharactersBtn = $<HTMLButtonElement>('refreshCharacters');
const characterMetaEl = $('characterMeta');
const charactersPathEl = $('charactersPath');
const statesEl = $('states');
const stateNowEl = $('stateNow');
const motionsEl = $('motions');
const expressionsEl = $('expressions');
const motionCountEl = $('motionCount');
const expressionCountEl = $('expressionCount');
const perfEl = $('perf');
const rendererEl = $('renderer');
const sizeEl = $('size');
const randomBtn = $<HTMLButtonElement>('randomBtn');
const resetBtn = $<HTMLButtonElement>('resetBtn');

let app: Application | null = null;
let canvasEl: HTMLCanvasElement | null = null;
let character: Live2DCharacter | null = null;
let controller: PetController | null = null;
let source: CharacterSource | null = null;
let summaries: CharacterSummary[] = [];
let charactersDir: string | null = null;
let config: AppConfig = {};
let switching = false;

function setStatus(text: string, cls = ''): void {
  statusEl.textContent = text;
  statusEl.className = 'status' + (cls ? ' ' + cls : '');
}

function fail(message: string, err?: unknown): void {
  console.error('[comphi]', message, err);
  loadingEl.hidden = false;
  loadingEl.classList.add('error');
  loadingEl.textContent = message;
  setStatus(message, 'error');
}

// ---------------------------------------------------------------------------
// Config (Rust file under app config dir; localStorage fallback in browser)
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

async function saveConfigNow(): Promise<void> {
  if (isTauri()) {
    try {
      await invoke('save_config', { config });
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
// Dev panel UI
// ---------------------------------------------------------------------------

function buildStateControls(): void {
  statesEl.innerHTML = '';
  for (const state of CHARACTER_STATES) {
    const b = document.createElement('button');
    b.dataset.state = state;
    b.textContent = STATE_LABEL[state];
    b.classList.toggle('active', state === 'idle');
    b.addEventListener('click', () => {
      if (!controller) return;
      controller.setState(state);
    });
    statesEl.appendChild(b);
  }
}

function markActive(container: HTMLElement, target: HTMLButtonElement, toggle = false): void {
  container.querySelectorAll('button.active').forEach((el) => {
    if (el !== target || toggle) el.classList.remove('active');
  });
  target.classList.add('active');
}

function highlightMotion(label?: string): void {
  motionsEl.querySelectorAll('button').forEach((el) => {
    el.classList.toggle('active', !!label && el.textContent === label);
  });
}

function highlightExpression(name?: string): void {
  expressionsEl.querySelectorAll('button').forEach((el) => {
    el.classList.toggle('active', !!name && (el as HTMLButtonElement).dataset.expression === name);
  });
}

function highlightReaction(info: ReactionInfo): void {
  if (info.motion) highlightMotion(info.motion);
  if (info.expression) highlightExpression(info.expression);
}

function onStateChange(state: CharacterStateName, info: ReactionInfo): void {
  statesEl.querySelectorAll('button').forEach((el) => {
    el.classList.toggle('active', (el as HTMLButtonElement).dataset.state === state);
  });
  stateNowEl.textContent = STATE_LABEL[state];
  if (info.motion) highlightMotion(info.motion);
  if (info.expression) highlightExpression(info.expression);
}

function buildCharacterControls(): void {
  if (!character) return;
  const manifest = character.manifest;
  modelNameEl.textContent = manifest.name || source?.id || 'Karakter';
  characterMetaEl.textContent = manifest.credit ? `· ${manifest.credit}` : '';
  characterMetaEl.title = manifest.credit || '';

  motionCountEl.textContent = `(${character.motions.length})`;
  expressionCountEl.textContent = `(${character.expressions.length})`;

  motionsEl.innerHTML = '';
  for (const label of character.motions) {
    const b = document.createElement('button');
    b.textContent = label;
    b.title = `motion ${label}`;
    b.addEventListener('click', () => {
      character?.playMotion(label);
      markActive(motionsEl, b);
    });
    motionsEl.appendChild(b);
  }

  expressionsEl.innerHTML = '';
  for (const name of character.expressions) {
    const b = document.createElement('button');
    b.textContent = name.replace(/^exp_/, '');
    b.title = name;
    b.dataset.expression = name;
    if (name.startsWith('pose_')) b.classList.add('pose');
    b.addEventListener('click', () => {
      character?.playExpression(name);
      markActive(expressionsEl, b, true);
    });
    expressionsEl.appendChild(b);
  }

  if (character.motions.length === 0) motionsEl.textContent = 'Tidak ada motion di model ini.';
  if (character.expressions.length === 0) expressionsEl.textContent = 'Tidak ada expression di model ini.';
}

function populateCharacterSelect(selectedId: string | null): void {
  characterSelect.innerHTML = '';
  for (const item of summaries) {
    const option = document.createElement('option');
    option.value = item.id;
    option.textContent = item.name + (item.source === 'custom' ? ' (custom)' : '');
    characterSelect.appendChild(option);
  }
  if (selectedId && summaries.some((c) => c.id === selectedId)) {
    characterSelect.value = selectedId;
  }
  charactersPathEl.textContent = charactersDir
    ? `Custom: ${charactersDir}`
    : 'Karakter custom: tersedia di aplikasi Tauri';
  charactersPathEl.title = charactersDir || '';
}

function fitCharacter(): void {
  if (!app || !character) return;
  character.fit(app.screen.width, app.screen.height);
}

// ---------------------------------------------------------------------------
// Character loading / switching
// ---------------------------------------------------------------------------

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
  setStatus(`Memuat ${id}…`);
  try {
    disposeCurrentCharacter();
    source = await loadCharacter(id);
    character = await createLive2DCharacter(app, source.modelUrl, source.manifest);
    fitCharacter();
    buildCharacterControls();
    characterSelect.value = source.id;

    const ctrl = new PetController(character, canvasEl, {
      onStateChange,
      onPositionChange: (x, y) => {
        config.window_x = x;
        config.window_y = y;
        void saveConfigNow();
      },
    });
    controller = ctrl;

    character.l2d.on('pointertap', () => {
      if (!controller || controller.isDragging) return;
      highlightReaction(controller.triggerReaction());
    });

    await ctrl.initWindow(config, initial);
    ctrl.setAutoWander(panelEl.hidden);
    ctrl.setState('idle');

    config.selected_character = source.id;
    void saveConfigNow();

    loadingEl.hidden = true;
    setStatus(`${source.manifest.name || source.id} siap — klik untuk reaksi, drag untuk pindah.`, 'ok');
    console.log('[comphi] karakter dimuat', {
      id: source.id,
      motions: character.motions.length,
      expressions: character.expressions.length,
    });
  } catch (err) {
    console.error('[comphi] gagal memuat karakter', id, err);
    if (id !== BUILTIN_ID && summaries.some((c) => c.id === BUILTIN_ID)) {
      setStatus(`Gagal memuat '${id}', fallback ke ${BUILTIN_ID}.`, 'error');
      switching = false;
      await loadAndShowCharacter(BUILTIN_ID, initial);
      return;
    }
    fail('Gagal memuat karakter: ' + (err instanceof Error ? err.message : String(err)), err);
  } finally {
    switching = false;
  }
}

async function refreshCharacterList(selectedId?: string | null): Promise<void> {
  const result = await listCharacters();
  summaries = result.characters;
  charactersDir = result.dir;
  populateCharacterSelect(selectedId ?? source?.id ?? config.selected_character ?? null);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function boot(): Promise<void> {
  if (!(window as unknown as { Live2DCubismCore?: unknown }).Live2DCubismCore) {
    fail('Live2DCubismCore tidak termuat — cek public/vendor/live2dcubismcore.min.js.');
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

    sizeEl.textContent = `${window.innerWidth}×${window.innerHeight}`;
    const gl = (app.renderer as unknown as { gl?: WebGL2RenderingContext }).gl;
    if (gl) {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      rendererEl.textContent = String(renderer).slice(0, 38);
    }

    window.addEventListener('resize', () => {
      if (!app) return;
      app.renderer.resize(window.innerWidth, window.innerHeight);
      fitCharacter();
      sizeEl.textContent = `${window.innerWidth}×${window.innerHeight}`;
    });

    // FPS readout (dev panel).
    let frames = 0;
    let last = performance.now();
    app.ticker.add(() => {
      frames++;
      const now = performance.now();
      if (now - last >= 1000) {
        perfEl.textContent = `${frames} FPS`;
        frames = 0;
        last = now;
      }
    });

    // Panel is hidden by default: the pet lives on the desktop, gear reveals dev controls.
    panelEl.hidden = true;
    buildStateControls();
    panelToggle.addEventListener('click', () => {
      panelEl.hidden = !panelEl.hidden;
      controller?.setAutoWander(panelEl.hidden);
    });
    panelClose.addEventListener('click', () => {
      panelEl.hidden = true;
      controller?.setAutoWander(true);
    });

    randomBtn.addEventListener('click', () => {
      if (!controller) return;
      highlightReaction(controller.triggerReaction());
    });
    resetBtn.addEventListener('click', () => {
      character?.resetExpression();
      expressionsEl.querySelectorAll('button.active').forEach((el) => el.classList.remove('active'));
      setStatus('Ekspresi di-reset.', 'ok');
    });

    characterSelect.addEventListener('change', () => {
      const id = characterSelect.value;
      if (!id || id === source?.id) return;
      void loadAndShowCharacter(id, false);
    });
    refreshCharactersBtn.addEventListener('click', async () => {
      await refreshCharacterList();
      setStatus('Daftar karakter dimuat ulang.', 'ok');
    });

    config = await loadConfig();
    const listed = await listCharacters();
    summaries = listed.characters;
    charactersDir = listed.dir;
    if (summaries.length === 0) {
      fail('Tidak ada karakter yang bisa dimuat.');
      return;
    }
    const initialId = pickCharacterId(config, summaries);
    populateCharacterSelect(initialId);
    await loadAndShowCharacter(initialId, true);
  } catch (err) {
    fail('Gagal memulai Comphi: ' + (err instanceof Error ? err.message : String(err)), err);
  }
}

boot();
