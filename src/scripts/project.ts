/**
 * KEISHADAI Project System
 *
 * Project folder structure:
 *   project-name/
 *   ├── project.json          — metadata, settings
 *   ├── scenario/
 *   │   └── scenario.json     — chapters, pages, sequences, script text
 *   ├── bible/
 *   │   ├── bible.json        — characters, environments, props index
 *   │   └── assets/           — reference images
 *   ├── storyboard/
 *   │   └── storyboard.json   — pages, frames, layers, cuts
 *   ├── manuscript/
 *   │   └── exports/          — final rendered pages
 *   └── ai/
 *       ├── context.json      — AI conversation history
 *       └── memory.json       — persistent AI knowledge about this project
 */

import { ScenarioData, createScenarioData } from './scenario';

export interface ProjectMeta {
  name: string;
  format: string;
  readingOrder: 'rtl' | 'ltr';
  createdAt: string;
  updatedAt: string;
  version: string;
}

export interface ProjectData {
  meta: ProjectMeta;
  scenario: ScenarioData;
  // bible and storyboard will reference their own types
}

export function createProject(name: string, format = 'manga'): ProjectData {
  return {
    meta: {
      name,
      format,
      readingOrder: format === 'manga' ? 'rtl' : 'ltr',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      version: '1.0.0',
    },
    scenario: createScenarioData(),
  };
}

/** Serialize project to JSON strings per file */
export function serializeProject(project: ProjectData): Record<string, string> {
  return {
    'project.json': JSON.stringify(project.meta, null, 2),
    'scenario/scenario.json': JSON.stringify(project.scenario, null, 2),
  };
}

/** Deserialize project from file contents */
export function deserializeProject(files: Record<string, string>): ProjectData {
  const meta = JSON.parse(files['project.json']) as ProjectMeta;
  const scenario = JSON.parse(files['scenario/scenario.json']) as ScenarioData;
  return { meta, scenario };
}
