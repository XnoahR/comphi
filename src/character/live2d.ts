import { Application, Ticker } from 'pixi.js';
import { Live2DModel } from '@jannchie/pixi-live2d-display/cubism4';
import type { CharacterManifest, CharacterStateName, ReactionInfo, StateMapping } from './types';

interface MotionEntry {
  label: string;
  group: string;
  index: number;
}

type ModelLike = Live2DModel & {
  internalModel: {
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

    model.eventMode = 'static';
    model.cursor = 'pointer';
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
    this.model.scale.set(this.baseScale * direction, this.baseScale);
  }

  fit(width: number, height: number, offsetX = 0): void {
    const tuning = this.manifest.tuning || {};
    const tuningScale = tuning.scale ?? 1;
    this.model.scale.set(1, 1);
    const bw = this.model.width || 1;
    const bh = this.model.height || 1;
    this.baseScale = Math.min((width * 0.94) / bw, (height * 0.94) / bh) * tuningScale;
    this.model.anchor.set(0.5, 0.5);
    this.model.scale.set(this.baseScale * this.facing, this.baseScale);
    this.model.position.set(
      offsetX + width / 2 + (tuning.offsetX ?? 0),
      height / 2 + (tuning.offsetY ?? 0),
    );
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
    autoHitTest: true,
    autoFocus: true,
  })) as ModelLike;
  return new Live2DCharacter(app, model, manifest);
}
