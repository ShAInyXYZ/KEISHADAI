/** Mention types in the scenario script */
export type MentionType = 'char' | 'env' | 'prop' | 'group' | 'sfx';

export interface Mention {
  type: MentionType;
  name: string;
  /** Color for rendering */
  color: string;
}

/** A sequence = one case/sub-panel's script content */
export interface Sequence {
  id: number;
  label: string;
  text: string;
}

/** A page contains sequences (cases) */
export interface ScenarioPage {
  id: number;
  label: string;
  sequences: Sequence[];
}

/** A chapter contains pages */
export interface Chapter {
  id: number;
  label: string;
  pages: ScenarioPage[];
}

/** Full scenario data */
export interface ScenarioData {
  chapters: Chapter[];
}

/** Colors for each mention type */
export const MENTION_COLORS: Record<MentionType, string> = {
  char: '#4ea8ff',  // blue
  env: '#22cc66',   // green
  prop: '#ffaa33',  // orange
  group: '#ff7b96', // pink
  sfx: '#ff4466',   // red
};

/** Tag prefixes used in script text */
export const MENTION_PREFIXES: Record<string, MentionType> = {
  '#char': 'char',
  '#env': 'env',
  '#prop': 'prop',
  '#sfx': 'sfx',
};

/** Structure tag types */
export type StructureType = 'ch' | 'pg' | 'seq';

export interface StructureTag {
  type: StructureType;
  num: number;
  name: string;
  line: number; // line index in text
}

/** Parse structure tags from text: @ch:1 Name, @pg:2 Name, @seq:3 Name */
export function parseStructureTags(text: string): StructureTag[] {
  const lines = text.split('\n');
  const tags: StructureTag[] = [];

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^@(ch|pg|seq):(\d+)\s*(.*)?$/);
    if (match) {
      tags.push({
        type: match[1] as StructureType,
        num: parseInt(match[2]),
        name: match[3]?.trim() || '',
        line: i,
      });
    }
  }

  return tags;
}

let idCounter = 100;
function nextId(): number { return ++idCounter; }

export function createChapter(num: number = 1): Chapter {
  return {
    id: nextId(),
    label: `Chapter ${num}`,
    pages: [createScenarioPage(1)],
  };
}

export function createScenarioPage(num: number = 1): ScenarioPage {
  return {
    id: nextId(),
    label: `Page ${num}`,
    sequences: [createSequence(1)],
  };
}

export function createSequence(num: number): Sequence {
  return {
    id: nextId(),
    label: `Seq ${num}`,
    text: '',
  };
}

export function createScenarioData(): ScenarioData {
  return {
    chapters: [createChapter(1)],
  };
}

/**
 * Parse all mentions from a text string.
 * Format: #type:Name — name stops at period, comma, newline, or second space-word boundary.
 * Examples: #char:Kai  #env:Dark Apartment  #prop:TV  #sfx:THUMP
 * Names can be 1-3 words max (letters, numbers, hyphens).
 */
export function parseMentions(text: string): Mention[] {
  const regex = /#(char|env|prop|group|sfx):([A-Z][A-Za-z0-9']*(?:[ \-][A-Z][A-Za-z0-9']*){0,2})\b/g;
  const mentions: Mention[] = [];
  const seen = new Set<string>();
  let match;

  while ((match = regex.exec(text)) !== null) {
    const type = match[1] as MentionType;
    const name = match[2].trim();
    const key = `${type}:${name}`;
    if (!seen.has(key)) {
      seen.add(key);
      mentions.push({ type, name, color: MENTION_COLORS[type] });
    }
  }

  return mentions;
}

/**
 * Collect all unique mentions across the entire scenario.
 */
export function collectAllMentions(data: ScenarioData): Mention[] {
  const allText = data.chapters
    .flatMap(ch => ch.pages.flatMap(p => p.sequences.map(s => s.text)))
    .join('\n');
  return parseMentions(allText);
}

/**
 * Apply syntax highlighting to text with mentions.
 * Returns HTML string with colored spans.
 */
/**
 * Render scenario text to HTML (simple markdown + mention pills).
 */
export function renderScenarioHTML(text: string): string {
  const lines = text.split('\n');
  let html = '';
  let inDialogue = false;

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];

    // Escape HTML
    line = line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    // Structure tags: @ch:1 Name, @pg:2 Name, @seq:3 Name
    const structMatch = line.match(/^@(ch|pg|seq):(\d+)\s*(.*)?$/);
    if (structMatch) {
      if (inDialogue) { html += '</div>'; inDialogue = false; }
      const sType = structMatch[1];
      const sNum = structMatch[2];
      const sName = structMatch[3] || '';
      const label = sType === 'ch' ? 'Chapter' : sType === 'pg' ? 'Page' : 'Sequence';
      const icons: Record<string, string> = {
        ch: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
        pg: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
        seq: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="2" y1="7" x2="7" y2="7"/><line x1="2" y1="17" x2="7" y2="17"/><line x1="17" y1="7" x2="22" y2="7"/><line x1="17" y1="17" x2="22" y2="17"/></svg>',
      };
      const cssClass = `struct-${sType}`;
      html += `<div class="struct-tag ${cssClass}" data-type="${sType}" data-num="${sNum}" data-line="${i}">`;
      html += `<span class="struct-icon">${icons[sType] || ''}</span>`;
      html += `<span class="struct-label">${label} ${sNum}</span>`;
      if (sName) html += `<span class="struct-name">${applyInline(sName)}</span>`;
      html += `</div>`;
      continue;
    }

    // Horizontal rule / scene break
    if (/^---+$/.test(line.trim())) {
      if (inDialogue) { html += '</div>'; inDialogue = false; }
      html += '<div class="scene-break"><span></span></div>';
      continue;
    }

    // Headings
    if (line.startsWith('## ')) {
      if (inDialogue) { html += '</div>'; inDialogue = false; }
      html += `<h2>${applyInline(line.slice(3))}</h2>`;
      continue;
    }
    if (line.startsWith('# ')) {
      if (inDialogue) { html += '</div>'; inDialogue = false; }
      html += `<h1>${applyInline(line.slice(2))}</h1>`;
      continue;
    }

    // Dialogue: > SPEAKER (mood): text
    if (line.startsWith('&gt; ')) {
      if (inDialogue) { html += '</div>'; inDialogue = false; }
      const dlgContent = line.slice(5);
      // Parse speaker, optional mood, and text
      const dlgMatch = dlgContent.match(/^([A-Z][A-Za-z0-9 _-]+?)(?:\s*\(([^)]+)\))?\s*:\s*(.*)/);
      const dlgIcon = '<svg class="dialogue-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
      if (dlgMatch) {
        const speaker = dlgMatch[1].trim();
        const mood = dlgMatch[2] || '';
        const dlgText = dlgMatch[3] || '';
        html += `<div class="dialogue">`;
        html += `<div class="dialogue-header">${dlgIcon}<span class="dialogue-speaker">${speaker}</span>${mood ? `<span class="dialogue-mood">${mood}</span>` : ''}</div>`;
        html += `<div class="dialogue-text">${applyInline(dlgText)}</div>`;
        html += `</div>`;
      } else {
        html += `<div class="dialogue"><div class="dialogue-header">${dlgIcon}</div><div class="dialogue-text">${applyInline(dlgContent)}</div></div>`;
      }
      continue;
    }

    if (inDialogue) {
      html += '</div>';
      inDialogue = false;
    }

    // Empty line
    if (line.trim() === '') continue;

    // Regular paragraph (action/description)
    html += `<div class="action-line">${applyInline(line)}</div>`;
  }

  if (inDialogue) html += '</div>';
  return html;
}

/** Apply inline formatting: bold, italic, mentions */
function applyInline(text: string): string {
  // Mentions → pills
  text = text.replace(
    /#(char|env|prop|group|sfx):([A-Z][A-Za-z0-9']*(?:[ \-][A-Z][A-Za-z0-9']*){0,2})\b/g,
    (_, type, name) => `<span class="mention-pill mention-pill-${type}" data-mention-type="${type}" data-mention-name="${name}">${name}</span>`
  );

  // Bold **text**
  text = text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

  // Italic *text*
  text = text.replace(/\*(.+?)\*/g, '<em>$1</em>');

  return text;
}

/**
 * Syntax highlight scenario text for the editor overlay.
 * Returns HTML with colored spans — same text, no structural changes.
 */
export function highlightEditorSyntax(text: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  return text.split('\n').map(rawLine => {
    let line = esc(rawLine);

    // Structure tags: @ch:1 Name, @pg:2 Name, @seq:3 Name
    const structMatch = line.match(/^(@(?:ch|pg|seq)):(\d+)\s*(.*)?$/);
    if (structMatch) {
      const tag = structMatch[1];
      const num = structMatch[2];
      const name = structMatch[3] || '';
      return `<span class="sh-struct">${tag}:</span><span class="sh-struct-num">${num}</span>${name ? ` <span class="sh-struct-name">${name}</span>` : ''}`;
    }

    // Scene break
    if (line.match(/^-{3,}$/)) {
      return `<span class="sh-break">${line}</span>`;
    }

    // Dialogue: > Character (mood): text
    if (line.match(/^&gt;\s/)) {
      const dlgMatch = line.match(/^(&gt;\s*)([^:]+)(:\s*)(.*)/);
      if (dlgMatch) {
        return `<span class="sh-dialogue">${dlgMatch[1]}</span><span class="sh-dialogue-name">${dlgMatch[2]}</span><span class="sh-dialogue">${dlgMatch[3]}${dlgMatch[4]}</span>`;
      }
      return `<span class="sh-dialogue">${line}</span>`;
    }

    // Entity mentions: #char:Name, #env:Name, #prop:Name, #sfx:Name
    line = line.replace(
      /#(char|env|prop|group|sfx):([A-Z][A-Za-z0-9']*(?:[ \-][A-Z][A-Za-z0-9']*){0,2})\b/g,
      (full, type) => `<span class="sh-${type}">${full}</span>`
    );

    // Bold **text**
    line = line.replace(/\*\*(.+?)\*\*/g, '<span class="sh-bold">**$1**</span>');

    // Italic *text*
    line = line.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '<span class="sh-action">*$1*</span>');

    return line;
  }).join('\n');
}
