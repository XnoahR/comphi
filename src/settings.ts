import { invoke, isTauri } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import './settings.css';
import type { ModelSettingsInfo, PetVerticalState, SettingsAction, SettingsSnapshot } from './character/types';

interface SoulState {
  soul: string;
  path: string;
  isDefault: boolean;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

// Tabs / panels
const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab'));
const panels: Record<string, HTMLElement> = {
  general: $('panel-general'),
  character: $('panel-character'),
  soul: $('panel-soul'),
  model: $('panel-model'),
  about: $('panel-about'),
};
const closeSettingsBtn = $<HTMLButtonElement>('closeSettings');
const statusStrip = $('statusStrip');

// General
const hotkeyInput = $<HTMLInputElement>('hotkeyInput');
const applyHotkeyBtn = $<HTMLButtonElement>('applyHotkeyBtn');
const captureModeSelect = $<HTMLSelectElement>('captureModeSelect');
const languagePairSelect = $<HTMLSelectElement>('languagePairSelect');
const petSizePicker = $('petSizePicker');
const petSizeBtns = Array.from(petSizePicker.querySelectorAll<HTMLButtonElement>('button[data-pet-size]'));
const petYInput = $<HTMLInputElement>('petYInput');
const petYValue = $('petYValue');
const framePadXInput = $<HTMLInputElement>('framePadXInput');
const framePadXValue = $('framePadXValue');
const framePadYInput = $<HTMLInputElement>('framePadYInput');
const framePadYValue = $('framePadYValue');
const dockEnabledToggle = $<HTMLInputElement>('dockEnabledToggle');
const pomodoroWorkInput = $<HTMLInputElement>('pomodoroWorkInput');
const pomodoroBreakInput = $<HTMLInputElement>('pomodoroBreakInput');
const pomodoroSessionsInput = $<HTMLInputElement>('pomodoroSessionsInput');
const testCaptureBtn = $<HTMLButtonElement>('testCaptureBtn');
const openChatBtn = $<HTMLButtonElement>('openChatBtn');
const closeBubbleBtn = $<HTMLButtonElement>('closeBubbleBtn');
const generalModelName = $('generalModelName');
const generalModelSource = $('generalModelSource');
const openModelTabBtn = $<HTMLButtonElement>('openModelTabBtn');

// Character
const characterMeta = $('characterMeta');
const characterSelect = $<HTMLSelectElement>('characterSelect');
const refreshCharactersBtn = $<HTMLButtonElement>('refreshCharacters');
const charactersPath = $('charactersPath');
const stateNow = $('stateNow');
const statesEl = $('states');
const randomBtn = $<HTMLButtonElement>('randomBtn');
const resetBtn = $<HTMLButtonElement>('resetBtn');
const motionsEl = $('motions');
const expressionsEl = $('expressions');
const motionCount = $('motionCount');
const expressionCount = $('expressionCount');

// Soul
const soulInput = $<HTMLTextAreaElement>('soulInput');
const soulPath = $('soulPath');
const soulStatus = $('soulStatus');
const saveSoulBtn = $<HTMLButtonElement>('saveSoulBtn');
const resetSoulBtn = $<HTMLButtonElement>('resetSoulBtn');
const openChatSoulBtn = $<HTMLButtonElement>('openChatSoulBtn');
const clearChatHistoryBtn = $<HTMLButtonElement>('clearChatHistoryBtn');
const chatHistoryStatus = $('chatHistoryStatus');

// Model
const providerPreset = $<HTMLSelectElement>('providerPreset');
const baseUrlInput = $<HTMLInputElement>('baseUrlInput');
const apiKeyInput = $<HTMLInputElement>('apiKeyInput');
const toggleKeyBtn = $<HTMLButtonElement>('toggleKeyBtn');
const keyHint = $('keyHint');
const checkModelsBtn = $<HTMLButtonElement>('checkModelsBtn');
const resetProviderBtn = $<HTMLButtonElement>('resetProviderBtn');
const providerStatus = $('providerStatus');
const modelSearch = $<HTMLInputElement>('modelSearch');
const modelList = $('modelList');
const modelCount = $('modelCount');
const modelSelectedHint = $('modelSelectedHint');
const saveModelBtn = $<HTMLButtonElement>('saveModelBtn');

// Footer
const perfEl = $('perf');
const rendererEl = $('renderer');
const sizeEl = $('size');

let currentModelInfo: ModelSettingsInfo | null = null;
let models: string[] = [];
let draftModel = '';
let activeTab = 'general';
let modelLoadedOnce = false;
let soulLoaded = false;
let petYDragging = false;

function errText(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

function emitAction(action: SettingsAction): void {
  if (isTauri()) void emit('settings:action', action);
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function selectTab(name: string): void {
  activeTab = panels[name] ? name : 'general';
  tabs.forEach((tab) => {
    const on = tab.dataset.tab === activeTab;
    tab.classList.toggle('active', on);
    if (on) tab.querySelector('.dot')?.remove();
    else if (!tab.querySelector('.dot')) {
      const dot = document.createElement('span');
      dot.className = 'dot';
      tab.prepend(dot);
    }
  });
  Object.entries(panels).forEach(([key, panel]) => { panel.hidden = key !== activeTab; });
  if (activeTab === 'model' && !modelLoadedOnce) void loadModelSettings(true);
  if (activeTab === 'soul' && !soulLoaded) void loadSoul();
}

tabs.forEach((tab) => tab.addEventListener('click', () => selectTab(tab.dataset.tab || 'general')));
openModelTabBtn.addEventListener('click', () => selectTab('model'));

// ---------------------------------------------------------------------------
// Snapshot from pet window
// ---------------------------------------------------------------------------

function renderSnapshot(s: SettingsSnapshot): void {
  statusStrip.hidden = !s.status;
  statusStrip.textContent = s.status;
  statusStrip.className = 'status-strip' + (s.statusClass ? ' ' + s.statusClass : '');

  if (document.activeElement !== hotkeyInput) hotkeyInput.value = s.hotkey;
  captureModeSelect.value = s.captureMode;
  languagePairSelect.value = s.languagePair;
  petSizeBtns.forEach((btn) => {
    const on = btn.dataset.petSize === s.petSize;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
  });
  if (document.activeElement !== framePadXInput) paintFramePadX(s.framePadX);
  if (document.activeElement !== framePadYInput) paintFramePadY(s.framePadY);
  dockEnabledToggle.checked = s.dockEnabled;
  if (document.activeElement !== pomodoroWorkInput) pomodoroWorkInput.value = String(s.pomodoroWorkMin);
  if (document.activeElement !== pomodoroBreakInput) pomodoroBreakInput.value = String(s.pomodoroBreakMin);
  if (document.activeElement !== pomodoroSessionsInput) pomodoroSessionsInput.value = String(s.pomodoroSessions);

  characterMeta.textContent = s.credit ? `· ${s.credit}` : '';
  characterMeta.title = s.credit || '';
  const options = s.characters
    .map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${c.source === 'custom' ? ' (custom)' : ''}</option>`)
    .join('');
  if (characterSelect.innerHTML !== options) characterSelect.innerHTML = options;
  if (s.selectedCharacterId) characterSelect.value = s.selectedCharacterId;
  charactersPath.textContent = s.charactersDir
    ? `Custom characters: ${s.charactersDir}`
    : 'Custom characters: available in the Tauri app';
  charactersPath.title = s.charactersDir || '';

  stateNow.textContent = s.stateNow;
  statesEl.innerHTML = s.states
    .map((st) => `<button data-state="${st.id}" class="${st.active ? 'active' : ''}">${esc(st.label)}</button>`)
    .join('');

  motionCount.textContent = `(${s.motions.length})`;
  motionCount.title = '';
  expressionCount.textContent = `(${s.expressions.length})`;
  motionsEl.innerHTML = s.motions.length
    ? s.motions.map((m) => `<button data-motion="${esc(m)}" class="${s.activeMotion === m ? 'active' : ''}">${esc(m)}</button>`).join('')
    : '<span class="hint">No motions in this model.</span>';
  expressionsEl.innerHTML = s.expressions.length
    ? s.expressions
        .map((name) => `<button data-expression="${esc(name)}" class="${s.activeExpression === name ? 'active' : ''}${name.startsWith('pose_') ? ' pose' : ''}">${esc(name.replace(/^exp_/, ''))}</button>`)
        .join('')
    : '<span class="hint">No expressions in this model.</span>';

  perfEl.textContent = s.perf;
  rendererEl.textContent = s.renderer;
  sizeEl.textContent = s.size;
}

// ---------------------------------------------------------------------------
// General actions
// ---------------------------------------------------------------------------

applyHotkeyBtn.addEventListener('click', () => emitAction({ type: 'apply-hotkey', hotkey: hotkeyInput.value }));
hotkeyInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    emitAction({ type: 'apply-hotkey', hotkey: hotkeyInput.value });
  }
});
captureModeSelect.addEventListener('change', () => emitAction({ type: 'set-capture-mode', mode: captureModeSelect.value }));
languagePairSelect.addEventListener('change', () => emitAction({ type: 'set-language-pair', pair: languagePairSelect.value }));
petSizePicker.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-pet-size]');
  if (btn?.dataset.petSize) emitAction({ type: 'set-pet-size', size: btn.dataset.petSize });
});
dockEnabledToggle.addEventListener('change', () => emitAction({ type: 'set-dock-enabled', enabled: dockEnabledToggle.checked }));

function paintPetY(raw: number): void {
  const percent = Math.min(100, Math.max(0, Math.round(raw)));
  petYInput.value = String(percent);
  petYValue.textContent = `${percent}%`;
}

function paintFramePadX(raw: number): void {
  const value = Math.min(120, Math.max(0, Math.round(Number.isFinite(raw) ? raw : 12)));
  framePadXInput.value = String(value);
  framePadXValue.textContent = `${value} px`;
}

function paintFramePadY(raw: number): void {
  const value = Math.min(120, Math.max(0, Math.round(Number.isFinite(raw) ? raw : 12)));
  framePadYInput.value = String(value);
  framePadYValue.textContent = `${value} px`;
}

let framePadX = 12;
let framePadY = 12;

function emitFramePadding(): void {
  framePadX = Math.min(120, Math.max(0, Math.round(Number(framePadXInput.value))));
  framePadY = Math.min(120, Math.max(0, Math.round(Number(framePadYInput.value))));
  paintFramePadX(framePadX);
  paintFramePadY(framePadY);
  emitAction({ type: 'set-frame-padding', padX: framePadX, padY: framePadY });
}

framePadXInput.addEventListener('input', emitFramePadding);
framePadYInput.addEventListener('input', emitFramePadding);

petYInput.addEventListener('pointerdown', () => { petYDragging = true; });
window.addEventListener('pointerup', () => { petYDragging = false; });
window.addEventListener('pointercancel', () => { petYDragging = false; });
petYInput.addEventListener('input', () => {
  const percent = Math.round(Number(petYInput.value));
  paintPetY(percent);
  emitAction({ type: 'set-pet-y', percent });
});
function emitPomodoroSettings(): void {
  emitAction({
    type: 'set-pomodoro-settings',
    workMin: Number(pomodoroWorkInput.value),
    breakMin: Number(pomodoroBreakInput.value),
    sessions: Number(pomodoroSessionsInput.value),
  });
}
pomodoroWorkInput.addEventListener('change', emitPomodoroSettings);
pomodoroBreakInput.addEventListener('change', emitPomodoroSettings);
pomodoroSessionsInput.addEventListener('change', emitPomodoroSettings);
testCaptureBtn.addEventListener('click', () => emitAction({ type: 'test-capture' }));
openChatBtn.addEventListener('click', () => emitAction({ type: 'open-chat' }));
closeBubbleBtn.addEventListener('click', () => emitAction({ type: 'close-bubble' }));

// Character actions
characterSelect.addEventListener('change', () => emitAction({ type: 'select-character', id: characterSelect.value }));
refreshCharactersBtn.addEventListener('click', () => emitAction({ type: 'refresh-characters' }));
randomBtn.addEventListener('click', () => emitAction({ type: 'random-reaction' }));
resetBtn.addEventListener('click', () => emitAction({ type: 'reset-expression' }));
statesEl.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-state]');
  if (btn?.dataset.state) emitAction({ type: 'set-state', state: btn.dataset.state });
});
motionsEl.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-motion]');
  if (btn?.dataset.motion) emitAction({ type: 'play-motion', motion: btn.dataset.motion });
});
expressionsEl.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-expression]');
  if (btn?.dataset.expression) emitAction({ type: 'play-expression', expression: btn.dataset.expression });
});

// ---------------------------------------------------------------------------
// Soul tab
// ---------------------------------------------------------------------------

function setSoulStatus(kind: 'ok' | 'error' | 'loading', text: string): void {
  soulStatus.className = 'status ' + kind;
  soulStatus.textContent = text;
}

function applySoulState(state: SoulState): void {
  soulInput.value = state.soul || '';
  soulPath.textContent = state.path ? `Saved at: ${state.path}` : '';
  soulPath.title = state.path || '';
}

async function loadSoul(force = false): Promise<void> {
  if (soulLoaded && !force) return;
  setSoulStatus('loading', 'Loading soul…');
  try {
    const state = await invoke<SoulState>('get_soul');
    applySoulState(state);
    soulLoaded = true;
    setSoulStatus('ok', state.isDefault ? 'Using the default soul.' : 'Custom soul loaded.');
  } catch (err) {
    setSoulStatus('error', '✕ Failed to load soul: ' + errText(err));
  }
}

saveSoulBtn.addEventListener('click', async () => {
  saveSoulBtn.disabled = true;
  const label = saveSoulBtn.textContent;
  saveSoulBtn.textContent = 'Saving…';
  try {
    const state = await invoke<SoulState>('save_soul', { soul: soulInput.value });
    applySoulState(state);
    setSoulStatus('ok', '● Soul saved.');
  } catch (err) {
    setSoulStatus('error', '✕ ' + errText(err));
  } finally {
    saveSoulBtn.disabled = false;
    saveSoulBtn.textContent = label;
  }
});

resetSoulBtn.addEventListener('click', async () => {
  resetSoulBtn.disabled = true;
  try {
    const state = await invoke<SoulState>('reset_soul');
    applySoulState(state);
    setSoulStatus('ok', '● Reset to the default soul.');
  } catch (err) {
    setSoulStatus('error', '✕ ' + errText(err));
  } finally {
    resetSoulBtn.disabled = false;
  }
});

openChatSoulBtn.addEventListener('click', () => emitAction({ type: 'open-chat' }));

clearChatHistoryBtn.addEventListener('click', async () => {
  clearChatHistoryBtn.disabled = true;
  try {
    await invoke('clear_chat_history');
    if (isTauri()) void emit('chat:cleared');
    chatHistoryStatus.className = 'status ok';
    chatHistoryStatus.textContent = '● Chat history cleared.';
  } catch (err) {
    chatHistoryStatus.className = 'status error';
    chatHistoryStatus.textContent = '✕ Failed to clear chat history: ' + errText(err);
  } finally {
    clearChatHistoryBtn.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Model tab
// ---------------------------------------------------------------------------

function setProviderStatus(kind: 'ok' | 'error' | 'loading', text: string): void {
  providerStatus.className = 'status ' + kind;
  providerStatus.textContent = text;
}

function updateModelSummary(): void {
  const info = currentModelInfo;
  generalModelName.textContent = info?.modelFull || '—';
  generalModelSource.textContent = info ? (info.preset === 'opencode' ? 'via OpenCode' : 'custom provider') : '';
}

function updateSelectedHint(): void {
  if (draftModel) {
    modelSelectedHint.innerHTML = `Selected: <b>${esc(draftModel)}</b> — used for translation, nuance, and chat.`;
  } else {
    modelSelectedHint.textContent = 'No model selected.';
  }
}

function renderModelList(): void {
  const q = modelSearch.value.trim().toLowerCase();
  const filtered = models.filter((id) => id.toLowerCase().includes(q));
  const current = currentModelInfo?.model || '';
  if (!models.length) {
    modelCount.textContent = '(0)';
    modelList.innerHTML = '<div class="empty">No models loaded yet. Check the provider to load models.</div>';
    updateSelectedHint();
    return;
  }
  modelCount.textContent = `(${filtered.length}/${models.length})`;
  if (!filtered.length) {
    modelList.innerHTML = '<div class="empty">No models match your search.</div>';
    updateSelectedHint();
    return;
  }
  modelList.innerHTML = filtered
    .map(
      (id) =>
        `<button class="model-option${id === draftModel ? ' active' : ''}" data-model="${esc(id)}">` +
        `<span class="radio"></span><span class="id">${esc(id)}</span>` +
        (id === current ? '<span class="tag current">current</span>' : '') +
        '</button>',
    )
    .join('');
  modelList.querySelectorAll<HTMLButtonElement>('.model-option').forEach((btn) => {
    btn.addEventListener('click', () => {
      draftModel = btn.dataset.model || '';
      modelList.querySelectorAll('.model-option').forEach((x) => x.classList.toggle('active', x === btn));
      updateSelectedHint();
    });
  });
  updateSelectedHint();
}

function applyModelInfoToForm(info: ModelSettingsInfo, preserveDraft = false): void {
  currentModelInfo = info;
  providerPreset.value = info.preset === 'custom' ? 'custom' : 'opencode';
  baseUrlInput.value = info.baseUrl;
  apiKeyInput.value = '';
  apiKeyInput.type = 'password';
  apiKeyInput.placeholder = info.hasKey
    ? `•••••••• saved (${info.keySource === 'opencode' ? 'OpenCode' : 'Comphi config'})`
    : 'sk-...';
  keyHint.textContent = info.hasKey
    ? `API key found (${info.keySource === 'opencode' ? 'from OpenCode auth' : 'saved in Comphi config'}). Leave empty to keep it, or type a new key.`
    : 'No API key saved yet. Enter a key for this provider (stored locally in Comphi config with 600 permissions).';
  if (!preserveDraft || !draftModel) draftModel = info.model;
  updateModelSummary();
  updateSelectedHint();
}

async function loadModelSettings(autoFetch: boolean): Promise<void> {
  try {
    const info = await invoke<ModelSettingsInfo>('get_model_settings');
    applyModelInfoToForm(info);
    await checkModels(autoFetch);
  } catch (err) {
    setProviderStatus('error', '✕ Failed to read model settings: ' + errText(err));
  }
}

async function checkModels(quiet = false): Promise<void> {
  const baseUrl = baseUrlInput.value.trim();
  if (!baseUrl) {
    setProviderStatus('error', '✕ Base URL is required.');
    models = [];
    renderModelList();
    return;
  }
  if (!quiet) setProviderStatus('loading', '◌ Checking provider…');
  else setProviderStatus('loading', '◌ Loading models from provider…');
  checkModelsBtn.disabled = true;
  const label = checkModelsBtn.textContent;
  checkModelsBtn.textContent = 'Checking…';
  try {
    const list = await invoke<string[]>('fetch_models', {
      payload: {
        baseUrl,
        apiKey: apiKeyInput.value.trim() || null,
        provider: providerPreset.value === 'custom' ? 'custom' : 'opencode',
      },
    });
    models = list;
    modelLoadedOnce = true;
    const keyNote = apiKeyInput.value.trim() ? 'key from form' : 'saved/OpenCode key';
    setProviderStatus('ok', `● Connected · ${list.length} models loaded from /models (${keyNote})`);
    if (currentModelInfo && list.includes(currentModelInfo.model)) draftModel = currentModelInfo.model;
    renderModelList();
  } catch (err) {
    models = [];
    modelLoadedOnce = true;
    setProviderStatus('error', '✕ ' + errText(err));
    renderModelList();
  } finally {
    checkModelsBtn.disabled = false;
    checkModelsBtn.textContent = label;
  }
}

providerPreset.addEventListener('change', async () => {
  if (providerPreset.value === 'opencode') {
    try {
      const info = await invoke<ModelSettingsInfo>('get_opencode_model_settings');
      applyModelInfoToForm(info);
      await checkModels();
    } catch (err) {
      setProviderStatus('error', '✕ ' + errText(err));
    }
  } else {
    baseUrlInput.value = '';
    apiKeyInput.value = '';
    apiKeyInput.placeholder = 'sk-...';
    keyHint.textContent = 'Custom OpenAI-compatible provider: enter Base URL and API key, then press Check & load models.';
    draftModel = '';
    models = [];
    renderModelList();
    setProviderStatus('loading', '○ Enter Base URL and API key, then check.');
  }
});

toggleKeyBtn.addEventListener('click', () => {
  apiKeyInput.type = apiKeyInput.type === 'password' ? 'text' : 'password';
});

checkModelsBtn.addEventListener('click', () => { void checkModels(); });
resetProviderBtn.addEventListener('click', async () => {
  try {
    const info = await invoke<ModelSettingsInfo>('reset_model_settings');
    applyModelInfoToForm(info);
    if (isTauri()) void emit('settings:model-changed');
    await checkModels();
    setProviderStatus('ok', `● Reset to OpenCode · ${info.modelFull}`);
  } catch (err) {
    setProviderStatus('error', '✕ ' + errText(err));
  }
});

modelSearch.addEventListener('input', renderModelList);

saveModelBtn.addEventListener('click', async () => {
  const baseUrl = baseUrlInput.value.trim();
  if (!baseUrl) {
    setProviderStatus('error', '✕ Base URL is required.');
    return;
  }
  if (!draftModel) {
    setProviderStatus('error', '✕ Pick a model first.');
    return;
  }
  saveModelBtn.disabled = true;
  const label = saveModelBtn.textContent;
  saveModelBtn.textContent = 'Saving…';
  try {
    const info = await invoke<ModelSettingsInfo>('save_model_settings', {
      payload: {
        preset: providerPreset.value === 'custom' ? 'custom' : 'opencode',
        baseUrl,
        apiKey: apiKeyInput.value.trim() || null,
        model: draftModel,
      },
    });
    applyModelInfoToForm(info, true);
    setProviderStatus('ok', `● Saved · ${info.modelFull} (${info.preset === 'opencode' ? 'OpenCode' : 'custom'})`);
    if (isTauri()) void emit('settings:model-changed');
    saveModelBtn.textContent = 'Saved ✓';
    window.setTimeout(() => { saveModelBtn.textContent = label; }, 1200);
  } catch (err) {
    setProviderStatus('error', '✕ ' + errText(err));
  } finally {
    saveModelBtn.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Window lifecycle / events
// ---------------------------------------------------------------------------

async function hideSettings(): Promise<void> {
  if (isTauri()) {
    try { await getCurrentWindow().hide(); } catch (err) { console.warn('[comphi settings] hide failed', err); }
  } else {
    document.body.style.display = 'none';
  }
}

closeSettingsBtn.addEventListener('click', () => { void hideSettings(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') void hideSettings(); });

if (isTauri()) {
  void listen<SettingsSnapshot>('settings:state', (event) => renderSnapshot(event.payload));
  void listen<PetVerticalState>('settings:pet-y', (event) => {
    if (petYDragging) return;
    paintPetY(event.payload.percent);
  });
  void listen<{ perf: string; renderer: string; size: string }>('settings:perf', (event) => {
    perfEl.textContent = event.payload.perf;
    rendererEl.textContent = event.payload.renderer;
    sizeEl.textContent = event.payload.size;
  });
  void listen('settings:shown', () => {
    void emit('settings:ready');
    void loadModelSettings(true);
    void loadSoul(true);
  });
  void listen('settings:model-changed', () => {
    void invoke<ModelSettingsInfo>('get_model_settings').then((info) => { currentModelInfo = info; updateModelSummary(); }).catch(() => undefined);
  });
}
