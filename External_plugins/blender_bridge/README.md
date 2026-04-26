# Keishadai Blender Bridge

Create cameras with correct aspect ratios for each storyboard frame, pose mannequins for ControlNet references, and render directly into your Keishadai project.

## Install

1. Open Blender
2. Go to **Edit > Preferences > Add-ons**
3. Click **Install** (top right)
4. Navigate to `External_plugins/blender_bridge/` and select `__init__.py`
5. Enable **Keishadai Bridge** in the list

The panels appear in the 3D Viewport sidebar under the **Keishadai** tab (press `N` to toggle).

## UI Overview

The sidebar has five collapsible panels.

### Project Panel
The plugin **auto-detects the project from `~/.keishadai/bridge.json`** (the same file the Krita bridge uses). Open a project in Keishadai and Blender picks it up within a few seconds — no browsing needed. The status row shows `Auto-detected: <project>` when connected.

| Control | Description |
|---------|-------------|
| **Project root** | Manual override. Folder containing `project.json` and `storyboard/`. |
| **Chapter** | Dropdown of chapters from `storyboard.json` (real labels). |
| **Page** | Dropdown of pages in the selected chapter. |
| **Info box** | Format, pixel size, case count, reading order. |

### Cases Panel
Lists every case on the current page **in reading order** (RTL-aware, matching what you see in Keishadai and the Krita bridge). Each row is a button — click it to set that case's camera as the active scene camera. The active case shows a render-on icon.

### Cameras Panel
| Control | Description |
|---------|-------------|
| **Focal Length** | Camera lens mm (12–200, default 50). |
| **Setup Cameras** | Creates one camera per case, **named `Case_N` where N is the reading-order number** (so Case 1 in Blender = Case 1 in Keishadai). Cameras are laid out spatially in reading order. |
| **Active camera info** | Frame size, aspect, reading-order number. |
| **Set Selected as Active** | Activates whatever camera you have selected in the viewport. |
| **Quality** | Full / Half / Quarter. |
| **Render to Project** | Renders → saves to `storyboard/assets/<page>/pg<N>-s<reading_num>/Blender_Render.png` → adds a `"Blender Render"` layer to the page JSON → notifies the app via `bridge.json` so Keishadai refreshes. |

### Draft Shader Panel
Cel-shaded toon material override + Freestyle lineart so renders arrive in Keishadai as a usable storyboard draft instead of a raw 3D pass.

| Control | Description |
|---------|-------------|
| **Tone Bands** | Number of cel-shading steps (2 = pure toon, 5 = softer) |
| **Shadow Depth** | How dark the deepest band gets (0 = flat, 1 = black) |
| **Line Thickness** | Freestyle line thickness in pixels |
| **Base / Line** | Lit color of the toon material and the lineart color |
| **Enable Draft Shader** | Switches engine to EEVEE, sets the toon material as view-layer override, turns Freestyle on, adds a `Keishadai_Draft_Sun` light |
| **Refresh Draft** | Rebuilds material/Freestyle from current settings |
| **Disable Draft Shader** | Removes the override and turns Freestyle off (sun light is kept so you don't lose lighting) |
| **Render Draft to Project** | Renders the active case camera with draft on, saves as `Blender_Draft.png` and adds a `"Blender Draft"` layer to the page JSON |

Switch the viewport to **Rendered** shading to preview the cel pass live (Freestyle lines only appear in final renders).

### Pose Reference Panel
| Control | Description |
|---------|-------------|
| **Height** | Mannequin height in meters (0.5-2.5) |
| **Build** | Average / Athletic / Slim (adjusts shoulder/hip proportions) |
| **Spawn Mannequin** | Creates a poseable stick-figure armature at the 3D cursor |
| **Transparent BG** | Toggle transparent background for pose renders |
| **Render Pose Map** | Renders stick figure for ControlNet input |
| **Recommended Addons** | Links to MB-Lab, HumanGenerator3D, b3d_ControlNet_OpenPose |

## Usage

### 1. Connect to your project

Just **open a project in Keishadai** — Blender auto-detects it from `~/.keishadai/bridge.json` within a few seconds. Override manually only if you want a different project than the one currently open in the app.

Once detected, pick a chapter and page from the dropdowns.

### 2. Setup Cameras

Click **Setup Cameras**. Each camera:
- Has the exact aspect ratio matching the frame's bounding box
- Is named `Case_1`, `Case_2`, etc.
- Has a target empty for easy aiming (Track-To constraint)
- Stores frame dimensions and aspect ratio as custom properties
- Lives in a `Keishadai_Ch1_Pg1` collection

### 3. Render to Project

1. Select a case camera
2. Click **Set Selected as Active** (or `Ctrl+Numpad 0`)
3. Choose render quality
4. Click **Render to Project**

The render saves as `Blender_Render.png` in the project assets and updates the page JSON. Open Keishadai to see the render as a frame layer.

### 4. Pose Mannequin

Click **Spawn Mannequin** to create an armature with:
- Full skeleton: head, spine, arms, legs, hands, feet
- Proportions based on Height and Build settings
- Color-coded bones (blue=spine, green=left, red=right) for OpenPose
- Stick-figure display mode

**To pose:**
1. Select the mannequin
2. Switch to **Pose Mode** (`Ctrl+Tab`)
3. Rotate bones (`R`) to your desired pose
4. Set a case camera as active
5. Click **Render Pose Map**

The pose map saves as `Pose_Reference.png` in the frame's asset folder.

### 5. Use with ControlNet

Feed the rendered pose map into ControlNet (OpenPose) when generating images in Keishadai or any AI image tool.

## Recommended Addons

For more advanced mannequins:

| Addon | What it does |
|-------|-------------|
| **MB-Lab** | Parametric human model generator with full rig. [GitHub](https://github.com/animate1978/MB-Lab) |
| **HumanGenerator3D** | Quick rigged human figures. [GitHub](https://github.com/OliverJPost/HumanGenerator3D) |
| **b3d_ControlNet_OpenPose** | Renders OpenPose-style colored joint maps from any armature. [GitHub](https://github.com/carlosedubarreto/b3d_ControlNet_OpenPose) |

## Workflow

```
Blender (scene/pose)  -->  Render to Project  -->  Keishadai (compositing/bubbles)
       |                                                    |
  Pose mannequin  -->  Pose map  -->  ControlNet  -->  AI generation
```
