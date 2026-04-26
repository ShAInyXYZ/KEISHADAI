"""
Keishadai Blender Bridge
Creates cameras with correct aspect ratios for each storyboard frame.
Includes mannequin spawning for ControlNet pose references.
"""

bl_info = {
    "name": "Keishadai Bridge",
    "author": "Keishadai",
    "version": (1, 0, 0),
    "blender": (3, 6, 0),
    "location": "View3D > Sidebar > Keishadai",
    "description": "Cameras, pose mannequins and rendering for Keishadai storyboards",
    "category": "3D View",
}

import bpy
import json
import os
import math
import re
import time
from bpy.props import (
    StringProperty, IntProperty, EnumProperty, FloatProperty, BoolProperty,
    FloatVectorProperty,
)
from bpy.types import Panel, Operator, PropertyGroup


BRIDGE_FILE = os.path.expanduser("~/.keishadai/bridge.json")


# ── Theme (used for drawn UI hints) ──
ACCENT = (0.31, 0.66, 1.0, 1.0)     # #4ea8ff
SUCCESS = (0.13, 0.80, 0.40, 1.0)   # #22cc66


# ── Chapter/Page enum providers ──
# Items callables must exist before KeishadaiProperties references them.
# Keep results in module globals so Blender doesn't GC the strings.

_CHAPTER_ITEMS_CACHE = [('NONE', '— pick project first —', '')]
_PAGE_ITEMS_CACHE = [('NONE', '— pick a chapter —', '')]


def _read_storyboard_for_enum(context):
    try:
        props = context.scene.keishad
        if not props.project_dir:
            return None
        sb_path = os.path.join(
            bpy.path.abspath(props.project_dir), "storyboard", "storyboard.json"
        )
        if not os.path.exists(sb_path):
            return None
        with open(sb_path, "r") as f:
            return json.load(f)
    except Exception:
        return None


def _chapter_items(self, context):
    global _CHAPTER_ITEMS_CACHE
    sb = _read_storyboard_for_enum(context)
    if not sb:
        _CHAPTER_ITEMS_CACHE = [('NONE', '— pick project first —', '')]
        return _CHAPTER_ITEMS_CACHE
    chapters = sb.get("chapters", [])
    if not chapters:
        _CHAPTER_ITEMS_CACHE = [('NONE', '— no chapters —', '')]
        return _CHAPTER_ITEMS_CACHE
    items = []
    for i, ch in enumerate(chapters):
        label = ch.get("label") or f"Chapter {i+1}"
        items.append((str(i), label, ""))
    _CHAPTER_ITEMS_CACHE = items
    return _CHAPTER_ITEMS_CACHE


def _page_items(self, context):
    global _PAGE_ITEMS_CACHE
    sb = _read_storyboard_for_enum(context)
    props = context.scene.keishad
    cid = getattr(props, "chapter_id", "") or ""
    if not sb or not cid or cid == 'NONE':
        _PAGE_ITEMS_CACHE = [('NONE', '— pick a chapter —', '')]
        return _PAGE_ITEMS_CACHE
    try:
        ci = int(cid)
    except ValueError:
        _PAGE_ITEMS_CACHE = [('NONE', '— pick a chapter —', '')]
        return _PAGE_ITEMS_CACHE
    chapters = sb.get("chapters", [])
    if ci >= len(chapters):
        _PAGE_ITEMS_CACHE = [('NONE', '— pick a chapter —', '')]
        return _PAGE_ITEMS_CACHE
    pages = chapters[ci].get("pages", [])
    if not pages:
        _PAGE_ITEMS_CACHE = [('NONE', '— no pages —', '')]
        return _PAGE_ITEMS_CACHE
    items = []
    for i, p in enumerate(pages):
        file_stem = p.get("file", "").replace(".json", "")
        items.append((str(i), f"Page {i+1}", file_stem))
    _PAGE_ITEMS_CACHE = items
    return _PAGE_ITEMS_CACHE


def _resolved_indices(props):
    """Return (chapter_index, page_index) as ints, or (None, None) if not selected."""
    cid = getattr(props, "chapter_id", "") or ""
    pid = getattr(props, "page_id", "") or ""
    if not cid or cid == 'NONE' or not pid or pid == 'NONE':
        return None, None
    try:
        return int(cid), int(pid)
    except ValueError:
        return None, None


def _on_chapter_changed(self, context):
    # Reset page selection when chapter changes so we don't keep a stale index
    try:
        self.page_id = 'NONE'
    except (TypeError, ValueError):
        pass


def _on_quality_changed(self, context):
    cam = context.scene.camera
    if cam and "keishadai_frame_w" in cam:
        _apply_case_resolution(context.scene, cam)


# ── Properties ──

class KeishadaiProperties(PropertyGroup):
    project_dir: StringProperty(
        name="Project",
        subtype='DIR_PATH',
        default="",
        description="Root folder of your Keishadai project",
    )
    chapter_id: EnumProperty(
        name="Chapter",
        items=_chapter_items,
        update=_on_chapter_changed,
        description="Chapter from storyboard.json",
    )
    page_id: EnumProperty(
        name="Page",
        items=_page_items,
        description="Page within the selected chapter",
    )
    render_resolution: EnumProperty(
        name="Quality",
        items=[
            ('FULL',    'Full',    'Full frame resolution'),
            ('HALF',    'Half',    'Half resolution (faster)'),
            ('QUARTER', 'Quarter', 'Quarter resolution (preview)'),
        ],
        default='HALF',
        update=_on_quality_changed,
    )
    mannequin_height: FloatProperty(
        name="Height",
        default=1.7, min=0.5, max=2.5,
        description="Mannequin height in meters",
        unit='LENGTH',
    )
    mannequin_gender: EnumProperty(
        name="Build",
        items=[
            ('AVERAGE',  'Average',  'Average proportions'),
            ('ATHLETIC', 'Athletic', 'Broader shoulders, narrower hips'),
            ('SLIM',     'Slim',     'Narrower build'),
        ],
        default='AVERAGE',
    )
    camera_focal: IntProperty(
        name="Focal Length",
        default=50, min=12, max=200,
        description="Camera focal length in mm",
    )
    pose_transparent: BoolProperty(
        name="Transparent BG",
        default=True,
        description="Render pose map with transparent background",
    )
    draft_enabled: BoolProperty(
        name="Draft Enabled",
        default=False,
        description="Whether the draft shader override is currently active",
    )
    draft_line_thickness: FloatProperty(
        name="Line Thickness",
        default=1.5, min=0.5, max=10.0,
        description="Grease Pencil Line Art thickness (pixels)",
    )
    draft_tone_count: IntProperty(
        name="Tone Bands",
        default=3, min=2, max=5,
        description="Number of cel-shading bands (2 = pure toon, more = softer)",
    )
    draft_shadow_strength: FloatProperty(
        name="Shadow Depth",
        default=0.65, min=0.0, max=1.0,
        subtype='FACTOR',
        description="How dark the deepest shadow band is (0 = flat, 1 = black)",
    )
    draft_line_color: FloatVectorProperty(
        name="Line Color",
        subtype='COLOR', size=3, min=0.0, max=1.0,
        default=(0.05, 0.05, 0.05),
    )
    draft_base_color: FloatVectorProperty(
        name="Base Color",
        subtype='COLOR', size=3, min=0.0, max=1.0,
        default=(0.85, 0.85, 0.85),
        description="Lit color of the toon material override",
    )


# ── Helpers ──

def get_storyboard(props):
    sb_path = os.path.join(bpy.path.abspath(props.project_dir), "storyboard", "storyboard.json")
    if not os.path.exists(sb_path):
        return None
    with open(sb_path, "r") as f:
        return json.load(f)


def get_page_data(props):
    sb = get_storyboard(props)
    if not sb:
        return None, None
    ci, pi = _resolved_indices(props)
    if ci is None or pi is None:
        return sb, None
    chapters = sb.get("chapters", [])
    if ci >= len(chapters):
        return sb, None
    pages = chapters[ci].get("pages", [])
    if pi >= len(pages):
        return sb, None
    page_ref = pages[pi]
    page_path = os.path.join(
        bpy.path.abspath(props.project_dir), "storyboard", "pages", page_ref.get("file", "")
    )
    if not os.path.exists(page_path):
        return sb, None
    with open(page_path, "r") as f:
        return sb, json.load(f)


def frame_bbox(vertices):
    xs = [v["x"] for v in vertices]
    ys = [v["y"] for v in vertices]
    return min(xs), min(ys), max(xs), max(ys)


def compute_reading_order(frames, rtl=False):
    """Port of the app's computeReadingOrder. Returns a list where
    result[array_index] = reading_order_number (1-based)."""
    if not frames:
        return []
    bboxes = []
    for f in frames:
        v = f.get("vertices", [])
        if len(v) < 3:
            bboxes.append({"minY": 0, "maxY": 0, "cx": 0})
            continue
        x0, y0, x1, y1 = frame_bbox(v)
        bboxes.append({"minY": y0, "maxY": y1, "cx": (x0 + x1) / 2})

    avg_h = sum(bb["maxY"] - bb["minY"] for bb in bboxes) / len(bboxes)
    row_thresh = avg_h * 0.3

    sorted_idx = sorted(range(len(frames)), key=lambda i: bboxes[i]["minY"])
    rows = [[sorted_idx[0]]]
    row_top = bboxes[sorted_idx[0]]["minY"]
    for i in range(1, len(sorted_idx)):
        idx = sorted_idx[i]
        if bboxes[idx]["minY"] - row_top < row_thresh:
            rows[-1].append(idx)
        else:
            rows.append([idx])
            row_top = bboxes[idx]["minY"]

    for row in rows:
        row.sort(key=lambda i: -bboxes[i]["cx"] if rtl else bboxes[i]["cx"])

    order = [0] * len(frames)
    n = 1
    for row in rows:
        for idx in row:
            order[idx] = n
            n += 1
    return order


def page_number_from_file(page_file):
    """Pull '2' out of 'ch1-pg2' (with or without .json). Falls back to 1."""
    m = re.search(r'pg(\d+)', page_file or "")
    return int(m.group(1)) if m else 1


# ── Bridge file (shared with the app + Krita plugin) ──

def read_bridge():
    if not os.path.exists(BRIDGE_FILE):
        return {}
    try:
        with open(BRIDGE_FILE, "r") as f:
            return json.load(f)
    except Exception:
        return {}


def write_bridge_sync(frame_id, layers, source="blender"):
    try:
        os.makedirs(os.path.dirname(BRIDGE_FILE), exist_ok=True)
        data = read_bridge()
        data["sync"] = {
            "frameId": frame_id,
            "layers": layers,
            "syncedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "source": source,
        }
        with open(BRIDGE_FILE, "w") as f:
            json.dump(data, f)
    except Exception:
        pass


def _resolve_case_paths(props, cam, file_name):
    """Compute output path + page-relative path for a render of this case camera.
    Reads the page/reading-number from the camera's stored properties so it stays
    correct even if the user changed the page selector after Setup Cameras."""
    page_file = cam.get("keishadai_page_file") or get_page_file(props)
    pg_num = int(cam.get("keishadai_page_num") or page_number_from_file(page_file))
    reading_num = int(
        cam.get("keishadai_reading_num") or cam.get("keishadai_case_num") or 1
    )
    frame_id = int(cam["keishadai_frame_id"])
    seq_dir = f"pg{pg_num}-s{reading_num}"
    asset_dir = os.path.join(
        bpy.path.abspath(props.project_dir),
        "storyboard", "assets", page_file, seq_dir,
    )
    os.makedirs(asset_dir, exist_ok=True)
    out_path = os.path.join(asset_dir, file_name)
    layer_rel = f"storyboard/assets/{page_file}/{seq_dir}/{file_name}"
    return out_path, layer_rel, frame_id, reading_num, page_file


def _write_layer_to_page(props, pd, page_file, frame_id, reading_num, layer_name, layer_rel):
    """Attach a layer entry to the right frame in the page JSON.
    Frame IDs can be duplicated within a page, so we disambiguate by reading order
    when needed (mirrors how the app keeps a direct ref to the active Frame)."""
    frames = pd.get("frames", [])
    matches = [(i, f) for i, f in enumerate(frames) if f.get("id") == frame_id]
    target = None
    if len(matches) == 1:
        target = matches[0][1]
    elif len(matches) > 1:
        fmt = pd.get("format", {})
        rtl = fmt.get("readingOrder", "ltr") == "rtl"
        order = compute_reading_order(frames, rtl)
        for i, f in matches:
            if order[i] == reading_num:
                target = f
                break

    if target is not None:
        layers = target.get("layers", [])
        entry = next((l for l in layers if l.get("name") == layer_name), None)
        if not entry:
            entry = {
                "id": int(time.time() * 1000),
                "name": layer_name,
                "type": "image",
                "opacity": 1, "visible": True, "locked": False, "blendMode": "normal",
            }
            layers.insert(0, entry)
            target["layers"] = layers
        entry["file"] = layer_rel

    page_path = os.path.join(
        bpy.path.abspath(props.project_dir), "storyboard", "pages", page_file + ".json"
    )
    with open(page_path, "w") as fp:
        json.dump(pd, fp, indent=2)


# ── Case preview backgrounds ──

def _find_case_preview(props, page_file, pg_num, reading_num, frame_data):
    """Pick the best image to use as this case's camera background.
    Preference: explicit Case_Snap.png > our renders > Krita sync > first image layer."""
    project = bpy.path.abspath(props.project_dir)
    asset_dir = os.path.join(
        project, "storyboard", "assets", page_file, f"pg{pg_num}-s{reading_num}"
    )
    for fname in ("Case_Snap.png", "Blender_Render.png", "Blender_Draft.png", "Krita_Draft.png"):
        p = os.path.join(asset_dir, fname)
        if os.path.exists(p):
            return p
    for l in frame_data.get("layers", []):
        if l.get("type") not in ("image", "generated"):
            continue
        rel = l.get("file", "")
        if not rel:
            continue
        full = os.path.join(project, rel)
        if os.path.exists(full):
            return full
    return None


def _load_or_reload_image(abs_path):
    for img in bpy.data.images:
        if img.filepath and bpy.path.abspath(img.filepath) == abs_path:
            try:
                img.reload()
            except Exception:
                pass
            return img
    return bpy.data.images.load(abs_path, check_existing=True)


def _apply_case_resolution(scene, cam_obj):
    """Set scene render resolution to match the case camera's stored frame size,
    scaled by the current Quality setting. No-op for non-case cameras."""
    if not cam_obj or "keishadai_frame_w" not in cam_obj:
        return
    fw = int(cam_obj["keishadai_frame_w"])
    fh = int(cam_obj["keishadai_frame_h"])
    res_scale = {'FULL': 1.0, 'HALF': 0.5, 'QUARTER': 0.25}
    scale = res_scale.get(scene.keishadai.render_resolution, 0.5)
    scene.render.resolution_x = max(1, int(fw * scale))
    scene.render.resolution_y = max(1, int(fh * scale))
    scene.render.resolution_percentage = 100


def _set_camera_background(cam_obj, image_path):
    cam = cam_obj.data
    cam.show_background_images = True
    if cam.background_images:
        bg = cam.background_images[0]
    else:
        bg = cam.background_images.new()
    bg.image = _load_or_reload_image(image_path)
    bg.alpha = 0.85
    bg.frame_method = 'CROP'
    bg.display_depth = 'FRONT'
    bg.show_background_image = True


def _autodetect_bridge():
    """Polled by bpy.app.timers. Auto-fills project_dir from bridge.json."""
    try:
        data = read_bridge()
        new_dir = data.get("projectDir", "")
        if new_dir and os.path.isdir(new_dir):
            sb_path = os.path.join(new_dir, "storyboard", "storyboard.json")
            if os.path.exists(sb_path):
                for scene in bpy.data.scenes:
                    props = getattr(scene, "keishadai", None)
                    if props is None:
                        continue
                    if props.project_dir != new_dir:
                        props.project_dir = new_dir
    except Exception:
        pass
    return 3.0  # reschedule


def get_page_file(props):
    sb = get_storyboard(props)
    if not sb:
        return ""
    ci, pi = _resolved_indices(props)
    if ci is None or pi is None:
        return ""
    chapters = sb.get("chapters", [])
    if ci >= len(chapters):
        return ""
    pages = chapters[ci].get("pages", [])
    if pi >= len(pages):
        return ""
    return pages[pi].get("file", "").replace(".json", "")


# ── Draft shader (cel + Grease Pencil Line Art) ──

DRAFT_MAT_NAME = "Keishadai_Draft_Toon"
DRAFT_SUN_NAME = "Keishadai_Draft_Sun"
DRAFT_GP_NAME = "Keishadai_Draft_Lines"


def _eevee_engine_id():
    # 4.2 – 4.4: new EEVEE is 'BLENDER_EEVEE_NEXT', legacy is 'BLENDER_EEVEE'
    # 5.0+: legacy is gone, the new EEVEE is just 'BLENDER_EEVEE' again
    v = bpy.app.version
    if v >= (5, 0, 0):
        return 'BLENDER_EEVEE'
    if v >= (4, 2, 0):
        return 'BLENDER_EEVEE_NEXT'
    return 'BLENDER_EEVEE'


def _build_toon_material(tone_count, base_color, shadow_strength):
    mat = bpy.data.materials.get(DRAFT_MAT_NAME)
    if mat is None:
        mat = bpy.data.materials.new(DRAFT_MAT_NAME)
    mat.use_nodes = True
    mat["keishadai_draft"] = True
    nt = mat.node_tree
    nt.nodes.clear()

    diffuse  = nt.nodes.new('ShaderNodeBsdfDiffuse')
    s2rgb    = nt.nodes.new('ShaderNodeShaderToRGB')
    ramp     = nt.nodes.new('ShaderNodeValToRGB')
    emission = nt.nodes.new('ShaderNodeEmission')
    out      = nt.nodes.new('ShaderNodeOutputMaterial')

    diffuse.inputs['Color'].default_value = (base_color[0], base_color[1], base_color[2], 1.0)

    cr = ramp.color_ramp
    cr.interpolation = 'CONSTANT'
    while len(cr.elements) > 1:
        cr.elements.remove(cr.elements[-1])
    n = max(2, int(tone_count))
    for i in range(n):
        pos = i / n
        # Band brightness goes from (1 - shadow) at darkest up to 1.0 at brightest
        v = (1.0 - shadow_strength) + shadow_strength * (i / max(n - 1, 1))
        col = (base_color[0] * v, base_color[1] * v, base_color[2] * v, 1.0)
        if i == 0:
            cr.elements[0].position = pos
            cr.elements[0].color = col
        else:
            e = cr.elements.new(pos)
            e.color = col

    diffuse.location  = (-700, 0)
    s2rgb.location    = (-450, 0)
    ramp.location     = (-220, 0)
    emission.location = (60,   0)
    out.location      = (260,  0)

    nt.links.new(diffuse.outputs['BSDF'],     s2rgb.inputs['Shader'])
    nt.links.new(s2rgb.outputs['Color'],      ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'],       emission.inputs['Color'])
    nt.links.new(emission.outputs['Emission'], out.inputs['Surface'])
    return mat


def _ensure_draft_sun(context):
    obj = bpy.data.objects.get(DRAFT_SUN_NAME)
    if obj is not None:
        return obj
    light = bpy.data.lights.new(DRAFT_SUN_NAME, type='SUN')
    light.energy = 3.0
    obj = bpy.data.objects.new(DRAFT_SUN_NAME, light)
    obj.rotation_euler = (math.radians(55), math.radians(20), math.radians(35))
    obj["keishadai_draft"] = True
    context.scene.collection.objects.link(obj)
    return obj


def _ensure_lineart_gp(context, thickness, line_color):
    """Create or refresh a Grease Pencil object running Line Art on the whole scene.
    Lines show in viewport (rendered shading) AND in OpenGL renders — unlike Freestyle,
    which only paints during full F12 renders."""
    obj = bpy.data.objects.get(DRAFT_GP_NAME)
    created = False
    if obj is None:
        # Operator handles GPv3 (Blender 4.3+) vs GPv2 plumbing for us
        try:
            bpy.ops.object.grease_pencil_add(type='LINEART_SCENE')
        except (AttributeError, RuntimeError):
            bpy.ops.object.gpencil_add(type='LINEART_SCENE')
        obj = context.active_object
        if obj is None:
            return None
        obj.name = DRAFT_GP_NAME
        obj["keishadai_draft"] = True
        created = True

    obj.hide_viewport = False
    obj.hide_render = False
    obj.show_in_front = True

    # Configure the Line Art modifier (collection name differs between GPv2 and GPv3)
    mods_collection = getattr(obj, 'grease_pencil_modifiers', None) or obj.modifiers
    line_mod = next(
        (m for m in mods_collection
         if m.type in ('GREASE_PENCIL_LINEART', 'GP_LINEART')),
        None,
    )
    if line_mod is not None:
        line_mod.thickness = max(1, int(thickness))
        for attr in ('use_intersection', 'use_crease', 'use_contour', 'use_edge_mark'):
            if hasattr(line_mod, attr):
                setattr(line_mod, attr, True)
        if hasattr(line_mod, 'crease_threshold'):
            try:
                line_mod.crease_threshold = math.radians(140)
            except Exception:
                pass

    # Update the line color via the GP material
    gp_data = obj.data
    if getattr(gp_data, 'materials', None):
        mat = gp_data.materials[0]
        gp = getattr(mat, 'grease_pencil', None)
        if gp is not None:
            try:
                gp.color = (line_color[0], line_color[1], line_color[2], 1.0)
                gp.show_stroke = True
            except Exception:
                pass

    return obj


def _hide_lineart_gp():
    obj = bpy.data.objects.get(DRAFT_GP_NAME)
    if obj is not None:
        obj.hide_viewport = True
        obj.hide_render = True


def _apply_draft(context):
    """Build/refresh the toon material, GP Line Art, and sun light from current props."""
    props = context.scene.keishad
    scene = context.scene
    scene.render.engine = _eevee_engine_id()
    # Make sure leftover Freestyle from older sessions doesn't double up the lines
    scene.render.use_freestyle = False
    context.view_layer.use_freestyle = False

    mat = _build_toon_material(
        props.draft_tone_count,
        tuple(props.draft_base_color),
        props.draft_shadow_strength,
    )
    context.view_layer.material_override = mat
    _ensure_lineart_gp(context, props.draft_line_thickness, tuple(props.draft_line_color))
    _ensure_draft_sun(context)
    props.draft_enabled = True


# ── Operators ──

class KEISHADAI_OT_setup_cameras(Operator):
    bl_idname = "keishadai.setup_cameras"
    bl_label = "Setup Cameras"
    bl_description = "Create one camera per case with correct aspect ratio and focal length"

    def execute(self, context):
        props = context.scene.keishad
        sb, pd = get_page_data(props)
        if not pd:
            self.report({'ERROR'}, "Cannot load page data. Check project path and chapter/page indices.")
            return {'CANCELLED'}

        frames = pd.get("frames", [])
        fmt = pd.get("format", {})
        rtl = fmt.get("readingOrder", "ltr") == "rtl"
        order = compute_reading_order(frames, rtl)

        ci, pi = _resolved_indices(props)
        page_file = get_page_file(props)
        pg_num = page_number_from_file(page_file)
        col_name = f"Keishadai_Ch{ci+1}_Pg{pg_num}"
        if col_name in bpy.data.collections:
            col = bpy.data.collections[col_name]
        else:
            col = bpy.data.collections.new(col_name)
            context.scene.collection.children.link(col)

        created = 0
        spacing = 3.0

        # Iterate in reading order so spatial layout in viewport matches reading order
        pairs = sorted([(order[i], i) for i in range(len(frames))], key=lambda p: p[0])

        for slot, (reading_num, i) in enumerate(pairs):
            f = frames[i]
            verts = f.get("vertices", [])
            if len(verts) < 3:
                continue

            x0, y0, x1, y1 = frame_bbox(verts)
            fw = x1 - x0
            fh = y1 - y0
            aspect = fw / fh if fh > 0 else 1.0
            cam_name = f"Case_{reading_num}"

            if cam_name in [o.name for o in col.objects]:
                continue

            cam_data = bpy.data.cameras.new(cam_name)
            cam_data.type = 'PERSP'
            cam_data.lens = props.camera_focal
            cam_data.sensor_fit = 'HORIZONTAL'
            cam_data.sensor_width = 36
            cam_data.sensor_height = 36 / aspect

            cam_obj = bpy.data.objects.new(cam_name, cam_data)
            cam_obj.location = (slot * spacing, -5, 1.5)
            cam_obj.rotation_euler = (math.radians(90), 0, 0)

            cam_obj["keishadai_frame_w"] = int(fw)
            cam_obj["keishadai_frame_h"] = int(fh)
            cam_obj["keishadai_frame_id"] = f.get("id", i)
            cam_obj["keishadai_reading_num"] = reading_num
            cam_obj["keishadai_page_num"] = pg_num
            cam_obj["keishadai_page_file"] = page_file
            cam_obj["keishadai_aspect"] = round(aspect, 3)

            target = bpy.data.objects.new(f"{cam_name}_Target", None)
            target.location = (slot * spacing, 0, 1.0)
            target.empty_display_type = 'SPHERE'
            target.empty_display_size = 0.15
            col.objects.link(target)

            track = cam_obj.constraints.new('TRACK_TO')
            track.target = target
            track.track_axis = 'TRACK_NEGATIVE_Z'
            track.up_axis = 'UP_Y'

            col.objects.link(cam_obj)
            created += 1

        self.report({'INFO'}, f"Created {created} cameras in '{col_name}' (reading order)")
        return {'FINISHED'}


class KEISHADAI_OT_render_case(Operator):
    bl_idname = "keishadai.render_case"
    bl_label = "Render to Project"
    bl_description = "Render active camera and save as a layer in the Keishadai project"

    def execute(self, context):
        props = context.scene.keishad
        cam = context.scene.camera
        if not cam or "keishadai_frame_w" not in cam:
            self.report({'ERROR'}, "Set a Keishadai case camera as active first (Ctrl+Numpad 0).")
            return {'CANCELLED'}

        sb, pd = get_page_data(props)
        if not pd:
            self.report({'ERROR'}, "Cannot load page data.")
            return {'CANCELLED'}

        fw = cam["keishadai_frame_w"]
        fh = cam["keishadai_frame_h"]

        res_scale = {'FULL': 1.0, 'HALF': 0.5, 'QUARTER': 0.25}
        scale = res_scale.get(props.render_resolution, 0.5)
        context.scene.render.resolution_x = int(fw * scale)
        context.scene.render.resolution_y = int(fh * scale)
        context.scene.render.resolution_percentage = 100

        out_path, layer_rel, frame_id, reading_num, page_file = _resolve_case_paths(
            props, cam, "Blender_Render.png"
        )
        context.scene.render.filepath = out_path
        context.scene.render.image_settings.file_format = 'PNG'
        bpy.ops.render.render(write_still=True)

        _write_layer_to_page(props, pd, page_file, frame_id, reading_num, "Blender Render", layer_rel)
        write_bridge_sync(frame_id, [{"name": "Blender Render", "file": layer_rel}])

        self.report({'INFO'}, f"Case {reading_num} rendered ({int(fw*scale)}x{int(fh*scale)})")
        return {'FINISHED'}


class KEISHADAI_OT_spawn_mannequin(Operator):
    bl_idname = "keishadai.spawn_mannequin"
    bl_label = "Spawn Mannequin"
    bl_description = "Append the Body25 OpenPose mannequin at the active case camera"

    def execute(self, context):
        addon_dir = os.path.dirname(os.path.abspath(__file__))
        blend_path = os.path.join(addon_dir, "assets", "Body25.blend")
        if not os.path.exists(blend_path):
            self.report({'ERROR'}, f"Body25.blend not found at {blend_path}")
            return {'CANCELLED'}

        cam = context.scene.camera
        if cam and "keishadai_frame_w" in cam:
            spawn_loc = (cam.location.x, 0.0, 0.0)
            where = cam.name
        else:
            spawn_loc = tuple(context.scene.cursor.location)
            where = "3D cursor"

        with bpy.data.libraries.load(blend_path, link=False) as (data_from, data_to):
            data_to.objects = list(data_from.objects)

        n = 1
        while f"Keishadai_Mannequin_{n}" in bpy.data.collections:
            n += 1
        coll = bpy.data.collections.new(f"Keishadai_Mannequin_{n}")
        context.scene.collection.children.link(coll)

        armature = None
        for obj in data_to.objects:
            if obj is None:
                continue
            coll.objects.link(obj)
            if obj.type == 'ARMATURE' and armature is None:
                armature = obj

        if armature is not None:
            armature.location = spawn_loc

        self.report(
            {'INFO'},
            f"Spawned Body25 at {where} ({spawn_loc[0]:.2f}, {spawn_loc[1]:.2f}, {spawn_loc[2]:.2f})"
        )
        return {'FINISHED'}


class KEISHADAI_OT_render_pose(Operator):
    bl_idname = "keishadai.render_pose"
    bl_label = "Render Pose Map"
    bl_description = "Render a stick-figure pose reference for ControlNet"

    def execute(self, context):
        props = context.scene.keishad
        cam = context.scene.camera
        if not cam or "keishadai_frame_w" not in cam:
            self.report({'ERROR'}, "Set a Keishadai case camera as active first.")
            return {'CANCELLED'}

        fw = cam["keishadai_frame_w"]
        fh = cam["keishadai_frame_h"]
        res_scale = {'FULL': 1.0, 'HALF': 0.5, 'QUARTER': 0.25}
        scale = res_scale.get(props.render_resolution, 0.5)

        old_engine = context.scene.render.engine
        old_rx = context.scene.render.resolution_x
        old_ry = context.scene.render.resolution_y
        old_transparent = context.scene.render.film_transparent

        context.scene.render.engine = _eevee_engine_id()
        context.scene.render.resolution_x = int(fw * scale)
        context.scene.render.resolution_y = int(fh * scale)
        context.scene.render.resolution_percentage = 100
        context.scene.render.film_transparent = props.pose_transparent
        context.scene.render.image_settings.file_format = 'PNG'

        out_path, layer_rel, frame_id, reading_num, _ = _resolve_case_paths(
            props, cam, "Pose_Reference.png"
        )
        context.scene.render.filepath = out_path
        bpy.ops.render.render(write_still=True)

        context.scene.render.engine = old_engine
        context.scene.render.resolution_x = old_rx
        context.scene.render.resolution_y = old_ry
        context.scene.render.film_transparent = old_transparent

        self.report({'INFO'}, f"Pose map saved for Case {reading_num}")
        return {'FINISHED'}


class KEISHADAI_OT_enable_draft(Operator):
    bl_idname = "keishadai.enable_draft"
    bl_label = "Enable Draft Shader"
    bl_description = "Apply cel-shaded toon override + Grease Pencil Line Art (visible in viewport)"

    def execute(self, context):
        _apply_draft(context)
        self.report({'INFO'}, "Draft shader enabled (cel + lineart)")
        return {'FINISHED'}


class KEISHADAI_OT_refresh_draft(Operator):
    bl_idname = "keishadai.refresh_draft"
    bl_label = "Refresh Draft"
    bl_description = "Rebuild the toon material and lineart from current settings"

    def execute(self, context):
        _apply_draft(context)
        self.report({'INFO'}, "Draft shader refreshed")
        return {'FINISHED'}


class KEISHADAI_OT_disable_draft(Operator):
    bl_idname = "keishadai.disable_draft"
    bl_label = "Disable Draft Shader"
    bl_description = "Remove material override and hide the Line Art (sun light & GP object kept)"

    def execute(self, context):
        scene = context.scene
        context.view_layer.material_override = None
        scene.render.use_freestyle = False
        context.view_layer.use_freestyle = False
        _hide_lineart_gp()
        scene.keishadai.draft_enabled = False
        self.report({'INFO'}, "Draft shader disabled")
        return {'FINISHED'}


class KEISHADAI_OT_render_draft(Operator):
    bl_idname = "keishadai.render_draft"
    bl_label = "Render Draft to Project"
    bl_description = "Apply the draft shader, render the active case camera, save as 'Blender Draft' layer"

    def execute(self, context):
        props = context.scene.keishad
        cam = context.scene.camera
        if not cam or "keishadai_frame_w" not in cam:
            self.report({'ERROR'}, "Set a Keishadai case camera as active first (Ctrl+Numpad 0).")
            return {'CANCELLED'}

        sb, pd = get_page_data(props)
        if not pd:
            self.report({'ERROR'}, "Cannot load page data.")
            return {'CANCELLED'}

        _apply_draft(context)

        fw = cam["keishadai_frame_w"]
        fh = cam["keishadai_frame_h"]

        res_scale = {'FULL': 1.0, 'HALF': 0.5, 'QUARTER': 0.25}
        scale = res_scale.get(props.render_resolution, 0.5)
        context.scene.render.resolution_x = int(fw * scale)
        context.scene.render.resolution_y = int(fh * scale)
        context.scene.render.resolution_percentage = 100

        out_path, layer_rel, frame_id, reading_num, page_file = _resolve_case_paths(
            props, cam, "Blender_Draft.png"
        )
        context.scene.render.filepath = out_path
        context.scene.render.image_settings.file_format = 'PNG'
        bpy.ops.render.render(write_still=True)

        _write_layer_to_page(props, pd, page_file, frame_id, reading_num, "Blender Draft", layer_rel)
        write_bridge_sync(frame_id, [{"name": "Blender Draft", "file": layer_rel}])

        self.report({'INFO'}, f"Draft rendered for Case {reading_num} ({int(fw*scale)}x{int(fh*scale)})")
        return {'FINISHED'}


class KEISHADAI_OT_send_view(Operator):
    bl_idname = "keishadai.send_view"
    bl_label = "Send View to Project"
    bl_description = (
        "OpenGL-render the active case camera (cel + lineart + 3D + bg image, "
        "exactly what's in the viewport) and send back as a 'Blender View' layer. "
        "Inverse of Refresh Previews — round-trips case ↔ Blender for AI edit pipelines"
    )

    def execute(self, context):
        props = context.scene.keishad
        cam = context.scene.camera
        if not cam or "keishadai_frame_w" not in cam:
            self.report({'ERROR'}, "Set a Keishadai case camera as active first.")
            return {'CANCELLED'}

        sb, pd = get_page_data(props)
        if not pd:
            self.report({'ERROR'}, "Cannot load page data.")
            return {'CANCELLED'}

        _apply_case_resolution(context.scene, cam)

        out_path, layer_rel, frame_id, reading_num, page_file = _resolve_case_paths(
            props, cam, "Blender_View.png"
        )

        old_path = context.scene.render.filepath
        old_format = context.scene.render.image_settings.file_format
        old_alpha = context.scene.render.film_transparent
        context.scene.render.filepath = out_path
        context.scene.render.image_settings.file_format = 'PNG'
        # Keep the bg image opaque in the output
        context.scene.render.film_transparent = False

        # OpenGL render needs a 3D viewport in context — find one and override
        target_window = None
        target_area = None
        for window in context.window_manager.windows:
            for area in window.screen.areas:
                if area.type == 'VIEW_3D':
                    target_window = window
                    target_area = area
                    break
            if target_area:
                break

        try:
            if target_area is not None:
                with context.temp_override(window=target_window, area=target_area):
                    bpy.ops.render.opengl(write_still=True, view_context=False)
            else:
                bpy.ops.render.opengl(write_still=True, view_context=False)
        except RuntimeError as e:
            context.scene.render.filepath = old_path
            context.scene.render.image_settings.file_format = old_format
            context.scene.render.film_transparent = old_alpha
            self.report({'ERROR'}, f"OpenGL render failed: {e}")
            return {'CANCELLED'}

        context.scene.render.filepath = old_path
        context.scene.render.image_settings.file_format = old_format
        context.scene.render.film_transparent = old_alpha

        _write_layer_to_page(props, pd, page_file, frame_id, reading_num, "Blender View", layer_rel)
        write_bridge_sync(frame_id, [{"name": "Blender View", "file": layer_rel}])

        self.report({'INFO'}, f"View sent for Case {reading_num}")
        return {'FINISHED'}


class KEISHADAI_OT_refresh_case_previews(Operator):
    bl_idname = "keishadai.refresh_case_previews"
    bl_label = "Refresh Previews"
    bl_description = (
        "Load each case's current snapshot/render as that camera's background image. "
        "Visible only when looking through the camera (Numpad 0)"
    )

    def execute(self, context):
        props = context.scene.keishad
        _, pd = get_page_data(props)
        if not pd:
            self.report({'ERROR'}, "Pick a chapter and page first.")
            return {'CANCELLED'}

        page_file = get_page_file(props)
        pg_num = page_number_from_file(page_file)
        frames = pd.get("frames", [])
        fmt = pd.get("format", {})
        rtl = fmt.get("readingOrder", "ltr") == "rtl"
        order = compute_reading_order(frames, rtl)

        # Key by (page_file, reading_num) — reading order is unique per page,
        # whereas frame IDs may collide both across pages and within a page.
        cams_by_key = {}
        for o in bpy.data.objects:
            if o.type != 'CAMERA' or "keishadai_reading_num" not in o:
                continue
            key = (o.get("keishadai_page_file") or "", int(o.get("keishadai_reading_num", -1)))
            cams_by_key[key] = o

        loaded = 0
        missing = 0
        no_cam = 0
        for i, f in enumerate(frames):
            reading_num = order[i]
            cam_obj = cams_by_key.get((page_file, reading_num))
            if not cam_obj:
                no_cam += 1
                continue
            preview = _find_case_preview(props, page_file, pg_num, reading_num, f)
            if not preview:
                missing += 1
                continue
            _set_camera_background(cam_obj, preview)
            loaded += 1

        bits = [f"Loaded {loaded}"]
        if missing:
            bits.append(f"{missing} empty")
        if no_cam:
            bits.append(f"{no_cam} no camera")
        self.report({'INFO'}, " · ".join(bits))
        return {'FINISHED'}


class KEISHADAI_OT_toggle_case_previews(Operator):
    bl_idname = "keishadai.toggle_case_previews"
    bl_label = "Toggle Previews"
    bl_description = "Show or hide background previews on every case camera"

    def execute(self, context):
        cams = [
            o for o in bpy.data.objects
            if o.type == 'CAMERA' and "keishadai_frame_id" in o
        ]
        if not cams:
            self.report({'WARNING'}, "No case cameras found")
            return {'CANCELLED'}
        any_on = any(c.data.show_background_images for c in cams)
        new_state = not any_on
        for c in cams:
            c.data.show_background_images = new_state
        self.report({'INFO'}, f"Previews {'shown' if new_state else 'hidden'}")
        return {'FINISHED'}


class KEISHADAI_OT_clear_case_previews(Operator):
    bl_idname = "keishadai.clear_case_previews"
    bl_label = "Clear Previews"
    bl_description = "Remove background images from every case camera"

    def execute(self, context):
        cleared = 0
        for cam_obj in bpy.data.objects:
            if cam_obj.type == 'CAMERA' and "keishadai_frame_id" in cam_obj:
                cam_obj.data.background_images.clear()
                cam_obj.data.show_background_images = False
                cleared += 1
        self.report({'INFO'}, f"Cleared previews on {cleared} cameras")
        return {'FINISHED'}


class KEISHADAI_OT_activate_case(Operator):
    bl_idname = "keishadai.activate_case"
    bl_label = "Activate Case"
    bl_description = "Set this case's camera as the scene's active camera and match scene resolution to the case"

    reading_num: IntProperty()

    def execute(self, context):
        props = context.scene.keishad
        target_page = get_page_file(props)
        for obj in bpy.data.objects:
            if obj.type != 'CAMERA' or "keishadai_reading_num" not in obj:
                continue
            if int(obj.get("keishadai_reading_num", -1)) != int(self.reading_num):
                continue
            cam_page = obj.get("keishadai_page_file") or ""
            if target_page and cam_page and cam_page != target_page:
                continue
            context.scene.camera = obj
            _apply_case_resolution(context.scene, obj)
            rx = context.scene.render.resolution_x
            ry = context.scene.render.resolution_y
            self.report({'INFO'}, f"Active: {obj.name}  ({rx}×{ry})")
            return {'FINISHED'}
        self.report({'WARNING'}, "No camera for this case yet — run Setup Cameras")
        return {'CANCELLED'}


class KEISHADAI_OT_set_active_camera(Operator):
    bl_idname = "keishadai.set_active_camera"
    bl_label = "Set Selected as Active Camera"
    bl_description = "Set the selected camera as the scene's active camera"

    def execute(self, context):
        obj = context.active_object
        if not obj or obj.type != 'CAMERA':
            self.report({'ERROR'}, "Select a camera first.")
            return {'CANCELLED'}
        context.scene.camera = obj
        _apply_case_resolution(context.scene, obj)
        self.report({'INFO'}, f"Active camera: {obj.name}")
        return {'FINISHED'}


# ── Panels ──

class KEISHADAI_PT_project(Panel):
    bl_label = "Project"
    bl_idname = "KEISHADAI_PT_project"
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = "Keishadai"

    def draw_header(self, context):
        self.layout.label(text="", icon='FILE_FOLDER')

    def draw(self, context):
        layout = self.layout
        props = context.scene.keishad

        # Bridge auto-detect indicator
        bridge = read_bridge()
        bridge_dir = bridge.get("projectDir", "")
        status = layout.row()
        if bridge_dir and os.path.isdir(bridge_dir):
            status.label(text=f"Auto-detected: {os.path.basename(bridge_dir)}", icon='LINKED')
        else:
            status.label(text="No project open in Keishadai", icon='UNLINKED')

        # Workflow hint
        hint = layout.box()
        hint.scale_y = 0.85
        hcol = hint.column(align=True)
        hcol.label(text="Project auto-detects from the app.", icon='INFO')
        hcol.label(text="Override below if you want a different one.")

        layout.label(text="Project root (folder with project.json):")
        layout.prop(props, "project_dir", text="")

        if not props.project_dir:
            return

        sb = get_storyboard(props)
        if not sb:
            err = layout.box()
            err.label(text="Not a Keishadai project", icon='ERROR')
            err.label(text="Path must contain storyboard/storyboard.json")
            return

        layout.prop(props, "chapter_id", text="Chapter")
        layout.prop(props, "page_id", text="Page")

        ci, pi = _resolved_indices(props)
        if ci is None or pi is None:
            layout.label(text="Pick a chapter and page above.", icon='INFO')
            return

        _, pd = get_page_data(props)
        if pd:
            fmt = pd.get("format", {})
            frames = pd.get("frames", [])
            box = layout.box()
            col = box.column(align=True)
            col.scale_y = 0.85
            col.label(text=f"Format: {fmt.get('name', '?')}", icon='IMAGE_DATA')
            col.label(text=f"Size: {fmt.get('width', '?')} x {fmt.get('height', '?')}")
            col.label(text=f"Cases: {len(frames)}")
            col.label(text=f"Order: {fmt.get('readingOrder', '?').upper()}")
        else:
            layout.label(text="Page file not found on disk", icon='ERROR')


class KEISHADAI_PT_cases(Panel):
    bl_label = "Cases"
    bl_idname = "KEISHADAI_PT_cases"
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = "Keishadai"

    def draw_header(self, context):
        self.layout.label(text="", icon='IMGDISPLAY')

    def draw(self, context):
        layout = self.layout
        props = context.scene.keishad
        _, pd = get_page_data(props)
        if not pd:
            layout.label(text="Pick a chapter and page first", icon='INFO')
            return

        frames = pd.get("frames", [])
        if not frames:
            layout.label(text="No cases on this page", icon='INFO')
            return

        fmt = pd.get("format", {})
        rtl = fmt.get("readingOrder", "ltr") == "rtl"
        order = compute_reading_order(frames, rtl)
        pairs = sorted([(order[i], i) for i in range(len(frames))], key=lambda p: p[0])

        page_file = get_page_file(props)
        pg_num = page_number_from_file(page_file)

        cam = context.scene.camera
        active_reading = -1
        active_page = ""
        if cam and "keishadai_reading_num" in cam:
            active_reading = int(cam.get("keishadai_reading_num", -1))
            active_page = cam.get("keishadai_page_file") or ""

        col = layout.column(align=True)
        for reading_num, arr_idx in pairs:
            f = frames[arr_idx]
            v = f.get("vertices", [])
            if len(v) < 3:
                continue
            x0, y0, x1, y1 = frame_bbox(v)
            w, h = int(x1 - x0), int(y1 - y0)
            n_layers = len(f.get("layers", []))
            has_preview = _find_case_preview(props, page_file, pg_num, reading_num, f) is not None
            preview_mark = " ●" if has_preview else ""
            label = f"Case {reading_num}{preview_mark}   {w}×{h}   {n_layers} layers"
            is_active = (reading_num == active_reading and active_page == page_file)
            icon = 'RESTRICT_RENDER_OFF' if is_active else 'CAMERA_DATA'
            op = col.operator("keishadai.activate_case", text=label, icon=icon)
            op.reading_num = reading_num

        layout.label(text=f"Reading order: {fmt.get('readingOrder', '?').upper()}   ● = has preview", icon='SORTALPHA')

        layout.separator()
        prev_box = layout.box()
        prev_box.label(text="Camera Previews", icon='IMAGE_BACKGROUND')
        row = prev_box.row(align=True)
        row.operator("keishadai.refresh_case_previews", icon='FILE_REFRESH')
        row.operator("keishadai.toggle_case_previews", icon='HIDE_OFF')
        prev_box.operator("keishadai.clear_case_previews", icon='X')
        hint = prev_box.column(align=True)
        hint.scale_y = 0.8
        hint.label(text="Visible only in camera view (Numpad 0)")

        send_box = layout.box()
        send_box.label(text="Send Back", icon='EXPORT')
        send_box.operator("keishadai.send_view", icon='RENDER_STILL')
        send_hint = send_box.column(align=True)
        send_hint.scale_y = 0.8
        send_hint.label(text="Captures cel + lines + bg + 3D")
        send_hint.label(text="as a 'Blender View' layer")


class KEISHADAI_PT_cameras(Panel):
    bl_label = "Cameras"
    bl_idname = "KEISHADAI_PT_cameras"
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = "Keishadai"

    def draw_header(self, context):
        self.layout.label(text="", icon='CAMERA_DATA')

    def draw(self, context):
        layout = self.layout
        props = context.scene.keishad

        layout.prop(props, "camera_focal")
        layout.operator("keishadai.setup_cameras", icon='ADD')

        layout.separator()

        cam = context.scene.camera
        if cam and "keishadai_frame_w" in cam:
            box = layout.box()
            col = box.column(align=True)
            col.scale_y = 0.85
            col.label(text=f"Active: {cam.name}", icon='RESTRICT_RENDER_OFF')
            col.label(text=f"Frame: {cam['keishadai_frame_w']}×{cam['keishadai_frame_h']}")
            col.label(text=f"Aspect: {cam.get('keishadai_aspect', '?')}")
            rn = cam.get("keishadai_reading_num") or cam.get("keishadai_case_num")
            if rn is not None:
                col.label(text=f"Reading: Case {int(rn)}")
        else:
            layout.label(text="No case camera active", icon='INFO')

        layout.operator("keishadai.set_active_camera", icon='CAMERA_DATA')

        layout.separator()
        layout.prop(props, "render_resolution")
        layout.operator("keishadai.render_case", icon='RENDER_STILL')


class KEISHADAI_PT_draft(Panel):
    bl_label = "Draft Shader"
    bl_idname = "KEISHADAI_PT_draft"
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = "Keishadai"

    def draw_header(self, context):
        props = context.scene.keishad
        icon = 'SHADING_RENDERED' if props.draft_enabled else 'SHADING_SOLID'
        self.layout.label(text="", icon=icon)

    def draw(self, context):
        layout = self.layout
        props = context.scene.keishad

        col = layout.column(align=True)
        col.prop(props, "draft_tone_count")
        col.prop(props, "draft_shadow_strength")
        col.prop(props, "draft_line_thickness")

        row = layout.row(align=True)
        row.prop(props, "draft_base_color", text="Base")
        row.prop(props, "draft_line_color", text="Line")

        layout.separator()
        if props.draft_enabled:
            row = layout.row(align=True)
            row.operator("keishadai.refresh_draft", icon='FILE_REFRESH')
            row.operator("keishadai.disable_draft", icon='X')
            box = layout.box()
            box.scale_y = 0.85
            box.label(text="Draft active — switch viewport to", icon='INFO')
            box.label(text="Material/Rendered shading to see lines.")
        else:
            layout.operator("keishadai.enable_draft", icon='SHADING_RENDERED')

        layout.separator()
        layout.operator("keishadai.render_draft", icon='RENDER_STILL')


class KEISHADAI_PT_posing(Panel):
    bl_label = "Pose Reference"
    bl_idname = "KEISHADAI_PT_posing"
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = "Keishadai"

    def draw_header(self, context):
        self.layout.label(text="", icon='ARMATURE_DATA')

    def draw(self, context):
        layout = self.layout
        props = context.scene.keishad

        col = layout.column(align=True)
        col.prop(props, "mannequin_height")
        col.prop(props, "mannequin_gender")
        layout.operator("keishadai.spawn_mannequin", icon='OUTLINER_OB_ARMATURE')

        layout.separator()
        layout.prop(props, "pose_transparent")
        layout.operator("keishadai.render_pose", icon='RENDER_RESULT')

        layout.separator()
        box = layout.box()
        box.label(text="Recommended Addons:", icon='INFO')
        col = box.column(align=True)
        col.scale_y = 0.8
        col.label(text="MB-Lab  (parametric humans)")
        col.label(text="HumanGenerator3D  (rigged figures)")
        col.label(text="b3d_ControlNet_OpenPose  (pose maps)")


# ── Registration ──

classes = (
    KeishadaiProperties,
    KEISHADAI_OT_setup_cameras,
    KEISHADAI_OT_render_case,
    KEISHADAI_OT_spawn_mannequin,
    KEISHADAI_OT_render_pose,
    KEISHADAI_OT_enable_draft,
    KEISHADAI_OT_refresh_draft,
    KEISHADAI_OT_disable_draft,
    KEISHADAI_OT_render_draft,
    KEISHADAI_OT_send_view,
    KEISHADAI_OT_refresh_case_previews,
    KEISHADAI_OT_toggle_case_previews,
    KEISHADAI_OT_clear_case_previews,
    KEISHADAI_OT_activate_case,
    KEISHADAI_OT_set_active_camera,
    KEISHADAI_PT_project,
    KEISHADAI_PT_cases,
    KEISHADAI_PT_cameras,
    KEISHADAI_PT_draft,
    KEISHADAI_PT_posing,
)


def register():
    for cls in classes:
        bpy.utils.register_class(cls)
    bpy.types.Scene.keishadai = bpy.props.PointerProperty(type=KeishadaiProperties)
    if not bpy.app.timers.is_registered(_autodetect_bridge):
        bpy.app.timers.register(_autodetect_bridge, first_interval=1.0, persistent=True)


def unregister():
    if bpy.app.timers.is_registered(_autodetect_bridge):
        bpy.app.timers.unregister(_autodetect_bridge)
    for cls in reversed(classes):
        bpy.utils.unregister_class(cls)
    del bpy.types.Scene.keishad


if __name__ == "__main__":
    register()
