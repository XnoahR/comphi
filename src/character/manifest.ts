import { invoke, isTauri } from '@tauri-apps/api/core';
import type { AppConfig, CharacterManifest, CharacterSource, CharacterSummary } from './types';

export const BUILTIN_ID = 'zundamon';
const BUILTIN_BASE = 'models/zundamon/';

interface CharacterListResult {
  dir: string | null;
  characters: CharacterSummary[];
}

interface RustCharactersList {
  dir: string;
  characters: Array<{ id: string; name: string; model: string | null; has_manifest: boolean }>;
}

interface RustCharacterBundle {
  manifest: CharacterManifest | null;
  files: Array<{ path: string; mime: string; data: string }>;
}

let builtinManifestPromise: Promise<CharacterManifest> | null = null;

async function fetchBuiltinManifest(): Promise<CharacterManifest> {
  if (!builtinManifestPromise) {
    builtinManifestPromise = fetch(BUILTIN_BASE + 'character.json').then((res) => {
      if (!res.ok) throw new Error(`gagal memuat manifest zundamon (${res.status})`);
      return res.json() as Promise<CharacterManifest>;
    });
  }
  return builtinManifestPromise;
}

export async function listCharacters(): Promise<CharacterListResult> {
  const characters: CharacterSummary[] = [];
  let dir: string | null = null;

  if (isTauri()) {
    try {
      const custom = await invoke<RustCharactersList>('list_custom_characters');
      dir = custom.dir;
      for (const c of custom.characters) {
        if (c.id === BUILTIN_ID) continue; // reserved for bundled Zundamon
        characters.push({
          id: c.id,
          name: c.name || c.id,
          source: 'custom',
          hasManifest: c.has_manifest,
          model: c.model,
        });
      }
    } catch (err) {
      console.warn('[comphi] gagal membaca karakter custom', err);
    }
  }

  // Bundled character always available (and acts as fallback).
  try {
    const manifest = await fetchBuiltinManifest();
    characters.push({
      id: BUILTIN_ID,
      name: manifest.name || 'Zundamon',
      source: 'builtin',
      hasManifest: true,
      model: manifest.model || 'zundamon.model3.json',
    });
  } catch (err) {
    console.warn('[comphi] manifest zundamon gagal dimuat', err);
  }

  return { dir, characters };
}

/** Default: saved selection, else `ayumu` when installed, else builtin Zundamon, else first. */
export function pickCharacterId(config: AppConfig, characters: CharacterSummary[]): string {
  const has = (id: string) => characters.some((c) => c.id === id);
  if (config.selected_character && has(config.selected_character)) return config.selected_character;
  if (has('ayumu')) return 'ayumu';
  if (has(BUILTIN_ID)) return BUILTIN_ID;
  return characters[0]?.id ?? BUILTIN_ID;
}

function normalizeRel(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.?\//, '');
}

function base64ToBlob(data: string, mime: string): Blob {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function motionLabelFromFile(file: string): string {
  const base = file.replace(/^.*\//, '').replace(/\.motion3\.json$/i, '');
  return base.replace(/^mtnBody_/, '').replace(/^mtnFace_/, 'face:');
}

function rewriteModelJson(json: Record<string, any>, urls: Map<string, string>): Record<string, any> {
  const resolve = (value: unknown): unknown => {
    if (typeof value !== 'string' || !value) return value;
    if (/^(blob:|data:|https?:)/i.test(value)) return value;
    return urls.get(normalizeRel(value)) ?? value;
  };
  const refs = json.FileReferences;
  if (refs && typeof refs === 'object') {
    if (typeof refs.Moc === 'string') refs.Moc = resolve(refs.Moc);
    if (Array.isArray(refs.Textures)) refs.Textures = refs.Textures.map(resolve);
    for (const key of ['Physics', 'DisplayInfo', 'Pose', 'UserData']) {
      if (typeof refs[key] === 'string') refs[key] = resolve(refs[key]);
    }
    if (Array.isArray(refs.Expressions)) {
      for (const exp of refs.Expressions) {
        if (exp && typeof exp === 'object' && exp.File) exp.File = resolve(exp.File);
      }
    }
    if (refs.Motions && typeof refs.Motions === 'object') {
      for (const group of Object.keys(refs.Motions)) {
        const list = refs.Motions[group];
        if (!Array.isArray(list)) continue;
        for (const motion of list) {
          if (motion && typeof motion === 'object' && motion.File) {
            const original = String(motion.File);
            if (!motion.Name) motion.Name = motionLabelFromFile(original);
            motion.File = resolve(original);
          }
        }
      }
    }
  }
  return json;
}

async function loadCustomCharacter(id: string): Promise<CharacterSource> {
  const bundle = await invoke<RustCharacterBundle>('load_custom_character', { id });
  const urls = new Map<string, string>();
  const created: string[] = [];
  for (const file of bundle.files) {
    const blob = base64ToBlob(file.data, file.mime);
    const url = URL.createObjectURL(blob);
    urls.set(normalizeRel(file.path), url);
    created.push(url);
  }
  const cleanup = () => {
    for (const url of created) URL.revokeObjectURL(url);
  };

  const manifest: CharacterManifest = { ...(bundle.manifest ?? {}) };
  manifest.id = manifest.id || id;
  manifest.name = manifest.name || id;

  let modelPath = manifest.model ? normalizeRel(manifest.model) : '';
  if (!modelPath || !urls.has(modelPath)) {
    modelPath = Array.from(urls.keys()).find((p) => p.endsWith('.model3.json')) || '';
  }
  if (!modelPath) {
    cleanup();
    throw new Error(`model3.json tidak ditemukan di folder karakter '${id}'`);
  }
  manifest.model = modelPath;

  const modelUrl = urls.get(modelPath)!;
  const modelJson = (await fetch(modelUrl).then((res) => res.json())) as Record<string, any>;
  rewriteModelJson(modelJson, urls);
  const rewrittenBlob = new Blob([JSON.stringify(modelJson)], { type: 'application/json' });
  const rewrittenUrl = URL.createObjectURL(rewrittenBlob);

  return {
    id,
    summary: {
      id,
      name: manifest.name,
      source: 'custom',
      hasManifest: !!bundle.manifest,
      model: modelPath,
    },
    manifest,
    modelUrl: rewrittenUrl,
    cleanup: () => {
      URL.revokeObjectURL(rewrittenUrl);
      cleanup();
    },
  };
}

async function loadBuiltinCharacter(): Promise<CharacterSource> {
  const manifest = { ...(await fetchBuiltinManifest()) };
  const modelPath = normalizeRel(manifest.model || 'zundamon.model3.json');
  manifest.model = modelPath;
  return {
    id: BUILTIN_ID,
    summary: {
      id: BUILTIN_ID,
      name: manifest.name || 'Zundamon',
      source: 'builtin',
      hasManifest: true,
      model: modelPath,
    },
    manifest,
    modelUrl: BUILTIN_BASE + modelPath,
    cleanup: () => undefined,
  };
}

export async function loadCharacter(id: string): Promise<CharacterSource> {
  if (id === BUILTIN_ID) return loadBuiltinCharacter();
  return loadCustomCharacter(id);
}
