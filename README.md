<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="src/assets/brand/logo-full-cs-cream.svg">
    <img alt="KEISHADAI Creator Studio" src="src/assets/brand/logo-full-cs-charcoal.svg" width="640">
  </picture>
</p>

# Keishadai Creator Studio

**Keishadai Creator Studio** (short: **KCS**) is a desktop app for manga, comic, and webtoon creators. It carries one project from the first script line through to the finished page — bible, script, storyboard, manuscript — with bidirectional sync to Krita and Blender, and AI co-pilots in every workflow.

> **Status:** Alpha — currently in personal use to validate the pipeline before opening it up.

---

## About the name

**Keishadai** (傾斜台) is the Japanese word for an *inclined platform* — the slanted drafting easel that mangaka and illustrators use to draw with their hand at the right angle to the page. The app is the digital version of that idea: the surface where your comic lives while you build it.

The project first shipped under the working name *Keyshad-AI* before reverting to the original Japanese spelling — less wordplay, more meaning.

---

## The workflow

KCS is organized into four sequential workspaces, surfaced as tabs in the top bar. Each one feeds the next, but you can jump between them at any time — the project is always coherent, and changes propagate live.

```
┌─────────┐    ┌──────────┐    ┌────────────┐    ┌────────────┐
│  Bible  │ ─▸ │ Scenario │ ─▸ │ Storyboard │ ─▸ │ Manuscript │
└─────────┘    └──────────┘    └────────────┘    └────────────┘
   build         write           build pages       finalize
   the world     the story       composition,      &
   that exists   scene by        AI gens,          ship
                 scene           lettering
```

Switch tabs with the workflow toggles (top-right of the title bar) or with `⌥1 / ⌥2 / ⌥3 / ⌥4`.

---

### 1 ◆ Bible — your story's source of truth

A central database for everything that exists in your story. Set it up first; the script and storyboard reference it everywhere.

**Four entity types**

| Entity              | Required fields                          | Optional fields                                                                                                                                       | Image library                                  |
|---------------------|------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------|------------------------------------------------|
| **Character**       | name, age                                | build, hair, face, eyes, skin, height, distinguishing features · multiple outfits · personality · backstory · speech style · abilities · relationships · color palette | 6 categories: main · expression · pose · outfit · detail · moodboard |
| **Environment**     | name, description                        | mood, lighting, time of day, weather, details · color palette                                                                                          | references                                      |
| **Prop**            | name, description                        | significance · color palette                                                                                                                            | references                                      |
| **Group / Faction** | name, description                        | members (linked characters) · goals · color palette                                                                                                     | references                                      |

A character entry, simplified:

```json
{
  "type": "character",
  "name": "Lea",
  "age": 24,
  "appearance": {
    "build": "athletic",
    "hair": "shaved sides, jet-black top, oil-slick highlights",
    "eyes": "amber, augmented (left iris carries a fine HUD ring)",
    "height": "172 cm"
  },
  "outfits": [
    { "name": "Operator", "notes": "kevlar mesh under hoodie, tac harness, cyberdeck holster" },
    { "name": "Civilian", "notes": "oversized denim, vintage band tee, kakhi cargo" }
  ],
  "personality": "Sharp, dry, doesn't suffer fools. Loyal to a small circle.",
  "speech_style": "clipped, technical, slips Japanese loan-words when stressed",
  "abilities": ["wireless cyberdeck", "low-light vision (left eye)"],
  "relationships": [
    { "to": "Voss", "kind": "rival", "note": "former mentor, defected to EMBER" },
    { "to": "Kai",  "kind": "ally",  "note": "broker; runs the rooftop comms relay" }
  ],
  "color_palette": ["#1B1C1E", "#F15A29", "#40A5A2"],
  "tags": ["protagonist", "operator", "augmented"]
}
```

**Bible Assistant** *(AI)* — three modes:

| Mode              | Input                                              | Output                                                                                       |
|-------------------|----------------------------------------------------|----------------------------------------------------------------------------------------------|
| **Smart Import**  | Free-form text — wiki page, character sheet, prose | Detects every entity in the text, decides its type, fills the structured fields. Bulk add.   |
| **AI Generate**   | One-line description ("a stoic ex-detective in his 50s") | Fully-filled new entity, ready to edit.                                                  |
| **AI Edit**       | An existing entity + a change request ("make her younger and add a scar over the left eye") | Diff preview (red strike-throughs + green additions). Accept, reject per-field, or regenerate. |

**Views & navigation**

- **Grid** — large card per entity with its primary image
- **List** — dense, searchable, sortable by name / type / last edit / tag
- **Relationship graph** — pinboard layout; nodes are entities, edges are typed relationships. Filter by type (all · characters · environments · props · groups) or by tag. Click a node to focus, drag to rearrange.

**Inline integration with the script**

Once an entity exists, you reference it from the script as `#char:Lea`, `#env:Rooftop`, `#prop:CyberDeck`, `#group:VOSS`, `#sfx:KRAKK`. The editor renders these as colored pills, autocompletes from your bible, and the storyboard's image-gen tab picks them up automatically as visual context for any frame in that sequence.

**Export**

JSON for re-import, PDF for sharing with collaborators (each entity becomes a one-pager with its references and palette).

> **You build the world here**, before you write the story.

---

### 2 ◆ Scenario — your script

A markdown-flavored editor with live preview. Hierarchy: chapter → page → sequence. Every `@seq:` block maps to a frame on the storyboard, automatically.

**Syntax**

```
@ch:1   The Awakening                              # chapter
@pg:3   Lea's apartment, predawn                   # page (gets a divider in preview)
@seq:1  Wide shot of the broken window             # sequence ─▸ frame on storyboard

> Lea: I never thought it'd come to this.          # speech (default)
> Voss [whisper]: We have no choice.               # speech, whisper style
> Narration: Three months earlier.                 # narration block

#char:Lea grabs her #prop:CyberDeck                # entity reference (colored pill)
#sfx:KRAKK                                         # sound effect → SFX balloon

*italic*  **bold**  ---scene break
```

| Mark             | Meaning                                                    | Where it surfaces                                          |
|------------------|------------------------------------------------------------|------------------------------------------------------------|
| `@ch:N Title`    | Chapter marker                                             | Tab in top nav, page selector, manuscript binding          |
| `@pg:N Title`    | Page marker                                                | Storyboard page list                                       |
| `@seq:N Title`   | Sequence (= one frame)                                     | Maps to a frame on the storyboard, auto-creates the slot   |
| `> Speaker: …`   | Dialogue line                                              | Auto-balloon in storyboard, attributed to character        |
| `> Speaker [style]: …` | Dialogue with style override (whisper/shout/thought) | Picks the matching balloon style                            |
| `#char:Name`     | Character mention                                          | Pill in editor; visual context for image gen                |
| `#env:Name`      | Environment mention                                        | Pill in editor; visual context for image gen                |
| `#prop:Name`     | Prop mention                                               | Pill in editor; visual context for image gen                |
| `#group:Name`    | Group/faction mention                                      | Pill in editor                                              |
| `#sfx:WORD`      | Sound effect                                               | SFX balloon in storyboard                                   |
| `*…*` / `**…**`  | Italic / bold                                              | Rendered in preview and balloons                            |
| `---`            | Scene break                                                | Horizontal rule in preview                                  |

**Script Assistant** *(AI)*

A toggleable side panel. Knows the current scenario verbatim and can answer questions or edit it.

```
You ─▸  what's left to write in chapter 3?

KCS ─▸  Chapter 3 is 4 of 7 pages drafted.
         • pg-5  has @seq markers but no dialogue
         • pg-6  is empty
         • pg-7  is empty
         Want me to outline pg-5 from the bible context?

You ─▸  /edit  make Lea's monologue on pg-2 more anxious

KCS ─▸  Diff:
        - I'll figure it out. I always do.
        + I'll figure it out — I have to. I always do.
        + (her hands won't stop trembling)
        Apply / Regenerate / Cancel
```

`/edit` commands always show a diff before applying. Plain chat answers questions without modifying the script.

**Modes**

- **Write** — editor on the left, live preview on the right
- **Read** — preview only, full-width, distraction-free

**Utilities**

- Find & Replace (`⌘F`), with regex toggle
- Word count (visible in status bar; per-chapter / per-page / total)
- Import `.txt` / `.md`, export `.txt` / `.md` / `.pdf`
- Syntax help popup (`?`)
- Auto-save every 30 s; manual save with `⌘S`

> **You write the story here**, scene by scene, with the bible woven in.

---

### 3 ◆ Storyboard — your panels and compositions

The visual workspace. Frames, sub-panels, layers, balloons, AI image generation, all on one infinite canvas.

#### Page formats

Out-of-the-box presets — dimensions, DPI, and reading direction baked in:

| Format         | Size (px)     | DPI | Reading | Default margin | Default gutter |
|----------------|---------------|-----|---------|----------------|----------------|
| Manga (B5)     | 2598 × 3720   | 600 | RTL ◂   | 200            | 80             |
| Webtoon        | 800 × 1280    | 72  | LTR ▸   | 0              | 40             |
| Manhwa         | 690 × 1024    | 150 | LTR ▸   | 100            | 60             |
| US Comic       | 1988 × 3075   | 300 | LTR ▸   | 200            | 100            |

Custom format dimensions / DPI can be set per page via the page settings panel.

#### Frame layout tools

| Tool                  | Shortcut | What it does                                                                                                       |
|-----------------------|----------|--------------------------------------------------------------------------------------------------------------------|
| **Select**            | `V`      | Click a frame; double-click to enter Case mode                                                                     |
| **Cut**               | `C`      | Drag a line across frames to split. Click two edges to commit. Right-click an inner edge to merge frames back.     |
| **Vertex edit**       | (auto)   | Green handles at every shared vertex; drag to reshape, ⌫ deletes a vertex (and merges its edges)                   |
| **Margin slider**     | —        | 100–400 px, adjusts the page outer frame                                                                            |
| **Gutter slider**     | —        | 40–150 px, adjusts spacing between adjacent panels                                                                  |
| **Axis snap**         | —        | Cuts within ±5° of horizontal/vertical auto-straighten                                                              |
| **Reading order**     | —        | Toggle RTL ↔ LTR; affects sequence numbering across the page                                                        |
| **Chapter switcher**  | —        | Multi-chapter projects; each chapter has its own page list                                                          |
| **Undo / Redo**       | `⌘Z` / `⌘⇧Z` | Up to 200 steps                                                                                                |

#### Case mode — the layered composition view

Double-click any frame to enter Case mode. The frame becomes the canvas; the bottom panel splits into Layers / Context / AI / Notes tabs.

```
┌────────────────────────────────────────────────────────┐
│                                                        │
│                  ╭──────────────────╮                  │
│                  │                  │                  │
│                  │     case canvas  │                  │
│                  │   (= one frame   │                  │
│                  │    at full size) │                  │
│                  │                  │                  │
│                  ╰──────────────────╯                  │
├──────────────┬────────────┬──────────────┬─────────────┤
│   Layers     │  Context   │     AI       │   Notes     │
└──────────────┴────────────┴──────────────┴─────────────┘
```

**Layer types**

| Layer       | Content                                                                                  | Per-layer controls                                                                                                                            |
|-------------|------------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------|
| **Image**   | AI generations · Krita paints · Blender renders · clipboard pastes · file imports        | opacity (0–100%) · 7 blend modes (Normal · Multiply · Screen · Overlay · Soft Light · Hard Light · Difference) · visibility · lock · transform handles · duplicate · rename · drag-reorder |
| **Balloon** | Speech bubbles auto-populated from the matching `@seq:` in the script                    | style (6 options below) · text · font · font size · tail width · draggable tail tip on canvas                                                  |

**Balloon styles**

| Style       | Look                              | Auto-detected from script                       |
|-------------|-----------------------------------|--------------------------------------------------|
| Speech      | Rounded rectangle, single tail    | `> Speaker: …` (default)                          |
| Thought     | Ellipse with trailing dots        | `> Speaker [thought]: …`                          |
| Shout       | Jagged starburst                  | `> Speaker [shout]: …` or all-caps detection      |
| Whisper     | Dashed outline                    | `> Speaker [whisper]: …`                          |
| Narration   | Sharp rectangle, no tail          | `> Narration: …`                                  |
| SFX         | Outline only, no fill             | `#sfx:WORD`                                       |

**Layer panel utilities**

- Add layer dropdown (Image / Balloon)
- `Alt+click` an eye icon to **solo** that layer (hide all others)
- `PageUp` / `PageDown` to reorder the active layer up/down the stack
- Double-click a layer name to rename
- Right-click ▸ Duplicate / Delete / Move to other case

#### AI image generation tab

| Section                    | Detail                                                                                                                                                                      |
|----------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Prompt**                 | Textarea with `@st` autocomplete for style presets. **Auto-prompt** button: composes a prompt from the current sequence's text + bible references.                          |
| **Enhance**                | Three intensity levels — *Light Fix* (clean grammar) · *Standard* (rewrite for clarity) · *Deep Thinking* (rebuild prompt with composition reasoning).                       |
| **Aspect ratio**           | 16:9 · 9:16 · 1:1 · 4:3 · 3:4 · 5:4 · 4:5 · 3:2 · 2:3 · 21:9 · 9:21 · auto                                                                                                  |
| **Resolution**             | 1K · 2K · 4K (model-dependent)                                                                                                                                              |
| **Bible references**       | Tick to inject the sequence's `#char` / `#env` / `#prop` / `#group` mentions into the prompt as visual context (image refs go to the model's reference-image input).         |
| **Snap / Paste**           | Snap the current frame composition (existing layers flattened) as a reference image · or paste from clipboard.                                                              |
| **Continuity**             | Toggle — uses the previous case's final image as a reference for visual consistency between adjacent panels.                                                                  |
| **Models** *(11 endpoints)*| Nano Banana 2 · Nano Banana Pro · Seedream 5.0 · Seedream 4.0 · FLUX 2 Pro · FLUX 1.1 Ultra · GPT Image 1 · Ideogram v3 · Ideogram v2 · *(more added as fal.ai ships them)*  |
| **Cost & credits**         | Shows estimated cost per generation; running balance pulled live from fal.ai; per-day spend chart                                                                            |

**Style presets** *(type `@st` to autocomplete)*

| Category       | Presets                                                                                                  |
|----------------|----------------------------------------------------------------------------------------------------------|
| Core           | Clean Ink · Rough Sketch · Solid Construction · Expressive Faces · Dynamic Pose · Consistency             |
| Shading        | Cel Shading · Cross-Hatch · Screentone · Soft Shading                                                     |
| Color          | B&W Ink · Flat Color · Full Color · Manhwa Color                                                          |
| Mood           | Dark Gritty · Bright Shounen · Soft Romance · Tense Thriller                                              |
| FX             | Speed Lines · Impact Frame · Emotional FX                                                                 |
| Composition    | Cinematic · Minimal BG · Detailed Environment                                                             |
| Format         | Webtoon Scroll · Manga Page                                                                               |

#### Other tabs

- **Context** — auto-detected bible references for the current sequence; add/remove manually with a picker
- **Notes** — free-form notes per frame, persists with the project

#### Storyboard keyboard map

| Key                | Action                              |
|--------------------|--------------------------------------|
| `V`                | Select tool                          |
| `C`                | Cut tool                             |
| `⌘Z` / `⌘⇧Z`      | Undo / Redo                          |
| `⌘S`               | Save project                         |
| `⌘0`               | Reset view                           |
| `Esc`              | Exit Case mode / deselect layer      |
| `PageUp / PageDown`| Reorder layer up / down              |
| Double-click frame | Enter Case mode                      |
| `Alt+click` eye    | Solo layer                           |
| Middle mouse drag  | Pan canvas                           |
| Scroll wheel       | Zoom (centered on cursor)            |

> **You build the pages here** — composition, lettering, and image work.

---

### 4 ◆ Manuscript — your finished pages

Final assembly view. The storyboard pages render out as full bound spreads — chapter dividers, page numbers, gutters honored — ready for review and export.

| Capability                | Status            |
|---------------------------|-------------------|
| Page-by-page review       | Available         |
| Spread view (manga binding) | Available       |
| PNG / PDF export          | Available         |
| Inking pass               | In progress       |
| Screen-tone application   | In progress       |
| Final lettering           | In progress       |
| Direct platform publish   | Roadmap (Q3 2026) |

> **You finalize and ship from here.**

---

## Synced with the tools you draw in

Both Krita and Blender are connected to KCS via a bidirectional bridge. The bridge runs over a tiny shared file at `~/.keishadai/bridge.json` — when you open a project in KCS, that file gets the project path; the plugins poll it (~1 s) and connect automatically. No port config, no auth, no setup beyond installing the plugin once.

```
                         Sync ─▸
   ┌──────┐ ◂────────────────────── ┌────────────────┐
   │ KCS  │       Sync Back          │ Krita / Blender│
   └──────┘ ───────────────────── ▸ └────────────────┘
        page · sequence · layer stack · exact frame dimensions
                  ─── via ~/.keishadai/bridge.json ───
```

### Krita Bridge

A dock panel that lives inside Krita (Settings ▸ Dockers ▸ Keishadai). Auto-detects the open KCS project; lists all cases on the current page in reading order.

| Action                  | Result                                                                                                                                                              |
|-------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Open Case**           | Opens (or focuses) a Krita document for the selected case at exact frame pixel dimensions. Background layer auto-removed. Existing image layers from KCS pre-loaded. |
| **Sync Active**         | Exports each visible paint layer of the current Krita doc as a separate PNG into `storyboard/assets/<page>/<frame>/`. KCS picks up the new layers in ~1 s.           |
| **Import**              | Pulls existing image layers from the KCS case into Krita as paint layers. Use this to paint over an AI generation, then Sync Active to push it back.                 |
| **Browse Project Folder** | Manual project override (in case the bridge file is missing).                                                                                                      |

Layer naming: each Krita paint layer's name is preserved in KCS. So `Lineart` and `Color` in Krita become `Lineart` and `Color` layers in the case, ready for blend-mode tweaks (typical: Color = Multiply under a Lineart on top).

### Blender Bridge

A sidebar panel (`N` ▸ Keishadai tab) plus operator set, installed as a Blender addon. Loads the project context from the bridge file; lists every case on the active page in reading order.

| Operator                     | What it does                                                                                                              |
|------------------------------|---------------------------------------------------------------------------------------------------------------------------|
| **Setup Cameras**            | Creates one camera per case in the active page. Each camera has the exact aspect ratio of its frame, a Track-To target empty for easy aiming, and is laid out spatially in reading order. |
| **Render to Project**        | Renders the active camera and writes `Blender_Render.png` to `storyboard/assets/<page>/<frame>/`, then updates the page JSON so KCS adds it as an Image layer. |
| **Spawn Mannequin**          | Adds a poseable stick-figure rig at the world origin. Build presets: *Average* · *Athletic* · *Slim*. Color-coded bones match the OpenPose convention (head=violet, torso=green, arms=red/orange, legs=blue/cyan). |
| **Render Pose Map**          | Renders the mannequin alone, transparent background, OpenPose colors — drop the result into ControlNet on the AI tab.      |
| **Render Active Camera Now** | Quick re-render of the current camera without writing to the project (preview only).                                       |

Recommended companion addons: **MB-Lab** (full-body human models), **HumanGenerator3D** (faster characters), **b3d_ControlNet_OpenPose** (alternative pose rig).

---

## AI assistants

AI is everywhere in KCS, but always as an assistant — never a replacement for your handcraft. Three co-pilots, one per workflow.

### Bible Assistant *(local Gemma + fal.ai for vision)*

| Operation        | What you give it                                | What you get back                                                                |
|------------------|-------------------------------------------------|----------------------------------------------------------------------------------|
| Smart Import     | Free-form text (1 line ↔ a wiki dump)            | Bulk-detected entities, typed and field-mapped, ready to add to the bible        |
| AI Generate      | One-line description of an entity               | Fully filled new entity                                                          |
| AI Edit          | Existing entity + change request                | Diff preview (per-field) — accept, reject, or regenerate                         |
| Smart Tag        | Existing entity                                 | Suggested tags based on its description, palette, and references                 |

### Script Assistant *(local Gemma)*

A side panel always available in the Scenario workspace. Two modes:

- **Chat** — answers questions about the scenario without modifying it. *"What's left for chapter 3?"* · *"How long is Voss's monologue?"* · *"Suggest a transition into pg-7."*
- **`/edit`** — runs an editing command. Always returns a diff preview before changing the script. *"`/edit make pg-2 more anxious`"* · *"`/edit shorten Lea's dialogue by half`"* · *"`/edit add a beat where Voss looks away`"*

The model is local (`Gemma-4-E2B-it`, ~3 GB Q5_K_M) — no scenario text leaves your machine.

### Image Assistant *(fal.ai now, ComfyUI next)*

When you want a draft visual or a lighting reference, two routes:

| Route                           | Today                                                                                                              | Coming                                              |
|---------------------------------|--------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------|
| **One-click API** *(fal.ai)*    | 11 endpoints (Nano Banana 2/Pro · Seedream 5.0/4.0 · FLUX 2 Pro/1.1 Ultra · Ideogram v3/v2 · GPT Image 1) · pay-as-you-go · live cost tracking · usage analytics | More models added as fal.ai ships them              |
| **LocalStack** *(self-hosted)*  | Currently still routes through fal.ai endpoints                                                                    | **Native ComfyUI** — fully offline, zero API cost   |

The image generator is wired into Case mode's AI tab, with bible-reference injection, style presets, prompt enhancer, and a "continuity from previous case" toggle for visual consistency between adjacent panels.

---

## Recommended pipeline

> **AI is here to speed up your work. It is not here to be the author in your place.**

KCS gives you powerful generators because the generators are powerful. The Apply button is one click. You could fill an entire 200-page volume from prompts alone, in a weekend. **You shouldn't.** Readers feel hollow output within three panels — the character drifts, the hands look generic, the eyes don't track emotion, the page is technically correct and emotionally dead. They don't always know why; they just stop trusting the work and they leave.

KCS is built for the opposite of that. The AI is wired into a workflow that puts your hand on every page. Use the assistant. Don't outsource the authorship.

Here is the pipeline the tool is designed for, and how Keishadai itself is being made.

```
   ┌──────────┐   ┌─────────────────────┐   ┌────────────────────┐
   │ Bible &  │   │ Blender             │   │ Krita  /  paper    │
   │ Scenario │   │ ─ environments      │   │ ─ characters        │
   │ ─ world  │   │ ─ spatial context   │   │ ─ expressions       │
   │ ─ script │   │ ─ camera + lighting │   │ ─ action / poses    │
   └────┬─────┘   └─────────┬───────────┘   └──────────┬─────────┘
        │                   │                          │
        │           (Blender Bridge)        (Krita Bridge / scan)
        │                   │                          │
        ▼                   ▼                          ▼
   ┌──────────────────────────────────────────────────────────────┐
   │                  KCS Storyboard / Case mode                   │
   │       layered composition — 3D refs + your drafts             │
   └────────────────────────────┬─────────────────────────────────┘
                                │
                                ▼
                       ┌────────────────────┐
                       │  AI Assistant       │
                       │  ─ cleanup outlines │
                       │  ─ lighting iter    │
                       │  ─ colorize variants│
                       │  ─ mood refs        │
                       └─────────┬──────────┘
                                 │
                                 ▼
                       ┌────────────────────┐
                       │ Final pass — you    │
                       │ in Krita            │
                       └─────────┬──────────┘
                                 │
                                 ▼
                       ┌────────────────────┐
                       │   Manuscript        │
                       │   (ship it,         │
                       │    with your name)  │
                       └────────────────────┘
```

### 1 ◆ Blender — environments and spatial context

Use Blender for what it is genuinely best at: building the world in 3D. Block environments, place props, set lighting, define camera angles. The result is a **real spatial foundation**: every shot is grounded, geometry is consistent across angles, the same room never reshapes itself between page 12 and page 17.

Render straight into your panels via the Blender Bridge — cameras are already pre-set to your panel aspect ratios, the render lands on the right frame as a layer.

> The point isn't to make the Blender render *pretty*. The point is to give your hand-drawn work a true 3D anchor. Lighting refs, sightlines, perspective — Blender does these once, then your hand inherits them everywhere.

### 2 ◆ Krita or paper — characters, expressions, action

This is where your style lives. Two valid paths, equally encouraged:

| Path           | How it works                                                                                                                                                  |
|----------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Krita Bridge** | Click *Sync*. Krita opens a document at the exact frame size, the page/sequence/layer stack already loaded. Paint, then *Sync Back* — your layers land in the right slot in KCS. |
| **Real paper / tablet** | Draw at your desk on real paper, on a real cintiq, in your sketchbook. Photograph or scan it. Drop the file into the Case as an image layer. KCS treats it like any other layer. |

Hand-drawn material **is the soul of the page.** It's the part readers can feel even if they can't articulate why. Don't skip it.

### 3 ◆ AI Assistant — speed up the labor, never replace the craft

Once you have spatial reference (Blender) and hand-drawn drafts (Krita / scan), lean on the AI Assistant for the iterative, repetitive, exploratory work — the tasks that would take hours and add little to the soul of the page.

| AI is genuinely useful for…             | What it replaces                                                                  |
|------------------------------------------|----------------------------------------------------------------------------------|
| **Cleanup outlines**                     | Hours of tracing rough sketches into clean lineart                                |
| **Lighting iterations**                  | Re-rendering the same shot in cool / warm / dramatic / diffuse to compare moods   |
| **Colorize variants**                    | Producing flat-color, painted, and screentoned passes from the same lineart       |
| **Mood / atmosphere refs**               | Mood-board hunting on Pinterest                                                   |
| **Background fills** *(non-hero shots)*  | Painting a distant cityscape behind a foreground figure                           |
| **Texture / pattern generation**         | Producing seamless decorative tiling                                              |

For each of these the workflow is the same: **you set the input** (your sketch, your composition, your lighting brief), the AI **iterates**, and **you choose** which result moves forward. The decision authorship stays with you.

### 4 ◆ Final pass — back through your hand

Even when 80% of a page is AI-cleaned and AI-colorized, the last 20% has to come from you: the eyes, the line confidence, the small narrative beats, the imperfections that make the work feel made. Pass back through Krita (or paper, then re-scan) for the final touch.

This is the difference between a comic *you made* and one *you assembled*.

### 5 ◆ Ship from Manuscript — with your name on it, honestly

If the page passed through your hand at the end, you can put your name on it without flinching. That's the whole point.

---

### Where AI is fine to lean on more heavily

Not every panel deserves the same level of handcraft. There are honest exceptions where AI doing most of the work is fine:

- **Mood boards** — disposable, never seen by readers
- **Style exploration** — finding a character's look before you commit
- **Distant background figures / crowd shots** — when the eye won't linger
- **Repeating textures and patterns**
- **First drafts of dialogue you'll rewrite**

Use AI freely there. Save your hand for the panels readers will linger on.

---

## Versioning

KCS treats your project like a versioned codebase. Two layers:

| Mechanism            | Trigger          | What's captured                                                                                  | Where                       |
|----------------------|------------------|--------------------------------------------------------------------------------------------------|-----------------------------|
| **Auto-save**        | Every 30 s (idle) | The active workspace's JSON (bible / scenario / current page)                                    | Same file, in-place         |
| **Checkpoint**       | Manual (`⌘⇧S`)   | Full project snapshot — bible.json + scenario.json + every page JSON + asset manifest            | `.checkpoints/<date>_<msg>.json` |
| **Layer trash**      | Layer delete      | Deleted assets (PNGs) move here instead of being unlinked                                        | `.trash/`                   |

Restoring a checkpoint is one click — preview the diff against the current state, then accept. Auto-save and checkpoints are non-blocking; the UI never freezes for I/O.

```
my-comic/
├── .checkpoints/
│   ├── 2026-04-25_chapter-3-locked.json    # 1.2 MB — full snapshot
│   ├── 2026-04-26_panel-rework.json
│   └── 2026-04-26_pre-AI-pass.json
└── .trash/
    ├── ch1-pg2-frame-3-AI_Generation_v3.png
    └── ch1-pg5-frame-1-Krita_Draft_old.png
```

> Think `git commit` for visual narrative work, no command line.

---

## Roadmap

| Area                  | What's coming                                                                                                                                            | ETA          |
|-----------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------|--------------|
| **Collaboration**     | Creator network — follow other artists, share works-in-progress, collaborate on the same project with task assignments, trackers, and review threads.    | Beta         |
| **End-to-end pipeline** | **Preparation** (mood boards, world-building) · **Planification** (chapter & arc planning, deadlines) · **Cover creation** (front covers, key art) · **Publication** (export to manga / webtoon / print formats, direct upload to the Keishadai platform). | Beta         |
| **AI**                | **Native ComfyUI** for fully offline, zero-API-cost image generation. Custom workflow loading (.json), local LoRA support.                                | Q3 2026      |
| **Bridges**           | More DCC integrations on the same Sync pattern: Procreate · Photoshop · Affinity · Clip Studio.                                                            | Rolling      |
| **Manuscript**        | Inking, screentone application, final lettering passes, direct-to-print export profiles.                                                                   | Beta         |
| **Cost & control**    | Per-project AI spend caps, prompt history search, model favorites.                                                                                          | Alpha 0.2    |

---

## Tech stack

| Layer            | Stack                                                                                                                                          |
|------------------|------------------------------------------------------------------------------------------------------------------------------------------------|
| **Desktop shell**| Electron 35 · contextIsolation enabled · custom titlebar · GNOME blur via `_MUTTER_HINTS` on Linux                                              |
| **Renderer**     | Vite 6 · TypeScript 5.7 · custom Canvas 2D engine — no React/Vue, the storyboard is hand-rolled                                                |
| **Local AI**     | `ai/server.py` — FastAPI + `llama-cpp-python` running Gemma-4-E2B-it (Q5_K_M, ~3 GB), default port `8421`                                       |
| **Image AI**     | `ai/fal_server.py` — FastAPI proxy to fal.ai (uploads, queue management, polling, cost & usage), default port `8422`                            |
| **DCC plugins**  | Krita (PyQt5) · Blender (Python ≥ 3.10). Both **hardlinked** between repo source and the user's plugin folder so edits go live without re-install |
| **Build**        | `pnpm` + `vite-plugin-electron` + `vite-plugin-electron-renderer`                                                                                |
| **License**      | Apache-2.0                                                                                                                                       |

### System requirements

| Requirement      | Minimum                                            | Recommended                                       |
|------------------|----------------------------------------------------|---------------------------------------------------|
| OS               | Linux (Wayland or X11) · macOS 12+ · Windows 10+   | Linux                                             |
| RAM              | 8 GB                                               | 16 GB+                                            |
| GPU              | Any modern integrated GPU                          | Discrete NVIDIA / AMD (≥ 8 GB VRAM for local AI)  |
| Disk             | 5 GB for the app + Gemma model                     | 50 GB+ for projects with heavy image assets       |
| Krita            | 5.0+ (only if using the bridge)                    | latest                                            |
| Blender          | 3.0+ (only if using the bridge)                    | 4.x or 5.x                                        |

## Run

```bash
pnpm install                   # installs node + electron + vite + plugins
pnpm dev                       # vite dev server + electron with hot reload
pnpm build                     # production build to dist/ + dist-electron/
pnpm start                     # build + launch the production binary
```

**Environment**

```bash
cp .env.example .env
# then edit .env:
FAL_KEY=<your_fal_ai_key>      # required for image generation
HF_TOKEN=                      # optional, only for gated HF models
```

**Local AI model** *(optional but recommended)*

```bash
# place this file at model/gemma-4-E2B-it-Q5_K_M.gguf
# get it from: https://huggingface.co/google/gemma-4-E2B-it (or the GGUF mirror)
# the Script Assistant runs without it but in degraded mode
```

**Krita / Blender bridges**

Run the install script (Linux only for now):

```bash
./scripts/install-bridges.sh
# this creates hardlinks:
#   ~/.local/share/krita/pykrita/keishad_bridge → External_plugins/krita_bridge
#   ~/.config/blender/<ver>/scripts/addons/keishad_bridge → External_plugins/blender_bridge
```

Then enable the addons inside Krita (Settings ▸ Configure Krita ▸ Python Plugin Manager) and Blender (Edit ▸ Preferences ▸ Add-ons).

## Project structure

A KCS project is just a folder. Open it from the Welcome screen, drag a `project.json` into the app, or pick from the recent-projects list.

```
my-comic/
├── project.json                 # name, version, format, timestamps
├── bible/
│   ├── bible.json               # all entities, relationships, palettes
│   └── assets/
│       └── <Entity_Name>/
│           ├── avatar.png
│           └── reference_*.png
├── scenario/
│   └── scenario.json            # chapter / page / sequence tree, dialogue
├── storyboard/
│   ├── storyboard.json          # chapters, page list, format settings
│   └── pages/
│       └── ch1-pg1.json         # frame vertices, layers, prompts (per page)
├── assets/                      # storyboard image assets
│   └── <page-id>/<frame-id>/
│       ├── AI_Generation.png    # latest AI gen for this frame
│       ├── Krita_Draft.png      # synced from Krita Bridge
│       ├── Blender_Render.png   # synced from Blender Bridge
│       └── Lineart.png          # any user-named layer
├── .checkpoints/                # named save points (full snapshots)
└── .trash/                      # deleted assets, recoverable
```

The repo also ships a `tutorial/` template covering every workflow end-to-end — open it from the Welcome screen ▸ *Open Tutorial Project* — and a `the-kardashev-theory/` template you can use as a richer real-world example.

---

## License

Apache-2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE).

The license grants rights to the **code**, not to the **brand marks**.
"KEISHADAI", "KEISHADAI Creator Studio", "KCS", "Shiny Studio", "ShAInyXYZ", and the chevron mark are trademarks of **Mounir Belahbib** and **Shiny Studio OÜ** (Estonian Business Registry code 16817281). To use these marks in your own product or service, contact `info@shinystudio.xyz`.
