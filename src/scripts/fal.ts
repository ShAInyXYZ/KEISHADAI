/**
 * fal.ai client — talks to our local Python fal_server.py (port 8422).
 * All fal.ai API calls go through the server (no CORS, no browser limits).
 */

const FAL_SERVER = 'http://127.0.0.1:8422';

let falApiKey = '';

export function setFalKey(key: string) { falApiKey = key; }
export function getFalKey(): string { return falApiKey; }

async function falFetch(path: string, options?: RequestInit): Promise<Response> {
  return fetch(`${FAL_SERVER}${path}`, options);
}

// ── Key management ──

let keySynced = false;

export async function syncKey(): Promise<void> {
  if (!falApiKey || keySynced) return;
  try {
    const res = await falFetch('/set-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: falApiKey }),
    });
    if (res.ok) keySynced = true;
  } catch { /* server not ready */ }
}

export function resetKeySync() { keySynced = false; }

// ── Health ──

export async function healthCheck(): Promise<boolean> {
  try {
    const res = await falFetch('/health');
    return res.ok;
  } catch {
    return false;
  }
}

// ── Credits ──

export interface FalCredits {
  current_balance: number;
  currency: string;
}

export async function getCredits(): Promise<FalCredits> {
  await syncKey();
  const res = await falFetch('/credits');
  if (!res.ok) throw new Error(`Credits error: ${res.status}`);
  return res.json();
}

// ── Upload ──

export async function uploadDataUrl(dataUrl: string, filename: string): Promise<string> {
  await syncKey();
  const res = await falFetch('/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data_url: dataUrl, filename }),
  });
  if (!res.ok) throw new Error(`Upload error: ${res.status}`);
  const data = await res.json();
  return data.url;
}

// ── Generate ──

export type AspectRatio = '1:1' | '16:9' | '9:16' | '4:3' | '3:4' | '3:2' | '2:3' | '5:4' | '4:5' | '21:9' | '9:21' | 'auto';
export type Resolution = '1K' | '2K' | '4K';

export interface FalImage {
  url: string;
  width: number;
  height: number;
  content_type: string;
  data_url?: string; // base64 data URL (server downloads image and embeds it)
}

export interface FalResult {
  images: FalImage[];
  seed?: number;
  has_nsfw_concepts?: boolean[];
  timings?: Record<string, number>;
}

/**
 * Generate image via the Python server.
 * Handles upload, queue submission, polling — all server-side.
 * onProgress is called with status text updates.
 */
export async function generate(
  prompt: string,
  modelId: string,
  options: {
    referenceImages?: string[];   // base64 data URLs — server uploads them
    referenceUrls?: string[];     // already-uploaded CDN URLs
    aspectRatio?: AspectRatio;
    resolution?: Resolution;
    numImages?: number;
  } = {},
  onProgress?: (msg: string) => void,
): Promise<FalResult> {
  await syncKey();

  if (onProgress) onProgress('Submitting...');

  const body: any = {
    model: modelId,
    prompt,
    aspect_ratio: options.aspectRatio || 'auto',
    resolution: options.resolution || '1K',
    num_images: options.numImages || 1,
    image_urls: options.referenceUrls || [],
    image_data: options.referenceImages || [],
  };

  const res = await falFetch('/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Generate error: ${text}`);
  }

  return res.json();
}

// ── Download (via server, avoids CORS) ──

export async function downloadImage(url: string): Promise<string> {
  const res = await falFetch(`/download?url=${encodeURIComponent(url)}`);
  if (!res.ok) throw new Error(`Download error: ${res.status}`);
  const data = await res.json();
  return data.data_url;
}

// ── Pricing ──

/** Fetch pricing for all models (or one specific) */
export async function getAllPricing(): Promise<any> {
  await syncKey();
  const res = await falFetch('/pricing');
  if (!res.ok) return null;
  return res.json();
}

export async function getModelPricing(endpointId: string): Promise<any> {
  await syncKey();
  const res = await falFetch(`/pricing?endpoint_id=${encodeURIComponent(endpointId)}`);
  if (!res.ok) return null;
  return res.json();
}

// ── Usage & Analytics ──

export async function getUsage(days = 1): Promise<any> {
  await syncKey();
  const res = await falFetch(`/usage?days=${days}`);
  if (!res.ok) return null;
  return res.json();
}

export async function getRequests(endpoint = 'fal-ai/nano-banana-2', limit = 20): Promise<any> {
  await syncKey();
  const res = await falFetch(`/requests?endpoint=${endpoint}&limit=${limit}`);
  if (!res.ok) return null;
  return res.json();
}
