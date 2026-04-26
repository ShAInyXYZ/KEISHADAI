"""
Keishadai Krita Bridge Plugin
Each case = its own Krita document with the exact frame aspect ratio.
Click a case to open/switch to it. Sync exports the active doc back to the project.
"""

from krita import Krita, Extension, DockWidget, DockWidgetFactory, DockWidgetFactoryBase
from PyQt5.QtWidgets import (
    QWidget, QVBoxLayout, QHBoxLayout, QPushButton, QLabel,
    QFileDialog, QListWidget, QComboBox, QGroupBox,
    QMessageBox, QProgressBar, QSizePolicy
)
from PyQt5.QtCore import Qt, QTimer
from PyQt5.QtGui import QImage
import json
import os
import time

BRIDGE_FILE = os.path.expanduser("~/.keishadai/bridge.json")

SS = """
* { font-family: 'Inter','Segoe UI',system-ui,sans-serif; font-size: 11px; }
QWidget#root { background: #111118; }
QGroupBox {
    background: #18181f; border: 1px solid rgba(255,255,255,0.06);
    border-radius: 8px; margin-top: 16px; padding: 14px 10px 10px 10px;
    font-size: 9px; font-weight: 700; text-transform: uppercase;
    letter-spacing: 0.8px; color: #556;
}
QGroupBox::title { subcontrol-origin: margin; left: 12px; padding: 0 4px; color: #667; }
QPushButton {
    background: #1e1e28; border: 1px solid rgba(255,255,255,0.06);
    border-radius: 6px; padding: 8px 12px; color: #ccccd8; font-weight: 500;
}
QPushButton:hover { background: #262633; border-color: rgba(255,255,255,0.12); }
QPushButton#accent {
    background: rgba(78,168,255,0.10); border: 1px solid rgba(78,168,255,0.35);
    color: #4ea8ff; font-weight: 700;
}
QPushButton#accent:hover { background: rgba(78,168,255,0.18); }
QPushButton#sync {
    background: rgba(34,204,102,0.08); border: 1px solid rgba(34,204,102,0.30);
    color: #22cc66; font-weight: 700;
}
QPushButton#sync:hover { background: rgba(34,204,102,0.16); }
QComboBox {
    background: #1e1e28; border: 1px solid rgba(255,255,255,0.06);
    border-radius: 6px; padding: 6px 10px; color: #ccccd8;
}
QComboBox::drop-down { border: none; width: 18px; }
QComboBox::down-arrow {
    image: none; border-left: 4px solid transparent;
    border-right: 4px solid transparent; border-top: 5px solid #556; margin-right: 6px;
}
QComboBox QAbstractItemView {
    background: #18181f; border: 1px solid rgba(255,255,255,0.08);
    border-radius: 6px; color: #ccccd8; selection-background-color: rgba(78,168,255,0.15);
    outline: none; padding: 4px;
}
QListWidget {
    background: #111118; border: 1px solid rgba(255,255,255,0.04);
    border-radius: 6px; padding: 3px; outline: none;
}
QListWidget::item {
    background: #18181f; border: 1px solid transparent; border-radius: 5px;
    padding: 8px 10px; margin: 2px 0; color: #b0b0be; font-size: 11px;
}
QListWidget::item:selected {
    background: rgba(78,168,255,0.12); border: 1px solid rgba(78,168,255,0.30); color: #e0e0e8;
}
QListWidget::item:hover { background: #1c1c26; }
QProgressBar { background: #111118; border: none; border-radius: 2px; max-height: 3px; }
QProgressBar::chunk { background: #4ea8ff; border-radius: 2px; }
QLabel { color: #999aaa; }
QLabel#title { font-size: 13px; font-weight: 800; color: #4ea8ff; letter-spacing: 1.5px; }
QLabel#sub { color: #445; font-size: 9px; letter-spacing: 0.5px; }
QLabel#info {
    background: #15151c; border: 1px solid rgba(255,255,255,0.04);
    border-radius: 5px; padding: 6px 10px; color: #778; font-size: 10px;
}
QLabel#connected {
    background: rgba(34,204,102,0.08); border: 1px solid rgba(34,204,102,0.20);
    border-radius: 5px; padding: 5px 10px; color: #22cc66; font-size: 10px; font-weight: 600;
}
QLabel#disconnected {
    background: rgba(255,68,102,0.06); border: 1px solid rgba(255,68,102,0.15);
    border-radius: 5px; padding: 5px 10px; color: #ff4466; font-size: 10px;
}
"""


class KeishadaiBridgeDock(DockWidget):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("Keishadai")
        self.project_dir = ""
        self.storyboard_data = None
        self.current_page_data = None
        self.current_page_file = ""
        self.case_docs = {}  # { case_index: document_name }

        root = QWidget()
        root.setObjectName("root")
        root.setStyleSheet(SS)
        layout = QVBoxLayout()
        layout.setContentsMargins(10, 12, 10, 10)
        layout.setSpacing(6)

        # Header
        title = QLabel("KEISHADAI")
        title.setObjectName("title")
        title.setAlignment(Qt.AlignCenter)
        layout.addWidget(title)
        sub = QLabel("KRITA BRIDGE")
        sub.setObjectName("sub")
        sub.setAlignment(Qt.AlignCenter)
        layout.addWidget(sub)
        layout.addSpacing(4)

        # Connection
        self.conn_label = QLabel("Not connected")
        self.conn_label.setObjectName("disconnected")
        self.conn_label.setAlignment(Qt.AlignCenter)
        layout.addWidget(self.conn_label)

        btn_browse = QPushButton("Browse Manually...")
        btn_browse.clicked.connect(self.browse_project)
        layout.addWidget(btn_browse)

        # Navigation
        nav_box = QGroupBox("Navigation")
        nav_layout = QVBoxLayout()
        nav_layout.setSpacing(5)
        r1 = QHBoxLayout()
        lbl1 = QLabel("Ch")
        lbl1.setFixedWidth(22)
        r1.addWidget(lbl1)
        self.chapter_combo = QComboBox()
        self.chapter_combo.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Fixed)
        self.chapter_combo.currentIndexChanged.connect(self.on_chapter_changed)
        r1.addWidget(self.chapter_combo)
        nav_layout.addLayout(r1)
        r2 = QHBoxLayout()
        lbl2 = QLabel("Pg")
        lbl2.setFixedWidth(22)
        r2.addWidget(lbl2)
        self.page_combo = QComboBox()
        self.page_combo.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Fixed)
        self.page_combo.currentIndexChanged.connect(self.on_page_changed)
        r2.addWidget(self.page_combo)
        nav_layout.addLayout(r2)
        self.page_info = QLabel("")
        self.page_info.setObjectName("info")
        self.page_info.setAlignment(Qt.AlignCenter)
        nav_layout.addWidget(self.page_info)
        nav_box.setLayout(nav_layout)
        layout.addWidget(nav_box)

        # Cases — click to open
        frame_box = QGroupBox("Cases  (click to open)")
        frame_layout = QVBoxLayout()
        self.frame_list = QListWidget()
        self.frame_list.setMinimumHeight(80)
        self.frame_list.setMaximumHeight(200)
        self.frame_list.itemDoubleClicked.connect(self.on_case_open)
        frame_layout.addWidget(self.frame_list)
        frame_box.setLayout(frame_layout)
        layout.addWidget(frame_box)

        # Actions
        action_box = QGroupBox("Actions")
        action_layout = QVBoxLayout()
        action_layout.setSpacing(5)

        btn_open = QPushButton("Open Selected Case")
        btn_open.setObjectName("accent")
        btn_open.clicked.connect(self.open_selected_case)
        action_layout.addWidget(btn_open)

        row = QHBoxLayout()
        row.setSpacing(5)
        btn_sync = QPushButton("Sync Active")
        btn_sync.setObjectName("sync")
        btn_sync.setToolTip("Export the active case document back to the project")
        btn_sync.clicked.connect(self.sync_active_case)
        row.addWidget(btn_sync)
        btn_sync_all = QPushButton("Sync All")
        btn_sync_all.setToolTip("Export all open case documents to the project")
        btn_sync_all.clicked.connect(self.sync_all_cases)
        row.addWidget(btn_sync_all)
        action_layout.addLayout(row)

        btn_import = QPushButton("Import Layers into Active")
        btn_import.setToolTip("Pull existing project layers into the active case document")
        btn_import.clicked.connect(self.import_into_active)
        action_layout.addWidget(btn_import)

        self.progress = QProgressBar()
        self.progress.setVisible(False)
        self.progress.setTextVisible(False)
        self.progress.setFixedHeight(3)
        action_layout.addWidget(self.progress)

        action_box.setLayout(action_layout)
        layout.addWidget(action_box)

        # Status
        self.status_label = QLabel("Ready")
        self.status_label.setObjectName("info")
        self.status_label.setAlignment(Qt.AlignCenter)
        layout.addWidget(self.status_label)

        layout.addStretch()
        root.setLayout(layout)
        self.setWidget(root)

        # Auto-detect
        self.poll_timer = QTimer()
        self.poll_timer.timeout.connect(self.poll_bridge)
        self.poll_timer.start(3000)
        QTimer.singleShot(500, self.poll_bridge)

    def canvasChanged(self, canvas):
        pass

    # ── Auto-detect ──

    def poll_bridge(self):
        if not os.path.exists(BRIDGE_FILE):
            return
        try:
            with open(BRIDGE_FILE, "r") as f:
                data = json.load(f)
            new_dir = data.get("projectDir", "")
            if new_dir and new_dir != self.project_dir and os.path.isdir(new_dir):
                if os.path.exists(os.path.join(new_dir, "storyboard", "storyboard.json")):
                    self.project_dir = new_dir
                    self._set_connected(os.path.basename(new_dir))
                    self.load_storyboard()
        except Exception:
            pass

    def _set_connected(self, name):
        self.conn_label.setText(f"Connected: {name}")
        self.conn_label.setObjectName("connected")
        self.conn_label.setStyleSheet(SS)

    def browse_project(self):
        p = QFileDialog.getExistingDirectory(self, "Select Keishadai Project")
        if not p:
            return
        if not os.path.exists(os.path.join(p, "storyboard", "storyboard.json")):
            QMessageBox.warning(self, "Not a project", "No storyboard found.")
            return
        self.project_dir = p
        self._set_connected(os.path.basename(p))
        self.load_storyboard()

    # ── Data ──

    def load_storyboard(self):
        with open(os.path.join(self.project_dir, "storyboard", "storyboard.json"), "r") as f:
            self.storyboard_data = json.load(f)
        self.chapter_combo.blockSignals(True)
        self.chapter_combo.clear()
        for i, ch in enumerate(self.storyboard_data.get("chapters", [])):
            self.chapter_combo.addItem(ch.get("label", f"Chapter {i+1}"))
        self.chapter_combo.blockSignals(False)
        if self.chapter_combo.count() > 0:
            self.chapter_combo.setCurrentIndex(0)
            self.on_chapter_changed(0)
        self.status_label.setText("Project loaded")

    def on_chapter_changed(self, idx):
        if not self.storyboard_data or idx < 0:
            return
        chs = self.storyboard_data.get("chapters", [])
        if idx >= len(chs):
            return
        self.page_combo.blockSignals(True)
        self.page_combo.clear()
        for i in range(len(chs[idx].get("pages", []))):
            self.page_combo.addItem(f"Page {i+1}")
        self.page_combo.blockSignals(False)
        if self.page_combo.count() > 0:
            self.page_combo.setCurrentIndex(0)
            self.on_page_changed(0)

    def on_page_changed(self, idx):
        if not self.storyboard_data or idx < 0:
            return
        ci = self.chapter_combo.currentIndex()
        chs = self.storyboard_data.get("chapters", [])
        if ci < 0 or ci >= len(chs):
            return
        pages = chs[ci].get("pages", [])
        if idx >= len(pages):
            return
        pf = pages[idx].get("file", "")
        pp = os.path.join(self.project_dir, "storyboard", "pages", pf)
        if os.path.exists(pp):
            with open(pp, "r") as f:
                self.current_page_data = json.load(f)
            self.current_page_file = pf
            fmt = self.current_page_data.get("format", {})
            n = len(self.current_page_data.get("frames", []))
            self.page_info.setText(f"{fmt.get('name','')}  |  {fmt.get('width')}x{fmt.get('height')}  |  {n} cases")
        else:
            self.current_page_data = None
            self.page_info.setText("")
        self.case_docs = {}
        self.update_frame_list()

    def update_frame_list(self):
        self.frame_list.clear()
        self._sorted_indices = []
        if not self.current_page_data:
            return
        frames = self.current_page_data.get("frames", [])
        fmt = self.current_page_data.get("format", {})
        rtl = fmt.get("readingOrder", "ltr") == "rtl"
        order = self._reading_order(frames, rtl)

        # Build sorted list: [(reading_num, array_idx), ...]
        pairs = [(order[i], i) for i in range(len(frames))]
        pairs.sort(key=lambda p: p[0])

        for reading_num, arr_idx in pairs:
            f = frames[arr_idx]
            v = f.get("vertices", [])
            if len(v) < 3:
                continue
            b = self._bbox(v)
            w, h = int(b[2]-b[0]), int(b[3]-b[1])
            nl = len(f.get("layers", []))
            self.frame_list.addItem(f"Case {reading_num}    {w} x {h}    {nl} layers")
            self._sorted_indices.append(arr_idx)

    def _bbox(self, v):
        xs = [p["x"] for p in v]
        ys = [p["y"] for p in v]
        return (min(xs), min(ys), max(xs), max(ys))

    def _reading_order(self, frames, rtl=False):
        """Compute reading order matching the app's computeReadingOrder.
        Returns a list where result[array_index] = reading_order_number (1-based)."""
        if not frames:
            return []
        bboxes = []
        for f in frames:
            v = f.get("vertices", [])
            if len(v) < 3:
                bboxes.append({"minX": 0, "minY": 0, "maxX": 0, "maxY": 0, "cx": 0, "cy": 0})
                continue
            b = self._bbox(v)
            bboxes.append({
                "minX": b[0], "minY": b[1], "maxX": b[2], "maxY": b[3],
                "cx": (b[0]+b[2])/2, "cy": (b[1]+b[3])/2,
            })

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
        num = 1
        for row in rows:
            for idx in row:
                order[idx] = num
                num += 1
        return order

    def _case_doc_name(self, reading_num, w, h):
        pid = self.current_page_file.replace(".json", "")
        return f"{pid}_Case{reading_num}_{w}x{h}"

    # ── Open case as its own document ──

    def on_case_open(self, item):
        list_idx = self.frame_list.row(item)
        self._open_case_by_list_idx(list_idx)

    def open_selected_case(self):
        list_idx = self.frame_list.currentRow()
        if list_idx < 0:
            self.status_label.setText("Select a case first")
            return
        self._open_case_by_list_idx(list_idx)

    def _open_case_by_list_idx(self, list_idx):
        if not self.current_page_data or not hasattr(self, '_sorted_indices'):
            return
        if list_idx >= len(self._sorted_indices):
            return
        arr_idx = self._sorted_indices[list_idx]
        reading_num = list_idx + 1
        self._open_case(arr_idx, reading_num)

    def _open_case(self, arr_idx, reading_num):
        if not self.current_page_data:
            return
        frames = self.current_page_data.get("frames", [])
        if arr_idx >= len(frames):
            return
        f = frames[arr_idx]
        b = self._bbox(f.get("vertices", []))
        w, h = int(b[2]-b[0]), int(b[3]-b[1])
        doc_name = self._case_doc_name(reading_num, w, h)

        # Check if already open
        for d in Krita.instance().documents():
            if d.name() == doc_name:
                Krita.instance().activeWindow().showView(
                    next((v for v in Krita.instance().activeWindow().views() if v.document() == d), None)
                    or Krita.instance().activeWindow().addView(d)
                )
                self.status_label.setText(f"Switched to Case {reading_num}")
                return

        # Create new document with exact case dimensions
        doc = Krita.instance().createDocument(w, h, doc_name, "RGBA", "U8", "", 300.0)

        # Remove default Background layer
        root_tmp = doc.rootNode()
        for node in root_tmp.childNodes():
            if node.name().lower() == "background":
                node.remove()
                break

        # Store mapping: doc_name -> { page_file, frame_id, reading_num }
        self.case_docs[doc_name] = {
            "page_file": self.current_page_file,
            "frame_id": f.get("id", 0),
            "reading_num": reading_num,
        }

        # Import existing image layers from the project
        root = doc.rootNode()
        imported = 0
        for l in f.get("layers", []):
            if l.get("type") not in ("image", "generated"):
                continue
            fp = l.get("file", "")
            if not fp:
                continue
            full = os.path.join(self.project_dir, fp)
            if not os.path.exists(full):
                continue
            img = QImage(full)
            if img.isNull():
                continue
            # Scale to fit case dimensions (cover)
            scaled = img.scaled(w, h, Qt.KeepAspectRatioByExpanding, Qt.SmoothTransformation)
            # Center crop
            cx = (scaled.width() - w) // 2
            cy = (scaled.height() - h) // 2
            cropped = scaled.copy(cx, cy, w, h)

            paint = doc.createNode(l.get("name", "Imported"), "paintlayer")
            rgba = cropped.convertToFormat(QImage.Format_ARGB32)
            paint.setPixelData(rgba.bits().asstring(rgba.byteCount()), 0, 0, w, h)
            paint.setOpacity(int(l.get("opacity", 1) * 255))
            root.addChildNode(paint, None)
            imported += 1

        # If nothing imported, add blank Draft layer
        if imported == 0:
            root.addChildNode(doc.createNode("Draft", "paintlayer"), None)

        Krita.instance().activeWindow().addView(doc)
        doc.refreshProjection()
        self.status_label.setText(f"Opened Case {reading_num} ({w}x{h})")

    # ── Sync ──

    def sync_active_case(self):
        doc = Krita.instance().activeDocument()
        if not doc:
            self.status_label.setText("No active document")
            return
        if not self._sync_doc(doc):
            self.status_label.setText("Active doc is not a Keishadai case")

    def sync_all_cases(self):
        synced = 0
        for d in Krita.instance().documents():
            if self._sync_doc(d):
                synced += 1
        self.status_label.setText(f"Synced {synced} cases")

    def _sync_doc(self, doc):
        """Export each visible layer individually to the project. Returns True on success."""
        if not self.project_dir or not self.current_page_data:
            return False

        meta = self.case_docs.get(doc.name())
        if not meta:
            return False
        page_file = meta["page_file"]
        frame_id = meta["frame_id"]

        if page_file != self.current_page_file:
            return False

        frame_data = None
        for f in self.current_page_data.get("frames", []):
            if f.get("id") == frame_id:
                frame_data = f
                break
        if not frame_data:
            return False

        w = doc.width()
        h = doc.height()
        pid = self.current_page_file.replace(".json", "")
        reading_num = meta["reading_num"]
        # Extract page number from pid (e.g. "ch1-pg2" -> "pg2")
        import re as _re
        pg_match = _re.search(r'pg(\d+)', pid)
        pg_num = pg_match.group(1) if pg_match else "1"
        seq_dir = f"pg{pg_num}-s{reading_num}"
        ad = os.path.join(self.project_dir, "storyboard", "assets", pid, seq_dir)
        os.makedirs(ad, exist_ok=True)

        root = doc.rootNode()
        layers = frame_data.get("layers", [])
        synced_layers = []

        # Export each paint layer (bottom to top = array order), skip Background
        for node in root.childNodes():
            if node.type() != "paintlayer":
                continue
            if not node.visible():
                continue
            if node.name().lower() == "background":
                continue

            safe_name = node.name().replace("/", "_").replace(" ", "_")
            filename = f"{safe_name}.png"
            file_path = os.path.join(ad, filename)
            rel_path = f"storyboard/assets/{pid}/{seq_dir}/{filename}"

            # Export this layer's pixels
            img = node.projectionPixelData(0, 0, w, h)
            qimg = QImage(img, w, h, QImage.Format_ARGB32)
            qimg.save(file_path, "PNG")

            # Find or create layer entry in page JSON
            existing = next((l for l in layers if l.get("name") == node.name()), None)
            if not existing:
                existing = {
                    "id": int(time.time() * 1000 + hash(node.name()) % 1000),
                    "name": node.name(),
                    "type": "image",
                    "opacity": node.opacity() / 255,
                    "visible": True,
                    "locked": False,
                    "blendMode": "normal",
                }
                layers.append(existing)
            existing["file"] = rel_path
            existing["opacity"] = node.opacity() / 255
            synced_layers.append({"name": node.name(), "file": rel_path})

        frame_data["layers"] = layers

        # Save page JSON
        with open(os.path.join(self.project_dir, "storyboard", "pages", self.current_page_file), "w") as fp:
            json.dump(self.current_page_data, fp, indent=2)

        # Notify app — send all layers in one sync event
        try:
            bridge_data = {}
            if os.path.exists(BRIDGE_FILE):
                with open(BRIDGE_FILE, "r") as bf:
                    bridge_data = json.load(bf)
            bridge_data["sync"] = {
                "frameId": frame_id,
                "layers": synced_layers,
                "syncedAt": time.strftime("%Y-%m-%dT%H:%M:%S"),
            }
            with open(BRIDGE_FILE, "w") as bf:
                json.dump(bridge_data, bf)
        except Exception:
            pass

        n = len(synced_layers)
        self.status_label.setText(f"Synced {n} layer{'s' if n != 1 else ''} (frame {frame_id})")
        return True

    # ── Import ──

    def import_into_active(self):
        doc = Krita.instance().activeDocument()
        if not doc or not self.current_page_data:
            self.status_label.setText("No active case document")
            return

        meta = self.case_docs.get(doc.name())
        if not meta:
            self.status_label.setText("Active doc is not a Keishadai case")
            return

        frame_id = meta["frame_id"]
        frame_data = next((f for f in self.current_page_data.get("frames", []) if f.get("id") == frame_id), None)
        if not frame_data:
            self.status_label.setText("Frame not found in page data")
            return

        w, h = doc.width(), doc.height()
        root = doc.rootNode()
        imported = 0

        for l in frame_data.get("layers", []):
            if l.get("type") not in ("image", "generated"):
                continue
            fp = l.get("file", "")
            if not fp:
                continue
            full = os.path.join(self.project_dir, fp)
            if not os.path.exists(full):
                continue
            ln = l.get("name", "Imported")
            if any(c.name() == ln for c in root.childNodes()):
                continue
            img = QImage(full)
            if img.isNull():
                continue
            scaled = img.scaled(w, h, Qt.KeepAspectRatioByExpanding, Qt.SmoothTransformation)
            cx = (scaled.width() - w) // 2
            cy = (scaled.height() - h) // 2
            cropped = scaled.copy(cx, cy, w, h)
            paint = doc.createNode(ln, "paintlayer")
            rgba = cropped.convertToFormat(QImage.Format_ARGB32)
            paint.setPixelData(rgba.bits().asstring(rgba.byteCount()), 0, 0, w, h)
            paint.setOpacity(int(l.get("opacity", 1) * 255))
            root.addChildNode(paint, None)
            imported += 1

        doc.refreshProjection()
        self.status_label.setText(f"Imported {imported} layers")


class KeishadaiBridgeExtension(Extension):
    def __init__(self, parent):
        super().__init__(parent)
    def setup(self):
        pass
    def createActions(self, window):
        pass


app = Krita.instance()
ext = KeishadaiBridgeExtension(app)
app.addExtension(ext)
app.addDockWidgetFactory(
    DockWidgetFactory("krita_bridge", DockWidgetFactoryBase.DockRight, KeishadaiBridgeDock)
)
