# Keishadai Krita Bridge

Sync artwork between Krita and Keishadai. Each frame/case in your storyboard maps to a layer group in Krita with the correct aspect ratio.

## Install

1. Open Krita
2. Go to **Settings > Manage Resources > Open Resource Folder**
3. Navigate to `pykrita/`
4. Copy the entire `krita_bridge/` folder there so you have:
   ```
   pykrita/
     krita_bridge/
       __init__.py
       caiveman_bridge.py
       caiveman_bridge.desktop
   ```
5. Restart Krita
6. Go to **Settings > Configure Krita > Python Plugin Manager**
7. Enable **Keishadai Bridge**
8. Restart Krita again

## UI Overview

The dock panel appears via **Settings > Dockers > Keishadai**. It uses a dark theme matching the Keishadai app.

### Panel sections

| Section | Description |
|---------|-------------|
| **Project** | Browse and connect to a Keishadai project folder |
| **Navigation** | Select chapter and page from dropdowns. Shows format info (dimensions, frame count) |
| **Frames** | Lists all cases on the current page with their pixel dimensions, aspect ratio, and layer count |
| **Actions** | Setup Groups, Sync, and Import buttons with progress bar |
| **Status** | Feedback bar showing current state |

## Usage

### 1. Connect to your project

Click **Browse Project Folder** and select your Keishadai project root (the folder containing `storyboard/`).

### 2. Select chapter and page

Use the dropdowns. The info line shows format, dimensions, and frame count.

### 3. Setup Layer Groups

Click **Setup Layer Groups** to auto-create one Krita group layer per case. Each group is named `Case_N_WxH` (e.g., `Case_1_1200x900`) matching the frame's bounding box.

If no document is open, a new one is created matching the page format (e.g., 2598x3720 for manga at 600 DPI).

### 4. Draw your artwork

Paint inside each case group. Add as many paint layers as you want inside each group.

### 5. Sync to Keishadai

Click **Sync** to:
- Flatten each group to a single image
- Crop to the frame's bounding box
- Save as PNG to the project's `storyboard/assets/` folder
- Update the page JSON with a "Krita Draft" layer entry

Open the project in Keishadai and your drafts appear as layers.

### 6. Import from Keishadai

Click **Import** to pull existing layer images (AI generations, etc.) from the project into Krita as paint layers inside the matching case groups. Useful for painting over AI-generated base images.

## Notes

- Layer groups are positioned at the frame's bounding box origin on the canvas
- Sync overwrites `Krita_Draft.png` each time
- Balloon/text layers are not imported (they're rendered by Keishadai)
- Save your `.kra` file separately; the plugin only writes PNGs to the project
