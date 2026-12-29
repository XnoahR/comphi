import { isTauri } from '@tauri-apps/api/core';
import { currentMonitor, getCurrentWindow, primaryMonitor } from '@tauri-apps/api/window';
import { LogicalSize, PhysicalPosition } from '@tauri-apps/api/dpi';
import type { AppConfig, CharacterStateName, ReactionInfo } from './types';
import type { Live2DCharacter } from './live2d';

interface WorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type LiftPhase = 'idle' | 'pressed' | 'lifted' | 'falling' | 'settle';

export interface LiftVisual {
  phase: LiftPhase;
  lift: number;
  maxLift: number;
  tilt: number;
  scaleX: number;
  scaleY: number;
}

export interface PetCallbacks {
  onStateChange?: (state: CharacterStateName, info: ReactionInfo) => void;
  onPositionChange?: (x: number, y: number) => void;
  onLiftVisual?: (visual: LiftVisual) => void;
  onTap?: () => void;
}

export interface PetVerticalPlacement {
  x: number;
  y: number;
  /** 0 = top of the work area, 100 = bottom (window fully visible). */
  percent: number;
}

const MAX_LIFT_RATIO = 0.42;
const MAX_TILT = 7;
const LIFT_THRESHOLD = 3;
const DROP_GRAVITY = 1900;

export class PetController {
  private readonly character: Live2DCharacter;
  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: PetCallbacks;
  private readonly win = isTauri() ? getCurrentWindow() : null;

  private stateName: CharacterStateName = 'idle';
  private autoWander = true;

  private workArea: WorkArea | null = null;
  private offset = { x: 0, y: 0 };
  private idleTimer: number | null = null;
  private walkTimer: number | null = null;
  private walkToken = 0;
  private walking = false;
  private saveTimer: number | null = null;
  private unlistenMoved: (() => void) | null = null;
  private resizePending: { width: number; height: number } | null = null;
  private resizeWaiters: Array<() => void> = [];
  private resizeRunning = false;

  // Lift (layout B): while held and dragged up, the Tauri window itself rises.
  private liftPhase: LiftPhase = 'idle';
  private grabbed = false;
  private moved = false;
  private liftReady = false;
  private liftMoving = false;
  private liftToken = 0;
  private liftPointerId: number | null = null;
  private liftStart = { x: 0, y: 0 };
  private liftPointer = { x: 0, y: 0 };
  private liftLastY = 0;
  private liftLastT = 0;
  private liftBase = { x: 0, y: 0 };
  private liftBaseReady = false;
  private liftValue = 0;
  private liftOffsetX = 0;
  private liftMinX: number | null = null;
  private liftMaxX: number | null = null;
  private liftMax = 0;
  /** Lift distance that maps to the full visual stretch/shadow fade (the old 42% cap). */
  private liftVisualMax = 0;
  private liftTilt = 0;
  private liftVelocity = 0;
  private liftDirty = false;
  private liftRaf = 0;
  private dropRaf = 0;
  private liftHandlers: {
    down: (e: PointerEvent) => void;
    move: (e: PointerEvent) => void;
    up: (e: PointerEvent) => void;
    cancel: (e: PointerEvent) => void;
  } | null = null;

  constructor(character: Live2DCharacter, canvas: HTMLCanvasElement, callbacks: PetCallbacks = {}) {
    this.character = character;
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.attachLift();
  }

  get state(): CharacterStateName {
    return this.stateName;
  }

  /** True while a lift/drop is in progress, used to suppress click reactions. */
  get isDragging(): boolean {
    return this.liftPhase !== 'idle';
  }

  private async ensureWorkArea(): Promise<void> {
    if (this.workArea) return;
    const monitor = (await currentMonitor().catch(() => null)) ?? (await primaryMonitor().catch(() => null));
    if (monitor?.workArea) {
      const wa = monitor.workArea;
      this.workArea = { x: wa.position.x, y: wa.position.y, width: wa.size.width, height: wa.size.height };
    }
  }

  async initWindow(saved: AppConfig, restorePosition = true): Promise<void> {
    if (!this.win) return;
    await this.ensureWorkArea();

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
          if (!this.walking && !this.liftMoving) this.queueSavePosition();
        });
      } catch (err) {
        console.warn('[comphi] onMoved tidak tersedia', err);
      }
    }

    if (this.stateName === 'idle') this.scheduleWander();
  }

  /** Resize the pet window while keeping its bottom-center anchor on screen. */
  resizeWindow(width: number, height: number): Promise<void> {
    if (!this.win) return Promise.resolve();
    // Coalesce rapid slider bursts: only the latest requested size runs, and callers settle
    // after it has been applied.
    this.resizePending = { width, height };
    return new Promise((resolve) => {
      this.resizeWaiters.push(resolve);
      if (!this.resizeRunning) void this.drainResize();
    });
  }

  private async drainResize(): Promise<void> {
    this.resizeRunning = true;
    try {
      while (this.resizePending) {
        const next = this.resizePending;
        this.resizePending = null;
        await this.performResize(next.width, next.height);
      }
      const waiters = this.resizeWaiters;
      this.resizeWaiters = [];
      waiters.forEach((resolve) => resolve());
    } finally {
      this.resizeRunning = false;
      if (this.resizePending) void this.drainResize();
    }
  }

  private async performResize(width: number, height: number): Promise<void> {
    if (!this.win) return;
    await this.ensureWorkArea();
    this.cancelTimers();
    const win = this.win;
    try {
      const [pos, size] = await Promise.all([win.outerPosition(), win.outerSize()]);
      const anchorX = pos.x + size.width / 2;
      const anchorY = pos.y + size.height;
      await win.setSize(new LogicalSize(width, height)).catch((err) => {
        console.warn('[comphi] setSize gagal', err);
      });
      await new Promise((resolve) => window.setTimeout(resolve, 80));
      const newSize = await win.outerSize().catch(() => null);
      const newW = newSize?.width ?? width;
      const newH = newSize?.height ?? height;
      let x = Math.round(anchorX - newW / 2);
      let y = Math.round(anchorY - newH);
      const wa = (await this.monitorWorkArea()) ?? this.workArea;
      if (wa) {
        this.workArea = wa;
        const minX = wa.x + 8;
        const maxX = Math.max(minX, wa.x + wa.width - newW - 8);
        const minY = wa.y + 8;
        const maxY = Math.max(minY, wa.y + wa.height - newH - 8);
        x = Math.min(maxX, Math.max(minX, x));
        y = Math.min(maxY, Math.max(minY, y));
      }
      await this.setOuterPosition(x, y, true);
      this.queueSavePosition();
    } catch (err) {
      console.warn('[comphi] resize gagal', err);
    }
    if (this.stateName === 'idle') this.scheduleWander();
  }

  /** Work area of the monitor the pet window is on right now (cached one as fallback). */
  private async monitorWorkArea(): Promise<WorkArea | null> {
    const monitor = (await currentMonitor().catch(() => null)) ?? (await primaryMonitor().catch(() => null));
    const wa = monitor?.workArea;
    if (wa) return { x: wa.position.x, y: wa.position.y, width: wa.size.width, height: wa.size.height };
    return this.workArea;
  }

  /** 0–100 vertical position of the pet window inside the work area it currently sits in. */
  async readYPercent(): Promise<number | null> {
    if (!this.win) return null;
    try {
      const [pos, size] = await Promise.all([this.win.outerPosition(), this.win.outerSize()]);
      const wa = await this.monitorWorkArea();
      if (!wa) return null;
      const band = this.verticalBand(wa, size.height);
      if (!band) return 0;
      return Math.round(Math.min(100, Math.max(0, ((pos.y - band.min) / (band.max - band.min)) * 100)));
    } catch {
      return null;
    }
  }

  /**
   * The Y range the window may occupy inside a work area. The same 8px inset is used by the
   * restore/wander/lift clamps, so a position set here survives a restart unchanged.
   */
  private verticalBand(wa: WorkArea, windowHeight: number): { min: number; max: number } | null {
    const inset = 8;
    const min = wa.y + inset;
    const max = Math.max(min, wa.y + wa.height - windowHeight - inset);
    return max > min ? { min, max } : null;
  }

  /**
   * Move the pet window vertically inside the work area of its current monitor, keeping X.
   * 0 = top of the work area, 100 = window fully at the bottom. Used by the Settings slider.
   */
  async moveToYPercent(percent: number): Promise<PetVerticalPlacement | null> {
    if (!this.win) return null;
    const win = this.win;
    try {
      // Stop an ongoing wander so its interval cannot push the old Y back.
      if (this.walking) this.finishWalk();
      const [pos, size] = await Promise.all([win.outerPosition(), win.outerSize()]);
      const wa = await this.monitorWorkArea();
      if (!wa) return null;
      const p = Math.min(100, Math.max(0, Math.round(percent)));
      const band = this.verticalBand(wa, size.height);
      const y = band ? Math.round(band.min + ((band.max - band.min) * p) / 100) : wa.y + 8;
      const minX = wa.x + 8;
      const maxX = Math.max(minX, wa.x + wa.width - size.width - 8);
      const x = Math.min(maxX, Math.max(minX, pos.x));
      await this.setOuterPosition(x, y);
      this.workArea = wa;
      this.queueSavePosition();
      return { x, y, percent: p };
    } catch (err) {
      console.warn('[comphi] set vertical position gagal', err);
      return null;
    }
  }

  dispose(): void {
    this.cancelTimers();
    this.cancelLift();
    this.unlistenMoved?.();
    this.unlistenMoved = null;
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.liftHandlers) {
      this.canvas.removeEventListener('pointerdown', this.liftHandlers.down);
      window.removeEventListener('pointermove', this.liftHandlers.move);
      window.removeEventListener('pointerup', this.liftHandlers.up);
      window.removeEventListener('pointercancel', this.liftHandlers.cancel);
      this.liftHandlers = null;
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
      this.cancelTimers();
      if (this.stateName === 'walk') {
        this.stateName = 'idle';
        const info = this.character.setState('idle');
        this.callbacks.onStateChange?.('idle', info);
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
    if (!this.win || !this.autoWander || this.grabbed || this.liftMoving || this.walking) return;
    if (this.stateName !== 'idle') return;
    if (this.idleTimer !== null) window.clearTimeout(this.idleTimer);
    const delay = delayMs ?? 4500 + Math.random() * 4500;
    this.idleTimer = window.setTimeout(() => {
      this.idleTimer = null;
      if (this.stateName === 'idle' && this.autoWander && !this.grabbed && !this.liftMoving) {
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

  // -------------------------------------------------------------------------
  // Lift interaction (layout B: the window rises with the character)
  // -------------------------------------------------------------------------

  private attachLift(): void {
    const down = (e: PointerEvent) => this.onLiftDown(e);
    const move = (e: PointerEvent) => this.onLiftMove(e);
    const up = (e: PointerEvent) => this.onLiftUp(e);
    const cancel = (e: PointerEvent) => this.onLiftUp(e);
    this.liftHandlers = { down, move, up, cancel };
    this.canvas.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  }

  private onLiftDown(e: PointerEvent): void {
    if (e.button !== 0 || !isTauri() || !this.win) return;
    if (this.liftPhase === 'falling' || this.liftPhase === 'settle') return;
    if (this.grabbed) return;
    // Only the visible character silhouette is grabbable; transparent window corners ignore clicks.
    if (!this.character.containsPoint(e.clientX, e.clientY)) return;

    if (this.stateName === 'walk') {
      this.cancelWalk();
      this.stateName = 'idle';
      const info = this.character.setState('idle');
      this.callbacks.onStateChange?.('idle', info);
    }
    this.cancelTimers();
    this.cancelDrop();

    this.grabbed = true;
    this.moved = false;
    this.liftReady = false;
    this.liftBaseReady = false;
    this.liftMoving = true;
    this.liftPointerId = e.pointerId;
    this.liftStart = { x: e.screenX, y: e.screenY };
    this.liftPointer = { x: e.screenX, y: e.screenY };
    this.liftLastY = e.screenY;
    this.liftLastT = performance.now();
    this.liftVelocity = 0;
    this.liftValue = 0;
    this.liftOffsetX = 0;
    this.liftTilt = 0;
    this.liftDirty = false;
    this.setLiftPhase('pressed');
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* ignore capture failure */
    }
    void this.beginLift();
  }

  private async beginLift(): Promise<void> {
    const win = this.win;
    if (!win) return;
    const token = ++this.liftToken;
    try {
      // Use the work area of the monitor the pet is on right now (it may differ from the cached one).
      const wa = await this.monitorWorkArea();
      if (wa) this.workArea = wa;
      const [pos, size] = await Promise.all([win.outerPosition(), win.outerSize().catch(() => null)]);
      if (token !== this.liftToken || !this.grabbed) return;
      this.liftBase = { x: pos.x, y: pos.y };
      const height = size?.height ?? 338;
      const width = size?.width ?? 234;
      // Lift as far as the work area allows above the window (down to workArea.y + 8), not just
      // 42% of the window height. Without a work area, keep the old proportional fallback.
      const room = this.workArea ? Math.max(0, pos.y - (this.workArea.y + 8)) : Math.round(height * MAX_LIFT_RATIO);
      this.liftMax = Math.max(0, room);
      // Stretch, tilt and the shadow fade still saturate over the first ~42% of a window height,
      // so a full-screen lift does not look frozen at "maximum stretch" the whole way up.
      this.liftVisualMax = Math.min(this.liftMax, Math.round(height * MAX_LIFT_RATIO));
      if (this.workArea) {
        this.liftMinX = this.workArea.x + 8;
        this.liftMaxX = Math.max(this.liftMinX, this.workArea.x + this.workArea.width - width - 8);
      } else {
        this.liftMinX = null;
        this.liftMaxX = null;
      }
      this.liftReady = true;
      this.liftBaseReady = true;
      this.processLiftMove();
    } catch (err) {
      console.warn('[comphi] lift init gagal', err);
    }
  }

  private onLiftMove(e: PointerEvent): void {
    if (!this.grabbed) {
      if (this.liftPhase === 'idle') {
        this.canvas.classList.toggle('over-character', this.character.containsPoint(e.clientX, e.clientY));
      }
      return;
    }
    this.liftPointer = { x: e.screenX, y: e.screenY };
    this.processLiftMove();
  }

  private processLiftMove(): void {
    if (!this.grabbed || !this.liftReady) return;
    const dy = this.liftStart.y - this.liftPointer.y;
    const dx = this.liftPointer.x - this.liftStart.x;
    const wantsLift = this.liftValue > 0 || dy > LIFT_THRESHOLD;
    const wantsShift = Math.abs(dx) > LIFT_THRESHOLD;
    // A grab can move the pet sideways on the floor without lifting it.
    if (!wantsLift && !wantsShift) return;
    this.moved = true;

    const now = performance.now();
    const dt = Math.max(1, now - this.liftLastT);
    const nextLift = Math.max(0, Math.min(this.liftMax, dy));
    const k = this.liftVisualMax > 0 ? Math.min(1, nextLift / this.liftVisualMax) : 0;
    const tilt = Math.max(-MAX_TILT, Math.min(MAX_TILT, dx * 0.045 + k * -1.6));
    let targetX = this.liftBase.x + dx;
    if (this.liftMinX !== null) targetX = Math.max(this.liftMinX, targetX);
    if (this.liftMaxX !== null) targetX = Math.min(this.liftMaxX, targetX);
    this.liftOffsetX = targetX - this.liftBase.x;
    this.liftVelocity = Math.max(-600, Math.min(700, ((this.liftLastY - this.liftPointer.y) / dt) * 1000));
    this.liftLastY = this.liftPointer.y;
    this.liftLastT = now;
    this.liftValue = nextLift;
    this.liftTilt = tilt;
    this.setLiftPhase(nextLift > LIFT_THRESHOLD ? 'lifted' : 'pressed');
    this.queueWindowLift();
  }

  private setLiftPhase(phase: LiftPhase): void {
    this.liftPhase = phase;
    this.emitLift();
  }

  private emitLift(): void {
    const max = this.liftVisualMax;
    const k = max > 0 ? Math.min(1, Math.max(0, this.liftValue / max)) : 0;
    let scaleX = 1 + k * 0.018;
    let scaleY = 1 + k * 0.035;
    if (this.liftPhase === 'pressed') {
      scaleX = 1.045;
      scaleY = 0.955;
    }
    this.callbacks.onLiftVisual?.({
      phase: this.liftPhase,
      lift: this.liftValue,
      maxLift: max,
      tilt: this.liftTilt,
      scaleX,
      scaleY,
    });
  }

  private queueWindowLift(): void {
    if (!this.win || !this.liftMoving) return;
    this.liftDirty = true;
    if (this.liftRaf) return;
    this.liftRaf = requestAnimationFrame(() => {
      this.liftRaf = 0;
      if (!this.liftDirty) return;
      this.liftDirty = false;
      this.applyWindowLiftNow();
    });
  }

  private applyWindowLiftNow(): void {
    if (!this.win || !this.liftMoving) return;
    const x = Math.round(this.liftBase.x + this.liftOffsetX + this.offset.x);
    const y = Math.round(this.liftBase.y - this.liftValue + this.offset.y);
    void this.win.setPosition(new PhysicalPosition(x, y)).catch(() => undefined);
  }

  private releasePointer(): void {
    if (this.liftPointerId !== null) {
      try {
        if (this.canvas.hasPointerCapture(this.liftPointerId)) {
          this.canvas.releasePointerCapture(this.liftPointerId);
        }
      } catch {
        /* ignore */
      }
      this.liftPointerId = null;
    }
  }

  private onLiftUp(e: PointerEvent): void {
    if (!this.grabbed) return;
    if (this.liftPointerId !== null && e.pointerId !== this.liftPointerId) return;
    this.grabbed = false;
    this.liftReady = false;
    this.releasePointer();

    if (this.liftValue <= LIFT_THRESHOLD || this.liftPhase !== 'lifted') {
      const wasClick = !this.moved;
      this.cancelDrop();
      this.canvasSnapToBase();
      this.liftValue = 0;
      this.liftTilt = 0;
      this.liftVelocity = 0;
      this.liftMoving = false;
      this.liftDirty = false;
      if (this.liftRaf) {
        cancelAnimationFrame(this.liftRaf);
        this.liftRaf = 0;
      }
      this.setLiftPhase('idle');
      // A sideways grab on the floor still repositions the pet: keep the new X.
      this.commitLiftX();
      if (wasClick) this.callbacks.onTap?.();
      if (this.stateName === 'idle') this.scheduleWander();
      return;
    }

    if (!Number.isFinite(this.liftVelocity)) this.liftVelocity = 80;
    this.liftVelocity = Math.max(-600, Math.min(700, this.liftVelocity));
    this.setLiftPhase('falling');
    this.drop();
  }

  private canvasSnapToBase(): void {
    if (!this.win || !this.liftMoving || !this.liftBaseReady) return;
    this.liftValue = 0;
    this.applyWindowLiftNow();
  }

  /** Land the window at its (possibly shifted) X and run the drop animation from there. */
  private commitLiftX(): void {
    if (!this.liftBaseReady) {
      this.liftOffsetX = 0;
      return;
    }
    this.liftBase.x = Math.round(this.liftBase.x + this.liftOffsetX);
    this.liftOffsetX = 0;
    this.liftBaseReady = false;
    this.queueSavePosition();
  }

  private drop(): void {
    this.cancelDrop();
    let prev = performance.now();
    let v = this.liftVelocity * 0.25;
    let tiltV = this.liftTilt * 0.4;

    const frame = (now: number) => {
      const dt = Math.min(0.032, (now - prev) / 1000);
      prev = now;
      v -= DROP_GRAVITY * dt;
      this.liftValue += v * dt;
      this.liftTilt += tiltV * dt;
      tiltV *= 0.985;

      if (this.liftValue <= 0) {
        this.liftValue = 0;
        if (Math.abs(v) > 120) {
          v = -v * 0.28;
          this.liftPhase = 'settle';
          this.emitLift();
          this.applyWindowLiftNow();
          this.dropRaf = requestAnimationFrame(frame);
          return;
        }
        this.liftValue = 0;
        this.liftTilt = 0;
        this.liftVelocity = 0;
        this.dropRaf = 0;
        this.liftPhase = 'idle';
        this.emitLift();
        this.applyWindowLiftNow();
        this.finishLift();
        return;
      }
      if (this.liftValue > this.liftMax) {
        this.liftValue = this.liftMax;
        v = Math.min(v, 0);
      }
      this.liftTilt += (0 - this.liftTilt) * 0.02;
      this.emitLift();
      this.applyWindowLiftNow();
      this.dropRaf = requestAnimationFrame(frame);
    };
    this.dropRaf = requestAnimationFrame(frame);
  }

  private cancelDrop(): void {
    if (this.dropRaf) {
      cancelAnimationFrame(this.dropRaf);
      this.dropRaf = 0;
    }
  }

  private finishLift(): void {
    this.liftMoving = false;
    this.liftReady = false;
    this.liftDirty = false;
    this.liftValue = 0;
    this.liftTilt = 0;
    this.liftVelocity = 0;
    if (this.liftRaf) {
      cancelAnimationFrame(this.liftRaf);
      this.liftRaf = 0;
    }
    this.commitLiftX();
    if (this.stateName === 'idle') this.scheduleWander();
  }

  private cancelLift(): void {
    this.liftToken++;
    this.grabbed = false;
    this.moved = false;
    this.liftReady = false;
    this.liftBaseReady = false;
    this.releasePointer();
    this.cancelDrop();
    if (this.liftRaf) {
      cancelAnimationFrame(this.liftRaf);
      this.liftRaf = 0;
    }
    this.liftMoving = false;
    this.liftDirty = false;
    this.liftValue = 0;
    this.liftOffsetX = 0;
    this.liftTilt = 0;
    this.liftVelocity = 0;
    this.liftPhase = 'idle';
    this.emitLift();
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
