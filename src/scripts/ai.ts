/**
 * KEISHADAI client — talks to the local AI server
 */

const AI_BASE = 'http://127.0.0.1:8421';

export interface AIResponse {
  content: string;
  tokens_used: number;
  model: string;
}

/** Check if the AI server is running */
export async function aiHealthCheck(): Promise<boolean> {
  try {
    const res = await fetch(`${AI_BASE}/health`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Send a freeform chat message */
export async function aiChat(
  prompt: string,
  system?: string,
  maxTokens = 1024,
  temperature = 0.7,
): Promise<AIResponse> {
  const res = await fetch(`${AI_BASE}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: prompt }],
      system,
      max_tokens: maxTokens,
      temperature,
    }),
  });
  if (!res.ok) throw new Error(`AI error: ${res.status}`);
  return res.json();
}

/** Run a predefined manga task */
export async function aiTask(
  taskName: string,
  prompt: string,
  maxTokens = 1024,
  temperature = 0.7,
): Promise<AIResponse> {
  const res = await fetch(`${AI_BASE}/task/${taskName}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: prompt }],
      max_tokens: maxTokens,
      temperature,
    }),
  });
  if (!res.ok) throw new Error(`AI task error: ${res.status}`);
  return res.json();
}

// ── Convenience functions for manga workflow ──

/** Generate a detailed panel description from a scene */
export function describePanel(scene: string) {
  return aiTask('describe_panel', scene, 300, 0.8);
}

/** Generate dialogue from a scene description */
export function generateDialogue(scene: string) {
  return aiTask('dialogue', scene, 500, 0.9);
}

/** Break a script into panel descriptions */
export function scriptToPanels(script: string) {
  return aiTask('script_to_panels', script, 1000, 0.7);
}

/** Generate a character profile from name + context */
export function generateCharProfile(name: string, context: string) {
  return aiTask('character_profile', `Character: ${name}\n\nContext from scenario:\n${context}`, 500, 0.7);
}

/** Suggest colors for a panel */
export function suggestColors(panelDesc: string) {
  return aiTask('colorize_prompt', panelDesc, 300, 0.7);
}
