export type CharacterStateName = 'idle' | 'walk' | 'think' | 'talk' | 'listen' | 'sleep';

export const CHARACTER_STATES: CharacterStateName[] = ['idle', 'walk', 'think', 'talk', 'listen', 'sleep'];

export const STATE_LABEL: Record<CharacterStateName, string> = {
  idle: 'Idle',
  walk: 'Walk',
  think: 'Think',
  talk: 'Talk',
  listen: 'Listen',
  sleep: 'Sleep',
};

export interface StateMapping {
  motions?: string[];
  expressions?: string[];
}

export type ReactionMapping = StateMapping;

export interface CharacterTuning {
  scale?: number;
  offsetX?: number;
  offsetY?: number;
}

export interface CharacterManifest {
  id?: string;
  name?: string;
  credit?: string;
  license?: string;
  model?: string;
  tuning?: CharacterTuning;
  states?: Partial<Record<CharacterStateName, StateMapping>>;
  reactions?: ReactionMapping[];
}

export interface CharacterSummary {
  id: string;
  name: string;
  source: 'builtin' | 'custom';
  hasManifest: boolean;
  model: string | null;
}

export interface CharacterSource {
  id: string;
  summary: CharacterSummary;
  manifest: CharacterManifest;
  modelUrl: string;
  /** Free blob URLs created for a custom character. */
  cleanup: () => void;
}

export interface AppConfig {
  selected_character?: string | null;
  window_x?: number | null;
  window_y?: number | null;
}

export interface ReactionInfo {
  motion?: string;
  expression?: string;
}
