import { invoke, isTauri } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import './panel.css';

interface BeginPayload {
  quote: string;
  languagePair: string;
  model: string;
}
interface DeltaPayload { delta: string; }
interface DonePayload { text: string; }
interface ErrorPayload { message: string; }
interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

const card = document.getElementById('bubbleCard') as HTMLElement;
const kicker = document.getElementById('kicker') as HTMLSpanElement;
const langChip = document.getElementById('langChip') as HTMLSpanElement;
const quoteText = document.getElementById('quoteText') as HTMLElement;
const translationText = document.getElementById('translationText') as HTMLDivElement;
const nuanceSection = document.getElementById('nuanceSection') as HTMLElement;
const nuanceList = document.getElementById('nuanceList') as HTMLUListElement;
const errorBox = document.getElementById('errorBox') as HTMLDivElement;
const modelLabel = document.getElementById('modelLabel') as HTMLSpanElement;
const copyBtn = document.getElementById('copyBtn') as HTMLButtonElement;
const closeBtn = document.getElementById('closeBtn') as HTMLButtonElement;
const dismissBtn = document.getElementById('dismissBtn') as HTMLButtonElement;

const translationView = document.getElementById('translationView') as HTMLDivElement;
const scrollArea = document.getElementById('scrollArea') as HTMLDivElement;
const chatSection = document.getElementById('chatSection') as HTMLElement;
const chatThread = document.getElementById('chatThread') as HTMLDivElement;
const chatError = document.getElementById('chatError') as HTMLDivElement;
const chatInput = document.getElementById('chatInput') as HTMLInputElement;
const chatSend = document.getElementById('chatSend') as HTMLButtonElement;
const clearChatBtn = document.getElementById('clearChatBtn') as HTMLButtonElement;

let rawText = '';
let finished = false;
let quote = '';
let parsed = { translation: '', nuance: [] as string[] };

let mode: 'translate' | 'chat' = 'translate';
let chatEngaged = false;
let chatMessages: ChatMessage[] = [];
let chatStreaming = false;
let translationBusy = false;
let pendingText = '';
let pendingEl: HTMLElement | null = null;

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

function errText(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  return String(err);
}

function pairLabel(pair: string): string {
  const [from = 'ja', to = 'en'] = pair.split('-');
  return `${from.toUpperCase()} → ${to.toUpperCase()}`;
}

function parseOutput(raw: string): { translation: string; nuance: string[] } {
  const nuanceMatch = /\n\s*Nuance\s*:\s*/i.exec(raw);
  const transMatch = /(?:^|\n)\s*Translation\s*:\s*/i.exec(raw);
  let translation = '';
  const nuance: string[] = [];
  if (transMatch) {
    const start = transMatch.index + transMatch[0].length;
    const end = nuanceMatch && nuanceMatch.index > transMatch.index ? nuanceMatch.index : raw.length;
    translation = raw.slice(start, end).trim();
  } else if (nuanceMatch && nuanceMatch.index > 0) {
    translation = raw.slice(0, nuanceMatch.index).trim();
  } else {
    translation = raw.trim();
  }
  if (nuanceMatch) {
    const after = raw.slice(nuanceMatch.index + nuanceMatch[0].length);
    for (const line of after.split('\n')) {
      const trimmed = line.trim();
      if (/^[-•*]\s+/.test(trimmed)) {
        nuance.push(trimmed.replace(/^[-•*]\s+/, ''));
      }
    }
  }
  return { translation, nuance };
}

function renderNuance(items: string[]): void {
  nuanceList.innerHTML = items.map((item) => {
    const idx = item.indexOf('—');
    if (idx > 0 && idx < 60) {
      const term = item.slice(0, idx).trim();
      const note = item.slice(idx + 1).trim();
      return `<li><strong>${esc(term)}</strong> — ${esc(note)}</li>`;
    }
    return `<li>${esc(item)}</li>`;
  }).join('');
  nuanceSection.hidden = items.length === 0;
}

function renderStreaming(): void {
  parsed = parseOutput(rawText);
  translationText.textContent = parsed.translation || '';
  translationText.classList.add('streaming');
  if (parsed.nuance.length) renderNuance(parsed.nuance);
  else nuanceSection.hidden = true;
  copyBtn.disabled = true;
}

function renderFinal(): void {
  parsed = parseOutput(rawText);
  translationText.classList.remove('streaming');
  translationText.textContent = parsed.translation || rawText.trim();
  renderNuance(parsed.nuance);
  copyBtn.disabled = !translationText.textContent.trim();
  card.dataset.state = 'done';
}

function resetView(): void {
  rawText = '';
  finished = false;
  parsed = { translation: '', nuance: [] };
  errorBox.hidden = true;
  errorBox.textContent = '';
  translationText.className = 'b-translation streaming';
  translationText.innerHTML = '<span class="spinner">Thinking…</span>';
  nuanceSection.hidden = true;
  nuanceList.innerHTML = '';
  copyBtn.disabled = true;
  card.dataset.state = 'loading';
}

// ---------------------------------------------------------------------------
// Translation flow
// ---------------------------------------------------------------------------

function handleBegin(payload: BeginPayload): void {
  mode = 'translate';
  chatEngaged = false;
  translationBusy = true;
  translationView.hidden = false;
  chatSection.hidden = true;
  kicker.textContent = 'Translation & nuance';
  langChip.hidden = false;
  copyBtn.hidden = false;
  quote = payload.quote || '';
  quoteText.textContent = quote;
  langChip.textContent = pairLabel(payload.languagePair || 'ja-en');
  modelLabel.textContent = payload.model || '';
  resetView();
  scrollArea.scrollTop = 0;
  updateComposer();
}

function handleDelta(payload: DeltaPayload): void {
  if (finished) return;
  rawText += payload.delta || '';
  renderStreaming();
}

function handleDone(payload: DonePayload): void {
  finished = true;
  translationBusy = false;
  rawText = payload.text || rawText;
  renderFinal();
  updateComposer();
}

function handleError(payload: ErrorPayload): void {
  finished = true;
  translationBusy = false;
  card.dataset.state = 'error';
  translationText.classList.remove('streaming');
  translationText.textContent = '';
  errorBox.hidden = false;
  errorBox.textContent = payload.message || 'Terjadi kesalahan.';
  copyBtn.disabled = true;
  updateComposer();
}

// ---------------------------------------------------------------------------
// Chat flow
// ---------------------------------------------------------------------------

function renderChat(): void {
  const messages = chatMessages
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim())
    .map(
      (m) =>
        `<div class="chat-msg ${m.role}"><div class="chat-bubble"><span class="chat-role">${m.role === 'user' ? 'You' : 'Companion'}</span>` +
        `<div class="msg-text">${esc(m.content)}</div></div></div>`,
    )
    .join('');
  const empty = mode === 'chat' && !messages
    ? '<div class="chat-empty">Say hi to your reading companion, or ask about a passage.</div>'
    : '';
  chatThread.innerHTML = messages + empty;
  clearChatBtn.hidden = chatMessages.length === 0;
}

function scrollChatBottom(): void {
  scrollArea.scrollTop = scrollArea.scrollHeight;
}

function updateComposer(): void {
  chatInput.disabled = chatStreaming;
  chatSend.disabled = chatStreaming || translationBusy || !chatInput.value.trim();
}

function translationContext(): string | null {
  if (mode !== 'translate' || !quote) return null;
  const parts = [`Selected passage:\n${quote}`];
  if (parsed.translation) parts.push(`Translation:\n${parsed.translation}`);
  if (parsed.nuance.length) parts.push(`Nuance:\n- ${parsed.nuance.join('\n- ')}`);
  return parts.join('\n\n');
}

function enterChatMode(): void {
  mode = 'chat';
  chatEngaged = true;
  translationView.hidden = true;
  chatSection.hidden = false;
  kicker.textContent = 'Chat';
  langChip.hidden = true;
  copyBtn.hidden = true;
  chatError.hidden = true;
  chatError.textContent = '';
  renderChat();
  scrollChatBottom();
  updateComposer();
  window.setTimeout(() => chatInput.focus(), 40);
}

async function loadChatHistory(): Promise<void> {
  if (!isTauri()) return;
  try {
    const history = await invoke<ChatMessage[]>('get_chat_history');
    chatMessages = (history || []).filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content?.trim());
    renderChat();
  } catch (err) {
    console.warn('[comphi panel] gagal memuat chat history', err);
  }
}

async function sendChat(): Promise<void> {
  const text = chatInput.value.trim();
  if (!text || chatStreaming || translationBusy) return;
  chatInput.value = '';
  chatError.hidden = true;
  chatError.textContent = '';
  chatStreaming = true;
  chatEngaged = true;
  if (mode === 'translate') chatSection.hidden = false;

  chatMessages.push({ role: 'user', content: text });
  renderChat();
  if (isTauri()) void emit('chat:started');

  const thread = chatThread;
  thread.querySelector('.chat-empty')?.remove();
  const el = document.createElement('div');
  el.className = 'chat-msg assistant streaming';
  el.innerHTML = '<div class="chat-bubble"><span class="chat-role">Companion</span><div class="msg-text"></div></div>';
  thread.appendChild(el);
  pendingEl = el;
  pendingText = '';
  scrollChatBottom();
  updateComposer();

  try {
    const context = translationContext();
    const reply = await invoke<string>('send_chat', {
      payload: { message: text, context },
    });
    const finalText = (reply || pendingText).trim() || '(empty reply)';
    chatMessages.push({ role: 'assistant', content: finalText });
    pendingEl = null;
    pendingText = '';
    renderChat();
    scrollChatBottom();
    if (isTauri()) void emit('chat:done');
  } catch (err) {
    pendingEl?.remove();
    pendingEl = null;
    pendingText = '';
    chatError.hidden = false;
    chatError.textContent = errText(err);
    scrollChatBottom();
    if (isTauri()) void emit('chat:error');
  } finally {
    chatStreaming = false;
    updateComposer();
    if (mode === 'chat') chatInput.focus();
  }
}

function handleChatDelta(payload: DeltaPayload): void {
  if (!chatStreaming || !pendingEl) return;
  pendingText += payload.delta || '';
  const textEl = pendingEl.querySelector('.msg-text');
  if (textEl) textEl.textContent = pendingText;
  scrollChatBottom();
}

chatInput.addEventListener('input', updateComposer);
chatInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    void sendChat();
  }
});
chatSend.addEventListener('click', () => void sendChat());

clearChatBtn.addEventListener('click', async () => {
  if (chatStreaming) return;
  chatError.hidden = true;
  chatError.textContent = '';
  if (isTauri()) {
    try {
      await invoke('clear_chat_history');
      void emit('chat:cleared');
    } catch (err) {
      chatError.hidden = false;
      chatError.textContent = errText(err);
      return;
    }
  }
  chatMessages = [];
  renderChat();
  updateComposer();
});

// ---------------------------------------------------------------------------
// Close / copy / events
// ---------------------------------------------------------------------------

async function closePanel(): Promise<void> {
  if (isTauri()) {
    try {
      await emit('bubble:closed');
      await getCurrentWindow().hide();
    } catch (err) {
      console.warn('[comphi panel] close failed', err);
    }
  } else {
    card.style.display = 'none';
  }
}

closeBtn.addEventListener('click', () => void closePanel());
dismissBtn.addEventListener('click', () => void closePanel());

copyBtn.addEventListener('click', async () => {
  const lines = [quote, '', 'Translation:', parsed.translation];
  if (parsed.nuance.length) {
    lines.push('', 'Nuance:');
    for (const item of parsed.nuance) lines.push(`- ${item}`);
  }
  const text = lines.join('\n').trim();
  try {
    await navigator.clipboard.writeText(text);
    copyBtn.textContent = 'Copied';
    window.setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
  } catch {
    copyBtn.textContent = 'Failed';
    window.setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
  }
});

if (isTauri()) {
  void listen<BeginPayload>('bubble:begin', (e) => handleBegin(e.payload));
  void listen<DeltaPayload>('bubble:delta', (e) => handleDelta(e.payload));
  void listen<DonePayload>('bubble:done', (e) => handleDone(e.payload));
  void listen<ErrorPayload>('bubble:error', (e) => handleError(e.payload));
  void listen<DeltaPayload>('chat:delta', (e) => handleChatDelta(e.payload));
  void listen('chat:open', () => enterChatMode());
  void listen('chat:cleared', () => {
    chatMessages = [];
    renderChat();
    updateComposer();
  });
  void loadChatHistory();
} else {
  // Browser preview (vite dev on /panel.html): show a static sample bubble.
  handleBegin({
    quote: '放課後の図書室は、いつもより静かだった。',
    languagePair: 'ja-en',
    model: 'qhomemartllm · q/deepseek',
  });
  handleDelta({ delta: 'Translation:\nThe library after school was quieter than usual.\n\nNuance:\n- いつもより — "than usual": implies the narrator expected the usual noise.\n- 静かだった — past tense; sounds like a memory being recalled.' });
  handleDone({ text: 'Translation:\nThe library after school was quieter than usual.\n\nNuance:\n- いつもより — "than usual": implies the narrator expected the usual noise.\n- 静かだった — past tense; sounds like a memory being recalled.' });
}
