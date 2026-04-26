/**
 * Style preset tags for AI image generation.
 * Used as @mentions in the AI prompt textarea.
 * Syntax: #style:Tag Name
 */

export interface StylePreset {
  name: string;
  category: 'core' | 'shading' | 'color' | 'mood' | 'fx' | 'composition' | 'format';
  prompt: string;
  color: string;
}

export const STYLE_PRESETS: StylePreset[] = [
  // ── Core (Line & Construction) ──
  {
    name: 'Clean Ink',
    category: 'core',
    color: '#4ea8ff',
    prompt: 'clean professional inked lineart, precise controlled strokes, variable line weight with thick outer contour and thin inner detail, tapered stroke endings, crisp edges, clean silhouette readability, high-resolution black ink on pure white, studio scan quality',
  },
  {
    name: 'Rough Sketch',
    category: 'core',
    color: '#4ea8ff',
    prompt: 'rough energetic sketch style, visible construction lines, loose gestural strokes, raw pencil texture, expressive line confidence, unfinished edges, dynamic energy in every stroke',
  },
  {
    name: 'Solid Construction',
    category: 'core',
    color: '#4ea8ff',
    prompt: 'solid anatomical construction, structured proportions, simplified geometric base forms, stylized anatomy with controlled distortion, clarity in form hierarchy, construction-first drawing logic',
  },

  // ── Shading ──
  {
    name: 'Cel Shading',
    category: 'shading',
    color: '#ffaa33',
    prompt: 'hard cel shading with 2-3 tone separation, strong shadow shapes, high contrast, controlled shadow edges, selective rim lighting, dramatic shadow cuts, purely graphic shadow logic, no soft airbrush',
  },
  {
    name: 'Cross-Hatch',
    category: 'shading',
    color: '#ffaa33',
    prompt: 'cross-hatching and directional hatching for depth, dense ink shading in focal areas, line-based volume rendering, classic pen and ink shading technique, variable density hatching',
  },
  {
    name: 'Screentone',
    category: 'shading',
    color: '#ffaa33',
    prompt: 'screentone dot gradient shading, manga-style halftone patterns, clean mechanical tone application, traditional manga screentone look, gradient dot density for depth',
  },
  {
    name: 'Soft Shading',
    category: 'shading',
    color: '#ffaa33',
    prompt: 'soft gradient shading, smooth tonal transitions, painterly light and shadow, gentle ambient occlusion, subtle value shifts, atmospheric depth through soft shading',
  },

  // ── Color Mode ──
  {
    name: 'B&W Ink',
    category: 'color',
    color: '#888888',
    prompt: 'pure black and white, no color, no grayscale gradients, stark contrast ink illustration, high contrast monochrome',
  },
  {
    name: 'Flat Color',
    category: 'color',
    color: '#22cc66',
    prompt: 'flat color fills, limited palette, clean color areas with no gradients, graphic design color blocking, bold color choices',
  },
  {
    name: 'Full Color',
    category: 'color',
    color: '#22cc66',
    prompt: 'full color digital painting, vivid colors, soft shading, rich color palette, ambient color temperature, digital illustration coloring',
  },
  {
    name: 'Manhwa Color',
    category: 'color',
    color: '#22cc66',
    prompt: 'full color manhwa illustration, digital painting, Korean webtoon style, vivid colors with soft shading, clean digital coloring with subtle gradients',
  },

  // ── Mood / Tone ──
  {
    name: 'Dark Gritty',
    category: 'mood',
    color: '#ff4466',
    prompt: 'dark gritty atmosphere, heavy shadows, oppressive mood, noir-inspired, muted desaturated tones, tension and unease, harsh lighting contrast',
  },
  {
    name: 'Bright Shounen',
    category: 'mood',
    color: '#ff4466',
    prompt: 'bright energetic atmosphere, dynamic and optimistic mood, warm vibrant colors, high key lighting, action-ready energy, shounen manga spirit',
  },
  {
    name: 'Soft Romance',
    category: 'mood',
    color: '#ff4466',
    prompt: 'soft romantic atmosphere, warm gentle lighting, pastel undertones, dreamy soft focus, delicate emotional tone, shoujo manga aesthetic',
  },
  {
    name: 'Tense Thriller',
    category: 'mood',
    color: '#ff4466',
    prompt: 'tense thriller atmosphere, cold clinical lighting, sharp shadows, psychological unease, restrained color palette, suspense-driven visual tone',
  },

  // ── FX / Manga Language ──
  {
    name: 'Speed Lines',
    category: 'fx',
    color: '#ff7b96',
    prompt: 'dynamic speed lines radiating from action, directional motion emphasis through lines, manga-style kinetic energy visualization',
  },
  {
    name: 'Impact Frame',
    category: 'fx',
    color: '#ff7b96',
    prompt: 'impact frame with dramatic flash, shockwave distortion, debris effects, high-energy collision visual, manga impact emphasis',
  },
  {
    name: 'Emotional FX',
    category: 'fx',
    color: '#ff7b96',
    prompt: 'symbolic manga emotional effects, shadow covering eyes for tension, rage aura, sweat drops, veins, emotional intensity visual language',
  },

  // ── Composition ──
  {
    name: 'Cinematic',
    category: 'composition',
    color: '#aa66ff',
    prompt: 'cinematic composition, strong focal hierarchy, depth layering with foreground midground background, dramatic framing, balanced negative space',
  },
  {
    name: 'Minimal BG',
    category: 'composition',
    color: '#aa66ff',
    prompt: 'minimal background, clean white or gradient behind subject, full focus on character, no environmental clutter, clean isolation',
  },
  {
    name: 'Detailed Environment',
    category: 'composition',
    color: '#aa66ff',
    prompt: 'detailed structured environment with clear perspective vanishing points, architectural depth, atmospheric perspective, rich background storytelling',
  },

  // ── Format ──
  {
    name: 'Webtoon Scroll',
    category: 'format',
    color: '#66cccc',
    prompt: 'vertical composition optimized for scrolling, strong top-to-bottom flow, clean panel separation, readability on mobile screens, cinematic scroll storytelling',
  },
  {
    name: 'Manga Page',
    category: 'format',
    color: '#66cccc',
    prompt: 'traditional manga page layout aesthetic, Japanese manga art style, right-to-left visual flow, dramatic panel variation, high contrast ink work',
  },
  {
    name: 'Expressive Faces',
    category: 'core',
    color: '#4ea8ff',
    prompt: 'extreme exaggerated facial acting, pushed emotional intensity, asymmetrical facial features, strong muscle tension in forehead and jaw, wide eye expansion, compressed brows, animation keyframe exaggeration',
  },
  {
    name: 'Dynamic Pose',
    category: 'core',
    color: '#4ea8ff',
    prompt: 'dynamic gesture-driven pose, strong line of action, exaggerated contrapposto, clear weight distribution, readable silhouette at small scale, fluid movement implied, no stiffness',
  },
  {
    name: 'Consistency',
    category: 'core',
    color: '#4ea8ff',
    prompt: 'consistent character proportions, stable facial structure, uniform line style, controlled stylization, clean model-sheet adherence, consistent shading logic, production-ready continuity',
  },
];

export const STYLE_CATEGORIES = [
  { key: 'core', label: 'Core', color: '#4ea8ff' },
  { key: 'shading', label: 'Shading', color: '#ffaa33' },
  { key: 'color', label: 'Color', color: '#22cc66' },
  { key: 'mood', label: 'Mood', color: '#ff4466' },
  { key: 'fx', label: 'FX', color: '#ff7b96' },
  { key: 'composition', label: 'Composition', color: '#aa66ff' },
  { key: 'format', label: 'Format', color: '#66cccc' },
];
