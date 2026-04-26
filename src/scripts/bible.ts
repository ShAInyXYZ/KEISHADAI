/**
 * KEISHADAI — Bible System
 * Characters, environments, props, groups, lore
 */
// Template bible is loaded at runtime via IPC, not imported at build time

export type EntityType = 'character' | 'environment' | 'prop' | 'group';

export interface RefImage {
  id: number;
  url: string; // data URL or file path
  label: string;
  category: string; // 'main' | 'expression' | 'pose' | 'outfit' | 'detail' | 'moodboard'
}

export interface CharacterEntity {
  type: 'character';
  id: number;
  name: string;
  aliases: string[];
  age: string;
  gender: string;
  role: string;
  appearance: {
    build: string;
    hair: string;
    face: string;
    eyes: string;
    skin: string;
    distinguishing: string;
    height: string;
  };
  outfits: { name: string; description: string }[];
  personality: string;
  backstory: string;
  speechStyle: string;
  abilities: string;
  relationships: { name: string; relation: string }[];
  colorPalette: string[];
  refImages: RefImage[];
  avatarUrl: string;
  bannerUrl: string;
  tags: string[];
  notes: string;
  color: string;
}

export interface EnvironmentEntity {
  type: 'environment';
  id: number;
  name: string;
  description: string;
  mood: string;
  lighting: string;
  timeOfDay: string;
  weather: string;
  details: string;
  colorPalette: string[];
  refImages: RefImage[];
  notes: string;
}

export interface PropEntity {
  type: 'prop';
  id: number;
  name: string;
  description: string;
  significance: string;
  colorPalette: string[];
  refImages: RefImage[];
  notes: string;
}

export interface GroupEntity {
  type: 'group';
  id: number;
  name: string;
  description: string;
  members: string[];
  goals: string;
  notes: string;
  colorPalette: string[];
  color: string;
  refImages: { id: number; url: string; label: string; category: string }[];
  avatarUrl: string;
}

export type BibleEntity = CharacterEntity | EnvironmentEntity | PropEntity | GroupEntity;

export interface BibleData {
  characters: CharacterEntity[];
  environments: EnvironmentEntity[];
  props: PropEntity[];
  groups: GroupEntity[];
}

let bibleIdCounter = 500;
function nextBibleId(): number { return ++bibleIdCounter; }

export function createBibleData(): BibleData {
  return { characters: [], environments: [], props: [], groups: [] };
}

export function createCharacter(name: string): CharacterEntity {
  return {
    type: 'character',
    id: nextBibleId(),
    name,
    aliases: [],
    age: '',
    gender: '',
    role: '',
    appearance: { build: '', hair: '', face: '', eyes: '', skin: '', distinguishing: '', height: '' },
    outfits: [{ name: 'Default', description: '' }],
    personality: '',
    backstory: '',
    speechStyle: '',
    abilities: '',
    relationships: [],
    colorPalette: [],
    refImages: [],
    avatarUrl: '',
    bannerUrl: '',
    tags: [],
    notes: '',
    color: '#4ea8ff',
  };
}

export function createEnvironment(name: string): EnvironmentEntity {
  return {
    type: 'environment',
    id: nextBibleId(),
    name,
    description: '',
    mood: '',
    lighting: '',
    timeOfDay: '',
    weather: '',
    details: '',
    colorPalette: [],
    refImages: [],
    notes: '',
  };
}

export function createProp(name: string): PropEntity {
  return {
    type: 'prop',
    id: nextBibleId(),
    name,
    description: '',
    significance: '',
    colorPalette: [],
    refImages: [],
    notes: '',
  };
}

export function createGroup(name: string): GroupEntity {
  return {
    type: 'group',
    id: nextBibleId(),
    name,
    description: '',
    members: [],
    goals: '',
    notes: '',
    colorPalette: [],
    color: '#ff7b96',
    refImages: [],
    avatarUrl: '',
  };
}

// ── Template data for the benchmark story ──

export function createTemplateBible(): BibleData {
  // Fallback empty bible — real template is loaded via IPC in main.ts
  return createBibleData();
}

export function parseBibleJson(raw: any, assetMap: Record<string, string> = {}): BibleData {
  const data = createBibleData();

  for (const c of raw.characters || []) {
    const char = createCharacter(c.name);
    Object.assign(char, { ...c, type: 'character' });
    char.refImages = [];
    char.avatarUrl = '';
    for (const img of c.images || []) {
      const dataUrl = assetMap[img.file];
      if (!dataUrl) continue;
      if (img.isAvatar) {
        char.avatarUrl = dataUrl;
      } else {
        char.refImages.push({ id: Date.now() + Math.random(), url: dataUrl, label: img.label, category: img.category });
      }
    }
    data.characters.push(char);
  }
  for (const e of raw.environments || []) {
    const env = createEnvironment(e.name);
    Object.assign(env, { ...e, type: 'environment' });
    env.refImages = [];
    for (const img of e.images || []) {
      const dataUrl = assetMap[img.file];
      if (!dataUrl) continue;
      env.refImages.push({ id: Date.now() + Math.random(), url: dataUrl, label: img.label, category: img.category });
    }
    data.environments.push(env);
  }
  for (const p of raw.props || []) {
    const prop = createProp(p.name);
    Object.assign(prop, { ...p, type: 'prop' });
    prop.refImages = [];
    data.props.push(prop);
  }
  for (const f of raw.groups || []) {
    const fac = createGroup(f.name);
    Object.assign(fac, { ...f, type: 'group' });
    data.groups.push(fac);
  }

  return data;
}

