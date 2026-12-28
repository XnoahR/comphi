import { isTauri } from '@tauri-apps/api/core';
import { currentMonitor, getCurrentWindow, primaryMonitor } from '@tauri-apps/api/window';
import { PhysicalPosition } from '@tauri-apps/api/dpi';
import type { AppConfig, CharacterStateName, ReactionInfo } from './types';
import type { Live2DCharacter } from './live2d';

interface WorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PetCallbacks {
  onStateChange?: (state: CharacterStateName, info: ReactionInfo) => void;
  onPositionChange?: (x: number, y: number) => void;
}

export class PetController {
  private readonly character: Live2DCharacter;
  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: PetCallbacks;
  private readonly win = isTauri() ? getCurrentWindow() : null;

  private stateName: CharacterStateName = 'idle';
  private autoWander = true;
  private draggingWindow = false;
  private dragStart: { x: number; y: number } | null = null;

  private workArea: WorkArea | null = null;
  private offset = { x: 0, y: 0 };
  private idleTimer: number | null = null;
  private walkTimer: number | null = null;
  private walkToken = 0;
  private walking = false;
  private saveTimer: number | null = null;
  private unlistenMoved: (() => void) | null = null;
  private dragHandlers: {
    down: (e: PointerEvent) => void;
    move: (e: PointerEvent) => void;
    up: () => void;
  } | null = null;

  constructor(character: Live2DCharacter, canvas: HTMLCanvasElement, callbacks: PetCallbacks = {}) {
    this.character = character;
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.attachDrag();
  }

  get state(): CharacterStateName {
    return this.stateName;
  }

  get isDragging(): boolean {
    return this.draggingWindow;
  }

  async initWindow(saved: AppConfig, restorePosition = true): Promise<void> {
    if (!this.win) return;
    if (!this.workArea) {
      const monitor = (await currentMonitor().catch(() => null)) ?? (await primaryMonitor().catch(() => null));
      if (monitor?.workArea) {
        const wa = monitor.workArea;
        this.workArea = { x: wa.position.x, y: wa.position.y, width: wa.size.width, height: wa.size.height };
      }
    }

    if (restorePosition) {
      const size = await this.win.outerSize();
      const savedX = typeof saved.window_x === 'number' ? saved.window_x : null;
      const savedY = typeof saved.window_y === 'number' ? saved.window_y : null;
      let targetX: number;
      let targetY: number;
      if (savedX !== null && savedY !== null) {
        targetX = savedX;
        targetY = savedY;
      } else if (this.workArea) {
        targetX = this.workArea.x + this.workArea.width - size.width - 24;
        targetY = this.workArea.y + this.workArea.height - size.height - 12;
      } else {
        targetX = NaN;
        targetY = NaN;
      }
      if (this.workArea && Number.isFinite(targetX) && Number.isFinite(targetY)) {
        const minX = this.workArea.x + 8;
        const maxX = Math.max(minX, this.workArea.x + this.workArea.width - size.width - 8);
        const minY = this.workArea.y + 8;
        const maxY = Math.max(minY, this.workArea.y + this.workArea.height - size.height - 8);
        targetX = Math.min(maxX, Math.max(minX, targetX));
        targetY = Math.min(maxY, Math.max(minY, targetY));
      }
      if (Number.isFinite(targetX) && Number.isFinite(targetY)) {
        await this.setOuterPosition(targetX, targetY, true);
        if (savedX === null || savedY === null) this.queueSavePosition();
      }
    }

    if (!this.unlistenMoved) {
      try {
        this.unlistenMoved = await this.win.onMoved(() => {
          if (!this.walking) this.queueSavePosition();
        });
      } catch (err) {
        console.warn('[comphi] onMoved tidak tersedia', err);
      }
    }

    if (this.stateName === 'idle') this.scheduleWander();
  }

  dispose(): void {
    this.cancelTimers();
    this.unlistenMoved?.();
    this.unlistenMoved = null;
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.dragHandlers) {
      this.canvas.removeEventListener('pointerdown', this.dragHandlers.down);
      this.canvas.removeEventListener('pointermove', this.dragHandlers.move);
      window.removeEventListener('pointerup', this.dragHandlers.up);
      this.dragHandlers = null;
    }
  }

  /**
   * On X11/GTK, `outerPosition()` and `setPosition()` disagree by the invisible frame
   * offset (~37px on Pop!_OS), so feeding outerPosition back into setPosition drifts the
   * window. Calibrate the offset once and always convert desired outer coordinates.
   */
  private async setOuterPosition(x: number, y: number, calibrate = false): Promise<void> {
    if (!this.win) return;
    const inputX = Math.round(x + this.offset.x);
    const inputY = Math.round(y + this.offset.y);
    await this.win.setPosition(new PhysicalPosition(inputX, inputY)).catch(() => undefined);
    if (calibrate) {
      await new Promise((resolve) => window.setTimeout(resolve, 80));
      const actual = await this.win.outerPosition().catch(() => null);
      if (actual) {
        this.offset.x += Math.round(x) - actual.x;
        this.offset.y += Math.round(y) - actual.y;
        if (this.offset.x !== 0 || this.offset.y !== 0) {
          await this.win
            .setPosition(new PhysicalPosition(Math.round(x) + this.offset.x, Math.round(y) + this.offset.y))
            .catch(() => undefined);
        }
      }
    }
  }

  private cancelTimers(): void {
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.cancelWalk();
  }

  private cancelWalk(): void {
    this.walkToken++;
    this.walking = false;
    if (this.walkTimer !== null) {
      window.clearInterval(this.walkTimer);
      this.walkTimer = null;
    }
  }

  setAutoWander(enabled: boolean): void {
    this.autoWander = enabled;
    if (!enabled) {
      if (this.idleTimer !== null) {
        window.clearTimeout(this.idleTimer);
        this.idleTimer = null;
      }
    } else if (this.stateName === 'idle') {
      this.scheduleWander();
    }
  }

  setState(state: CharacterStateName): ReactionInfo {
    this.cancelTimers();
    if (state === 'walk') {
      const info = this.beginWalkState();
      return info;
    }
    this.stateName = state;
    const info = this.character.setState(state);
    this.callbacks.onStateChange?.(state, info);
    if (state === 'idle') {
      this.scheduleWander();
    }
    return info;
  }

  private beginWalkState(): ReactionInfo {
    this.stateName = 'walk';
    const info = this.character.setState('walk');
    this.callbacks.onStateChange?.('walk', info);
    void this.animateWander();
    return info;
  }

  private scheduleWander(delayMs?: number): void {
    if (!this.win || !this.autoWander || this.draggingWindow || this.walking) return;
    if (this.stateName !== 'idle') return;
    if (this.idleTimer !== null) window.clearTimeout(this.idleTimer);
    const delay = delayMs ?? 4500 + Math.random() * 4500;
    this.idleTimer = window.setTimeout(() => {
      this.idleTimer = null;
      if (this.stateName === 'idle' && this.autoWander && !this.draggingWindow) {
        this.beginWalkState();
      }
    }, delay);
  }

  private async animateWander(): Promise<void> {
    if (!this.win || !this.workArea) {
      // Browser preview: no Tauri window to move; just stay in walk state briefly.
      if (!this.win) {
        window.setTimeout(() => {
          if (this.stateName === 'walk') this.finishWalk();
        }, 900);
      } else {
        this.finishWalk();
      }
      return;
    }
    const win = this.win;
    const token = ++this.walkToken;
    try {
      const [pos, size] = await Promise.all([win.outerPosition(), win.outerSize()]);
      const wa = this.workArea;
      const minX = wa.x + 8;
      const maxX = Math.max(minX, wa.x + wa.width - size.width - 8);
      const minY = wa.y + 8;
      const maxY = Math.max(minY, wa.y + wa.height - size.height - 8);
      const y = Math.min(maxY, Math.max(minY, pos.y));
      const currentX = Math.min(maxX, Math.max(minX, pos.x));
      let targetX = minX + Math.random() * (maxX - minX);
      if (Math.abs(targetX - currentX) < 90) {
        targetX = currentX < minX + (maxX - minX) / 2
          ? currentX + 90 + Math.random() * Math.max(0, maxX - currentX - 90)
          : currentX - 90 - Math.random() * Math.max(0, currentX - minX - 90);
      }
      targetX = Math.min(maxX, Math.max(minX, targetX));
      const distance = Math.abs(targetX - currentX);
      if (distance < 4) {
        this.finishWalk();
        return;
      }
      // NOTE: do not mirror the Live2D model with a negative scale here. In WebKitGTK,
      // Live2D rendering becomes invisible once scale.x is negative, so the character
      // keeps its normal orientation while wandering.
      const duration = Math.max(700, Math.min(5500, (distance / 0.075)));
      const started = performance.now();
      this.walking = true;
      let sentX = pos.x;
      this.walkTimer = window.setInterval(() => {
        if (token !== this.walkToken) return;
        const t = Math.min(1, (performance.now() - started) / duration);
        const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        const x = currentX + (targetX - currentX) * eased;
        if (Math.abs(x - sentX) >= 1 || t >= 1) {
          sentX = x;
          this.win!
            .setPosition(new PhysicalPosition(Math.round(x + this.offset.x), Math.round(y + this.offset.y)))
            .catch(() => undefined);
        }
        if (t >= 1) {
          this.cancelWalk();
          this.finishWalk();
        }
      }, 33);
    } catch (err) {
      console.warn('[comphi] wander gagal', err);
      this.cancelWalk();
      this.finishWalk();
    }
  }

  private finishWalk(): void {
    this.cancelWalk();
    this.stateName = 'idle';
    const info = this.character.setState('idle');
    this.callbacks.onStateChange?.('idle', info);
    this.queueSavePosition();
    this.scheduleWander();
  }

  triggerReaction(): ReactionInfo {
    return this.character.randomReaction();
  }

  private attachDrag(): void {
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || !isTauri()) return;
      this.dragStart = { x: e.screenX, y: e.screenY };
    };
    const onMove = (e: PointerEvent) => {
      if (!this.dragStart || this.draggingWindow || !this.win) return;
      if (Math.hypot(e.screenX - this.dragStart.x, e.screenY - this.dragStart.y) > 5) {
        this.draggingWindow = true;
        this.dragStart = null;
        this.cancelTimers();
        this.win.startDragging().catch((err) => {
          console.warn('[comphi] drag gagal', err);
          this.draggingWindow = false;
        });
      }
    };
    const onUp = () => {
      this.dragStart = null;
      if (!this.draggingWindow) return;
      window.setTimeout(() => {
        this.draggingWindow = false;
        if (this.stateName !== 'idle') {
          this.setState('idle');
        } else {
          this.scheduleWander();
        }
        this.queueSavePosition();
      }, 220);
    };
    this.dragHandlers = { down: onDown, move: onMove, up: onUp };
    this.canvas.addEventListener('pointerdown', onDown);
    this.canvas.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  private queueSavePosition(): void {
    if (!this.win) return;
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(async () => {
      this.saveTimer = null;
      try {
        const pos = await this.win!.outerPosition();
        this.callbacks.onPositionChange?.(pos.x, pos.y);
      } catch {
        /* ignore */
      }
    }, 500);
  }
}
