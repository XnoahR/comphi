import { isTauri } from '@tauri-apps/api/core';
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

const card = document.getElementById('bubbleCard') as HTMLElement;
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

let rawText = '';
let finished = false;
let quote = '';
let parsed = { translation: '', nuance: [] as string[] };

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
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
  errorBox.hidden = true;
  errorBox.textContent = '';
  translationText.className = 'b-translation streaming';
  translationText.innerHTML = '<span class="spinner">Thinking…</span>';
  nuanceSection.hidden = true;
  nuanceList.innerHTML = '';
  copyBtn.disabled = true;
  card.dataset.state = 'loading';
}

function handleBegin(payload: BeginPayload): void {
  quote = payload.quote || '';
  quoteText.textContent = quote;
  langChip.textContent = pairLabel(payload.languagePair || 'ja-en');
  modelLabel.textContent = payload.model || '';
  resetView();
}

function handleDelta(payload: DeltaPayload): void {
  if (finished) return;
  rawText += payload.delta || '';
  renderStreaming();
}

function handleDone(payload: DonePayload): void {
  finished = true;
  rawText = payload.text || rawText;
  renderFinal();
}

function handleError(payload: ErrorPayload): void {
  finished = true;
  card.dataset.state = 'error';
  translationText.classList.remove('streaming');
  translationText.textContent = '';
  errorBox.hidden = false;
  errorBox.textContent = payload.message || 'Terjadi kesalahan.';
  copyBtn.disabled = true;
}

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
