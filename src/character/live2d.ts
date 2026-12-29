import { Application, Ticker } from 'pixi.js';
import { Live2DModel } from '@jannchie/pixi-live2d-display/cubism4';
import type { CharacterManifest, CharacterStateName, ReactionInfo, StateMapping } from './types';

interface MotionEntry {
  label: string;
  group: string;
  index: number;
}

export interface FitTarget {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface LocalBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface SilhouetteMask {
  width: number;
  height: number;
  data: Uint8Array;
}

interface FitTransform {
  scaleX: number;
  scaleY: number;
  posX: number;
  posY: number;
  pivotX: number;
  pivotY: number;
}

type ModelLike = Live2DModel & {
  internalModel: {
    width: number;
    height: number;
    motionManager: {
      definitions: Record<string, Array<{ File?: string; Name?: string }>>;
      expressionManager?: {
        definitions: Array<{ Name?: string }>;
        resetExpression?: () => void;
      };
    };
  };
};

function motionLabel(group: string, file: string | undefined, index: number): string {
  const base = (file || `motion_${index}`).replace(/^.*\//, '').replace(/\.motion3\.json$/i, '');
  const short = base.replace(/^mtnBody_/, '').replace(/^mtnFace_/, 'face:');
  return group ? `${group}:${short}` : short;
}

function findLabels(labels: string[], needles: string[], limit = 3): string[] {
  return labels
    .filter((label) => needles.some((n) => label.toLowerCase().includes(n)))
    .slice(0, limit);
}

export class Live2DCharacter {
  readonly manifest: CharacterManifest;
  readonly motions: string[];
  readonly expressions: string[];

  private readonly app: Application;
  private readonly model: ModelLike;
  private readonly catalog: MotionEntry[];
  private baseScale = 1;
  private facing: 1 | -1 = 1;
  private visibleBounds: LocalBounds = { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  private fitBounds: LocalBounds = { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  private silhouette: SilhouetteMask | null = null;
  private fitTransform: FitTransform = { scaleX: 1, scaleY: 1, posX: 0, posY: 0, pivotX: 0, pivotY: 0 };
  private lastTarget: FitTarget | null = null;

  constructor(app: Application, model: ModelLike, manifest: CharacterManifest) {
    this.app = app;
    this.model = model;
    this.manifest = manifest;

    const definitions = model.internalModel.motionManager.definitions || {};
    const catalog: MotionEntry[] = [];
    for (const group of Object.keys(definitions)) {
      const list = definitions[group] || [];
      list.forEach((motion, index) => {
        const label = motion.Name || motionLabel(group, motion.File, index);
        catalog.push({ label, group, index });
      });
    }
    this.catalog = catalog;
    this.motions = Array.from(new Set(catalog.map((entry) => entry.label)));
    this.expressions = (model.internalModel.motionManager.expressionManager?.definitions || [])
      .map((def, index) => def.Name || `exp_${index + 1}`);

    // Pointer interaction is handled by PetController against the measured silhouette,
    // so Pixi's padded bounds hit-area must not swallow or emit taps on its own.
    model.eventMode = 'none';
    // PixiJS 8.15+ garbage-collects unused texture sources after ~60-90s. Live2D draws
    // through its own raw WebGL path, so Pixi never marks these textures as recently used;
    // after the first GC sweep the model turned into a black silhouette. Keep the model's
    // textures alive for as long as the model exists.
    for (const texture of model.textures ?? []) {
      if (texture?.source) texture.source.autoGarbageCollect = false;
    }
    app.stage.addChild(model);
    this.ensureManifestDefaults();
  }

  /**
   * Measure the real rendered silhouette once at load. The Live2D canvas (2164×3188 for
   * Zundamon) has large transparent margins around the art and the artwork even overflows
   * its bottom, so fitting `model.width/height` left huge empty top/left padding and clipped
   * the feet. We draw the model at a neutral fitted scale once, read the alpha channel back
   * with WebGL, and keep both the alpha bounding box (in model-local coordinates) and a
   * small normalized silhouette mask for pointer hit-testing.
   * We also sample every expression pose directly on the Cubism core (no animation wait) to
   * build a pose-safe fit box: expression poses (arms out, raised ears, head up) can extend
   * well beyond the neutral silhouette, and the frame must never clip them even at 0 padding.
   */
  async measureVisibleBounds(modelUrl: string): Promise<void> {
    try {
      // Let the ticker upload textures and update world transforms before measuring.
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });

      const im = this.model.internalModel as unknown as {
        width: number;
        height: number;
        coreModel: {
          getDrawableCount: () => number;
          getDrawableOpacity: (index: number) => number;
          getDrawableDynamicFlagIsVisible: (index: number) => boolean;
          getParameterCount: () => number;
          getParameterIndex: (id: string) => number;
          getParameterValueByIndex: (index: number) => number;
          setParameterValueByIndex: (index: number, value: number) => void;
          addParameterValueByIndex: (index: number, value: number, weight?: number) => void;
          multiplyParameterValueByIndex: (index: number, value: number, weight?: number) => void;
          update: () => void;
        };
        getDrawableVertices: (index: number) => Float32Array;
        localTransform?: { a: number; b: number; c: number; d: number; tx: number; ty: number };
      };
      const lt = im.localTransform;
      const mapVertex = (x: number, y: number): [number, number] =>
        lt ? [lt.a * x + lt.c * y + lt.tx, lt.b * x + lt.d * y + lt.ty] : [x, y];
      const core = im.coreModel;
      const count = core.getDrawableCount();
      const computeMesh = (): LocalBounds => {
        const bounds: LocalBounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        for (let i = 0; i < count; i++) {
          const opacity = core.getDrawableOpacity(i);
          const visible = core.getDrawableDynamicFlagIsVisible(i);
          if (!visible || opacity <= 0.01) continue;
          const verts = im.getDrawableVertices(i);
          for (let j = 0; j < verts.length; j += 2) {
            const [x, y] = mapVertex(verts[j], verts[j + 1]);
            if (x < bounds.minX) bounds.minX = x;
            if (x > bounds.maxX) bounds.maxX = x;
            if (y < bounds.minY) bounds.minY = y;
            if (y > bounds.maxY) bounds.maxY = y;
          }
        }
        return bounds;
      };
      let mesh = computeMesh();
      if (!Number.isFinite(mesh.minX)) {
        mesh = { minX: 0, minY: 0, maxX: im.width || 1, maxY: im.height || 1 };
      }

      const renderer = this.app.renderer as unknown as {
        gl?: WebGL2RenderingContext;
        render: (container: unknown) => void;
        screen: { width: number; height: number };
      };
      const gl = renderer.gl;
      const canvas = this.app.canvas as unknown as HTMLCanvasElement;
      const model = this.model;
      const prevAnchor = { x: model.anchor.x, y: model.anchor.y };
      const prevScale = { x: model.scale.x, y: model.scale.y };
      const prevPos = { x: model.position.x, y: model.position.y };
      const measureW = renderer.screen.width || this.app.screen.width || 320;
      const measureH = renderer.screen.height || this.app.screen.height || 430;

      model.anchor.set(0.5, 0.5);
      const pivotX = im.width * 0.5;
      const pivotY = im.height * 0.5;
      const meshW = Math.max(1, mesh.maxX - mesh.minX);
      const meshH = Math.max(1, mesh.maxY - mesh.minY);
      const usableW = measureW * 0.96;
      const usableH = measureH * 0.96;
      const scale = Math.min(usableW / meshW, usableH / meshH);
      const meshCx = (mesh.minX + mesh.maxX) / 2;
      const meshCy = (mesh.minY + mesh.maxY) / 2;
      const posX = measureW / 2 - scale * (meshCx - pivotX);
      const posY = measureH / 2 - scale * (meshCy - pivotY);
      model.scale.set(scale, scale);
      model.position.set(posX, posY);

      let bounds: LocalBounds = { ...mesh };
      let mask: SilhouetteMask | null = null;

      if (gl && canvas) {
        // One rendered frame at the neutral pose updates the model's world transform.
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => resolve());
        });
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        renderer.render(this.app.stage);
        const cw = canvas.width;
        const ch = canvas.height;
        const buf = new Uint8Array(cw * ch * 4);
        gl.readPixels(0, 0, cw, ch, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        const resX = cw / measureW;
        const resY = ch / measureH;
        const THRESHOLD = 16;
        let minPx = cw;
        let maxPx = -1;
        let minPy = ch;
        let maxPy = -1;
        for (let py = 0; py < ch; py++) {
          const row = py * cw * 4;
          for (let px = 0; px < cw; px++) {
            if (buf[row + px * 4 + 3] <= THRESHOLD) continue;
            if (px < minPx) minPx = px;
            if (px > maxPx) maxPx = px;
            const topY = ch - 1 - py;
            if (topY < minPy) minPy = topY;
            if (topY > maxPy) maxPy = topY;
          }
        }
        if (maxPx >= minPx && maxPy >= minPy) {
          const cssX0 = minPx / resX;
          const cssX1 = (maxPx + 1) / resX;
          const cssY0 = minPy / resY;
          const cssY1 = (maxPy + 1) / resY;
          bounds = {
            minX: pivotX + (cssX0 - posX) / scale,
            maxX: pivotX + (cssX1 - posX) / scale,
            minY: pivotY + (cssY0 - posY) / scale,
            maxY: pivotY + (cssY1 - posY) / scale,
          };
          const bw = cssX1 - cssX0;
          const bh = cssY1 - cssY0;
          const aspect = bw / Math.max(1, bh);
          const maxDim = 160;
          const maskW = aspect >= 1 ? maxDim : Math.max(1, Math.round(maxDim * aspect));
          const maskH = aspect >= 1 ? Math.max(1, Math.round(maxDim / aspect)) : maxDim;
          const data = new Uint8Array(maskW * maskH);
          for (let py = 0; py < ch; py++) {
            const topY = ch - 1 - py;
            if (topY < minPy || topY > maxPy) continue;
            const row = py * cw * 4;
            const my = Math.min(maskH - 1, Math.max(0, Math.floor(((topY + 0.5) / resY - cssY0) / bh * maskH)));
            for (let px = 0; px < cw; px++) {
              if (px < minPx || px > maxPx) continue;
              if (buf[row + px * 4 + 3] <= THRESHOLD) continue;
              const mx = Math.min(maskW - 1, Math.max(0, Math.floor(((px + 0.5) / resX - cssX0) / bw * maskW)));
              data[my * maskW + mx] = 1;
            }
          }
          mask = { width: maskW, height: maskH, data };
        }
      }

      model.scale.set(prevScale.x, prevScale.y);
      model.position.set(prevPos.x, prevPos.y);
      model.anchor.set(prevAnchor.x, prevAnchor.y);
      this.visibleBounds = bounds;

      // Sample every expression pose on the Cubism core to find the full pose envelope
      // (arms out / ears up / head tilted). Done synchronously after fetching the expression
      // files so no animation has to play at startup.
      let poseMesh: LocalBounds = { ...mesh };
      try {
        const motionManager = this.model.internalModel.motionManager as unknown as {
          expressionManager?: { definitions?: Array<{ Name?: string; File?: string }> };
        };
        const defs = motionManager.expressionManager?.definitions ?? [];
        if (defs.length > 0) {
          const baseHref = window.location.href;
          const modelHref = new URL(modelUrl, baseHref).href;
          const jsons = await Promise.all(
            defs.map((def): Promise<{ Parameters?: Array<{ Id: string; Value: number; Blend?: string }> } | null> => {
              if (!def.File) return Promise.resolve(null);
              try {
                const fileUrl = new URL(def.File, modelHref).href;
                return fetch(fileUrl)
                  .then((res) => (res.ok ? (res.json() as Promise<{ Parameters?: Array<{ Id: string; Value: number; Blend?: string }> }>) : null))
                  .catch(() => null);
              } catch {
                return Promise.resolve(null);
              }
            }),
          );
          const paramCount = core.getParameterCount();
          const baseline: number[] = [];
          for (let i = 0; i < paramCount; i++) baseline.push(core.getParameterValueByIndex(i));
          const measure = (): LocalBounds => {
            const bb: LocalBounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
            for (let i = 0; i < count; i++) {
              const opacity = core.getDrawableOpacity(i);
              const visible = core.getDrawableDynamicFlagIsVisible(i);
              if (!visible || opacity <= 0.01) continue;
              const verts = im.getDrawableVertices(i);
              for (let j = 0; j < verts.length; j += 2) {
                const [x, y] = mapVertex(verts[j], verts[j + 1]);
                if (x < bb.minX) bb.minX = x;
                if (x > bb.maxX) bb.maxX = x;
                if (y < bb.minY) bb.minY = y;
                if (y > bb.maxY) bb.maxY = y;
              }
            }
            return bb;
          };
          for (const json of jsons) {
            if (!json?.Parameters?.length) continue;
            for (let i = 0; i < paramCount; i++) core.setParameterValueByIndex(i, baseline[i]);
            for (const p of json.Parameters) {
              const idx = core.getParameterIndex(p.Id);
              if (idx < 0) continue;
              if (p.Blend === 'Multiply') core.multiplyParameterValueByIndex(idx, p.Value, 1);
              else if (p.Blend === 'Overwrite') core.setParameterValueByIndex(idx, p.Value);
              else core.addParameterValueByIndex(idx, p.Value, 1);
            }
            core.update();
            const bb = measure();
            if (Number.isFinite(bb.minX)) {
              if (bb.minX < poseMesh.minX) poseMesh.minX = bb.minX;
              if (bb.maxX > poseMesh.maxX) poseMesh.maxX = bb.maxX;
              if (bb.minY < poseMesh.minY) poseMesh.minY = bb.minY;
              if (bb.maxY > poseMesh.maxY) poseMesh.maxY = bb.maxY;
            }
          }
          for (let i = 0; i < paramCount; i++) core.setParameterValueByIndex(i, baseline[i]);
          core.update();
        }
      } catch (err) {
        console.warn('[comphi] gagal mengukur pose bounds', err);
      }

      // Safe fit box: centered on the neutral silhouette horizontally, tall enough to cover
      // the union of neutral alpha, neutral mesh and all expression poses, plus 1.5% slack.
      const neutralCx = (bounds.minX + bounds.maxX) / 2;
      const neutralHalfW = (bounds.maxX - bounds.minX) / 2;
      const halfW = Math.max(neutralHalfW, neutralCx - poseMesh.minX, poseMesh.maxX - neutralCx);
      const top = Math.min(bounds.minY, poseMesh.minY);
      const bottom = Math.max(bounds.maxY, poseMesh.maxY);
      const slackX = halfW * 2 * 0.015;
      const slackY = (bottom - top) * 0.015;
      this.fitBounds = {
        minX: neutralCx - halfW - slackX,
        minY: top - slackY,
        maxX: neutralCx + halfW + slackX,
        maxY: bottom + slackY,
      };
      this.silhouette = mask;
    } catch (err) {
      console.warn('[comphi] gagal mengukur bounds karakter', err);
      const im = this.model.internalModel;
      const fallback = { minX: 0, minY: 0, maxX: im.width || 1, maxY: im.height || 1 };
      this.visibleBounds = fallback;
      this.fitBounds = fallback;
      this.silhouette = null;
    }
  }

  get l2d(): Live2DModel {
    return this.model;
  }

  private ensureManifestDefaults(): void {
    if (!this.manifest.states || Object.keys(this.manifest.states).length === 0) {
      const states: Partial<Record<CharacterStateName, StateMapping>> = {
        idle: {},
        walk: {},
        think: {
          motions: findLabels(this.motions, ['think', 'idea']),
          expressions: findLabels(this.expressions, ['think', 'serious']),
        },
        talk: {
          motions: findLabels(this.motions, ['talk', 'mouth', 'speak']),
          expressions: findLabels(this.expressions, ['smile', 'happy', 'laugh']),
        },
        listen: {
          expressions: findLabels(this.expressions, ['listen', 'neutral', 'shy']),
        },
        sleep: {
          expressions: findLabels(this.expressions, ['sleep', 'closed', 'rest']),
        },
      };
      this.manifest.states = states;
    }
  }

  private pick<T>(items: T[] | undefined): T | undefined {
    if (!items || items.length === 0) return undefined;
    return items[Math.floor(Math.random() * items.length)];
  }

  playMotion(label: string | undefined): boolean {
    if (!label) return false;
    const entry = this.catalog.find((item) => item.label === label);
    if (!entry) return false;
    this.model.motion(entry.group, entry.index).catch((err) => console.warn('[comphi] motion gagal', label, err));
    return true;
  }

  playExpression(name: string | undefined): boolean {
    if (!name || !this.expressions.includes(name)) return false;
    this.model.expression(name).catch((err) => console.warn('[comphi] expression gagal', name, err));
    return true;
  }

  applyMapping(mapping: StateMapping | undefined): ReactionInfo {
    const result: ReactionInfo = {};
    if (!mapping) return result;
    const motion = this.pick(mapping.motions);
    if (this.playMotion(motion)) result.motion = motion;
    const expression = this.pick(mapping.expressions);
    if (this.playExpression(expression)) result.expression = expression;
    return result;
  }

  setState(state: CharacterStateName): ReactionInfo {
    return this.applyMapping(this.manifest.states?.[state]);
  }

  randomReaction(): ReactionInfo {
    const reactions = this.manifest.reactions;
    if (reactions && reactions.length > 0) {
      return this.applyMapping(this.pick(reactions));
    }
    const result: ReactionInfo = {};
    const motion = this.pick(this.motions);
    if (this.playMotion(motion)) result.motion = motion;
    const expression = this.pick(this.expressions.filter((name) => !name.startsWith('pose_')));
    if (this.playExpression(expression)) result.expression = expression;
    return result;
  }

  resetExpression(): void {
    this.model.internalModel.motionManager.expressionManager?.resetExpression?.();
  }

  setFacing(direction: 1 | -1): void {
    this.facing = direction;
    if (this.lastTarget) {
      this.fit(this.lastTarget);
    } else {
      this.model.scale.set(this.baseScale * direction, this.baseScale);
    }
  }

  /** Fit the measured visible silhouette into the given window-space rectangle. */
  fit(target: FitTarget): void {
    this.lastTarget = target;
    const tuning = this.manifest.tuning || {};
    const tuningScale = tuning.scale ?? 1;
    const b = this.fitBounds;
    const vw = Math.max(1, b.maxX - b.minX);
    const vh = Math.max(1, b.maxY - b.minY);
    this.baseScale = Math.min(target.width / vw, target.height / vh) * tuningScale;
    const scaleX = this.baseScale * this.facing;
    const scaleY = this.baseScale;
    this.model.anchor.set(0.5, 0.5);
    const pivotX = this.model.internalModel.width * 0.5;
    const pivotY = this.model.internalModel.height * 0.5;
    const visCx = (b.minX + b.maxX) / 2;
    const visCy = (b.minY + b.maxY) / 2;
    const targetCx = target.x + target.width / 2;
    const targetCy = target.y + target.height / 2;
    const posX = targetCx - scaleX * (visCx - pivotX) + (tuning.offsetX ?? 0);
    const posY = targetCy - scaleY * (visCy - pivotY) + (tuning.offsetY ?? 0);
    this.model.scale.set(scaleX, scaleY);
    this.model.position.set(posX, posY);
    this.fitTransform = { scaleX, scaleY, posX, posY, pivotX, pivotY };
  }

  /**
   * True when a viewport-space point lies on the rendered character silhouette.
   * Transparent corners/padding return false so they never start drag/lift/click.
   */
  containsPoint(clientX: number, clientY: number): boolean {
    const t = this.fitTransform;
    if (!t.scaleX || !t.scaleY) return false;
    const localX = t.pivotX + (clientX - t.posX) / t.scaleX;
    const localY = t.pivotY + (clientY - t.posY) / t.scaleY;
    const b = this.visibleBounds;
    const u = (localX - b.minX) / Math.max(1, b.maxX - b.minX);
    const v = (localY - b.minY) / Math.max(1, b.maxY - b.minY);
    if (u < 0 || u > 1 || v < 0 || v > 1) return false;
    const mask = this.silhouette;
    if (!mask) return true;
    const mx = Math.min(mask.width - 1, Math.max(0, Math.floor(u * mask.width)));
    const my = Math.min(mask.height - 1, Math.max(0, Math.floor(v * mask.height)));
    for (let dy = -1; dy <= 1; dy++) {
      const y = my + dy;
      if (y < 0 || y >= mask.height) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const x = mx + dx;
        if (x < 0 || x >= mask.width) continue;
        if (mask.data[y * mask.width + x]) return true;
      }
    }
    return false;
  }

  dispose(): void {
    try {
      this.app.stage.removeChild(this.model);
      this.model.destroy({ children: true });
    } catch (err) {
      console.warn('[comphi] gagal dispose model', err);
    }
  }
}

export async function createLive2DCharacter(
  app: Application,
  modelUrl: string,
  manifest: CharacterManifest,
): Promise<Live2DCharacter> {
  const model = (await Live2DModel.from(modelUrl, {
    ticker: Ticker.shared,
    autoHitTest: false,
    autoFocus: true,
  })) as ModelLike;
  const character = new Live2DCharacter(app, model, manifest);
  await character.measureVisibleBounds(modelUrl);
  return character;
}
