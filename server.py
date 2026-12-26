#!/usr/bin/env python3
"""
DomDeck — Local 1920x1080 HTML PPT Visual Editor Backend
Zero third-party dependencies (Python 3.11+ standard library only).
"""

import argparse
import base64
import hashlib
import html as html_lib
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.parse
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "web"
CONFIG_PATH = BASE_DIR / "config.json"

# Ensure common web/font MIME types are registered on Windows
mimetypes.add_type("font/ttf", ".ttf")
mimetypes.add_type("font/otf", ".otf")
mimetypes.add_type("font/woff", ".woff")
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")


WINDOWS_RESERVED_NAMES = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


BUILTIN_DEMO_DIR = BASE_DIR / "samples" / "domdeck-demo"
BUILTIN_FONTS_DIR = BASE_DIR / "assets" / "fonts"
MAX_JSON_BODY_BYTES = 15 * 1024 * 1024  # 15 MB
ALLOWED_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
READONLY_MODE = os.environ.get("DOMDECK_READONLY", "").strip().lower() in ("1", "true", "yes", "on")
READONLY_MSG = "当前为在线只读体验模式，不支持修改服务器文件。如需保存与 4K 导出，请在本地运行 DomDeck。"


def resolve_cfg_path(raw: str) -> Path | None:
    if not raw or not str(raw).strip():
        return None
    p = Path(str(raw).strip())
    if not p.is_absolute():
        p = BASE_DIR / p
    try:
        return p.resolve()
    except Exception:
        return None


def make_project_id(path_like) -> str:
    norm = os.path.normcase(str(Path(path_like).resolve()))
    return "p_" + hashlib.sha1(norm.encode("utf-8")).hexdigest()[:12]


class AppState:
    def __init__(self):
        self.config_lock = threading.Lock()
        self.config = self._load_config()
        self.deck_dir: Path | None = None
        self.drafts: dict[str, str] = {}  # Deck-level in-memory unsaved drafts {slide_name: html}
        self.drafts_lock = threading.Lock()

        last_dir = resolve_cfg_path(self.config.get("last_deck_dir", ""))
        if last_dir and last_dir.is_dir():
            self.deck_dir = last_dir

        # Normalize, resolve relative paths, and deduplicate recent_projects by canonical project ID
        raw_list = self.config.get("recent_projects", [])
        if not isinstance(raw_list, list):
            raw_list = []
        deduped = []
        seen_ids = set()
        for rec in raw_list:
            if not isinstance(rec, dict):
                continue
            rp = resolve_cfg_path(rec.get("path", ""))
            if not rp:
                continue
            pid = make_project_id(rp)
            if pid in seen_ids:
                continue
            seen_ids.add(pid)
            item = dict(rec)
            item["id"] = pid
            item["path"] = str(rp)
            deduped.append(item)
        self.config["recent_projects"] = deduped

        # Ensure built-in official demo deck is always provisioned out-of-the-box on any machine/deployment
        if BUILTIN_DEMO_DIR.is_dir():
            demo_resolved = BUILTIN_DEMO_DIR.resolve()
            demo_pid = make_project_id(demo_resolved)
            has_valid_project = any(Path(p["path"]).is_dir() for p in deduped)
            if demo_pid not in seen_ids and not has_valid_project:
                deduped.insert(0, {
                    "id": demo_pid,
                    "path": str(demo_resolved),
                    "name": "DomDeck 官方示例",
                    "pinned": True,
                    "builtin": True,
                    "lastOpened": now_iso(),
                })
                seen_ids.add(demo_pid)
            if not self.deck_dir:
                self.deck_dir = demo_resolved

        if not self.config["recent_projects"] and self.deck_dir:
            self.upsert_project(self.deck_dir, save=False)

    def _load_config(self) -> dict:
        if CONFIG_PATH.exists():
            try:
                return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
            except Exception:
                pass
        return {
            "port": 8765,
            "fonts_dir": "",
            "last_deck_dir": "",
            "default_projects_parent": "",
            "recent_projects": [],
        }

    def save_config(self):
        with self.config_lock:
            if self.deck_dir:
                self.config["last_deck_dir"] = str(self.deck_dir)
            payload = json.dumps(self.config, ensure_ascii=False, indent=2)
            fd, tmp_name = tempfile.mkstemp(dir=CONFIG_PATH.parent, prefix=".cfg_", suffix=".tmp")
            tmp = Path(tmp_name)
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    f.write(payload)
                tmp.replace(CONFIG_PATH)
            except Exception:
                if tmp.exists():
                    tmp.unlink(missing_ok=True)
                raise

    def upsert_project(self, deck_dir: Path, name: str | None = None, save: bool = True) -> dict:
        resolved = Path(deck_dir).resolve()
        pid = make_project_id(resolved)
        with self.config_lock:
            projects = self.config.setdefault("recent_projects", [])
            existing = next((p for p in projects if p.get("id") == pid), None)
            if existing:
                existing["path"] = str(resolved)
                if name and name.strip():
                    existing["name"] = name.strip()
                existing["lastOpened"] = now_iso()
                rec = existing
            else:
                rec = {
                    "id": pid,
                    "path": str(resolved),
                    "name": (name.strip() if name and name.strip() else resolved.name or str(resolved)),
                    "pinned": False,
                    "lastOpened": now_iso(),
                }
                projects.insert(0, rec)
        if save:
            self.save_config()
        return rec

    def find_project_by_id(self, pid: str) -> dict | None:
        with self.config_lock:
            for p in self.config.get("recent_projects", []):
                if p.get("id") == pid:
                    return dict(p)
        return None

    @property
    def fonts_dir(self) -> Path | None:
        if BUILTIN_FONTS_DIR.is_dir():
            return BUILTIN_FONTS_DIR.resolve()
        p = resolve_cfg_path(self.config.get("fonts_dir", ""))
        if p and p.is_dir():
            return p
        return None


STATE = AppState()


def inspect_project_dir(deck_dir: Path) -> dict:
    """Strictly inspect direct 1-level .html files only (subdirectories with .html are NOT counted!)."""
    if not deck_dir.is_dir():
        return {
            "exists": False,
            "slideCount": 0,
            "coverSlide": "",
            "ignoredSubdirs": [],
            "hasBackup": False,
            "hasExports": False,
        }
    slides = list_deck_slides(deck_dir)
    skip_dirs = {".backup", ".trash", "assets", "exports"}
    ignored_subdirs = []
    try:
        for entry in deck_dir.iterdir():
            if not entry.is_dir() or entry.name.lower() in skip_dirs or entry.name.startswith("."):
                continue
            try:
                has_sub_html = any(c.is_file() and c.suffix.lower() == ".html" for c in entry.iterdir())
                if has_sub_html:
                    ignored_subdirs.append(entry.name)
            except Exception:
                pass
    except Exception:
        pass

    backup_dir = deck_dir / ".backup"
    exports_dir = deck_dir / "exports"
    has_backup = backup_dir.is_dir() and any(backup_dir.iterdir())
    has_exports = exports_dir.is_dir() and any(exports_dir.iterdir())
    return {
        "exists": True,
        "slideCount": len(slides),
        "coverSlide": slides[0]["name"] if slides else "",
        "ignoredSubdirs": ignored_subdirs,
        "hasBackup": has_backup,
        "hasExports": has_exports,
    }


def get_fonts_status() -> dict:
    fdir = STATE.fonts_dir
    if not fdir:
        return {"ready": False, "path": "", "calligraphyCount": 0, "nonCalligraphyCount": 0, "total": 0}
    cat_file = fdir / "font_catalog.json"
    cal_n, non_n = 0, 0
    if cat_file.exists():
        try:
            cat = json.loads(cat_file.read_text(encoding="utf-8"))
            cal_n = len(cat.get("calligraphy", []))
            non_n = len(cat.get("non_calligraphy", []))
        except Exception:
            pass
    return {
        "ready": True,
        "path": str(fdir),
        "calligraphyCount": cal_n,
        "nonCalligraphyCount": non_n,
        "total": cal_n + non_n,
    }


def build_starter_slides(template: str, project_title: str) -> list[tuple[str, str]]:
    safe_title = html_lib.escape(project_title or "新建幻灯片项目")
    base_head = (
        "<!DOCTYPE html>\n"
        "<html lang=\"zh-CN\">\n"
        "<head>\n"
        "  <meta charset=\"UTF-8\" />\n"
        "  <title>{page_title}</title>\n"
        "  <style>\n"
        "    * {{ box-sizing: border-box; margin: 0; padding: 0; }}\n"
        "    html, body {{ width: 1920px; height: 1080px; overflow: hidden; background: #FFFFFF; }}\n"
        "    .slide {{ position: relative; width: 1920px; height: 1080px; overflow: hidden; font-family: 'OPPOSans', 'SourceHanSansCN', 'Microsoft YaHei', sans-serif; }}\n"
        "  </style>\n"
        "</head>\n"
        "<body>\n"
    )
    if template == "blank":
        html_doc = (
            base_head.format(page_title=f"01 — {safe_title}")
            + "  <div class=\"slide\" style=\"background: linear-gradient(180deg, #F8FBFF 0%, #FFFFFF 100%);\">\n"
            + f"    <div style=\"position: absolute; left: 96px; top: 88px; font-size: 56px; font-weight: 800; color: #0E417A;\">{safe_title}</div>\n"
            + "    <div style=\"position: absolute; left: 96px; top: 184px; width: 1728px; height: 3px; background: linear-gradient(90deg, #1B6EC2 0%, rgba(27,110,194,0.08) 100%);\"></div>\n"
            + "    <div style=\"position: absolute; left: 96px; top: 240px; font-size: 32px; color: #475569; line-height: 1.6;\">双击编辑正文内容，或使用顶部工具栏插入图片、参数化形状与图表。</div>\n"
            + "  </div>\n</body>\n</html>\n"
        )
        return [("slide_01_blank.html", html_doc)]

    # Default: competition_3 (Cover + TOC + Content starter pack)
    cover = (
        base_head.format(page_title=f"P01 封面 — {safe_title}")
        + "  <div class=\"slide\" style=\"background: linear-gradient(120deg, #EAF4FE 0%, #D4E8FB 52%, #B4D4F5 100%);\">\n"
        + "    <div style=\"position: absolute; left: 96px; top: 84px; padding: 10px 26px; border-radius: 999px; background: rgba(255,255,255,0.86); border: 2px solid rgba(27,110,194,0.22); font-size: 26px; font-weight: 700; color: #0E417A;\">DomDeck 16:9 高清答辩起手模板</div>\n"
        + f"    <div style=\"position: absolute; left: 96px; top: 250px; width: 1200px; font-size: 112px; font-weight: 900; line-height: 1.18; letter-spacing: 2px; background-image: linear-gradient(90deg, #093A8A 0%, #1B6EC2 65%, #E8621A 100%); -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent;\">{safe_title}</div>\n"
        + "    <div style=\"position: absolute; left: 96px; top: 580px; padding: 16px 40px; border-radius: 999px; background: linear-gradient(90deg, #0D54C0 0%, #2484F4 100%); color: #FFFFFF; font-size: 34px; font-weight: 700; box-shadow: 0 12px 28px rgba(13,84,192,0.24);\">双击修改副标题 · 核心命题与价值主张</div>\n"
        + "    <div style=\"position: absolute; left: 96px; top: 720px; font-size: 28px; font-weight: 600; color: #1E3A5F;\">汇报团队：请双击修改团队名称 &nbsp;|&nbsp; 2026</div>\n"
        + "    <div style=\"position: absolute; left: 0; bottom: 0; width: 1920px; height: 28px; background: linear-gradient(90deg, #093A8A 0%, #1B6EC2 55%, #E8621A 100%);\"></div>\n"
        + "  </div>\n</body>\n</html>\n"
    )
    toc = (
        base_head.format(page_title=f"P02 目录 — {safe_title}")
        + "  <div class=\"slide\" style=\"background: linear-gradient(180deg, #F5FAFF 0%, #FFFFFF 100%);\">\n"
        + "    <div style=\"position: absolute; left: 96px; top: 72px; font-size: 56px; font-weight: 900; color: #0E417A;\">目录 CONTENTS</div>\n"
        + "    <div style=\"position: absolute; left: 96px; top: 158px; width: 1728px; height: 3px; background: linear-gradient(90deg, #1B6EC2 0%, rgba(27,110,194,0.06) 100%);\"></div>\n"
        + "    <div style=\"position: absolute; left: 96px; top: 240px; width: 1728px; display: flex; gap: 36px;\">\n"
        + "      <div style=\"flex: 1; padding: 44px 36px; border-radius: 20px; background: #FFFFFF; border: 2px solid #D6E6F7; box-shadow: 0 12px 30px rgba(15,72,150,0.08);\">\n"
        + "        <div style=\"font-size: 54px; font-weight: 900; color: #1B6EC2;\">01</div>\n"
        + "        <div style=\"margin-top: 18px; font-size: 34px; font-weight: 800; color: #0F172A;\">项目背景与痛点</div>\n"
        + "        <div style=\"margin-top: 12px; font-size: 24px; color: #64748B; line-height: 1.55;\">双击编辑章节摘要说明</div>\n"
        + "      </div>\n"
        + "      <div style=\"flex: 1; padding: 44px 36px; border-radius: 20px; background: #FFFFFF; border: 2px solid #D6E6F7; box-shadow: 0 12px 30px rgba(15,72,150,0.08);\">\n"
        + "        <div style=\"font-size: 54px; font-weight: 900; color: #E8621A;\">02</div>\n"
        + "        <div style=\"margin-top: 18px; font-size: 34px; font-weight: 800; color: #0F172A;\">核心方案与创新</div>\n"
        + "        <div style=\"margin-top: 12px; font-size: 24px; color: #64748B; line-height: 1.55;\">双击编辑章节摘要说明</div>\n"
        + "      </div>\n"
        + "      <div style=\"flex: 1; padding: 44px 36px; border-radius: 20px; background: #FFFFFF; border: 2px solid #D6E6F7; box-shadow: 0 12px 30px rgba(15,72,150,0.08);\">\n"
        + "        <div style=\"font-size: 54px; font-weight: 900; color: #1F7A4D;\">03</div>\n"
        + "        <div style=\"margin-top: 18px; font-size: 34px; font-weight: 800; color: #0F172A;\">实证成效与展望</div>\n"
        + "        <div style=\"margin-top: 12px; font-size: 24px; color: #64748B; line-height: 1.55;\">双击编辑章节摘要说明</div>\n"
        + "      </div>\n"
        + "    </div>\n"
        + "  </div>\n</body>\n</html>\n"
    )
    content = (
        base_head.format(page_title=f"P03 正文 — {safe_title}")
        + "  <div class=\"slide\" style=\"background: #F8FBFF;\">\n"
        + "    <div style=\"position: absolute; left: 84px; top: 64px; font-size: 48px; font-weight: 900; color: #0E417A;\">01 核心论点与数据支撑</div>\n"
        + "    <div style=\"position: absolute; left: 84px; top: 142px; width: 1752px; height: 3px; background: linear-gradient(90deg, #1B6EC2 0%, rgba(27,110,194,0.08) 100%);\"></div>\n"
        + "    <div style=\"position: absolute; left: 84px; top: 190px; width: 840px; height: 780px; padding: 42px; border-radius: 20px; background: #FFFFFF; border: 2px solid #DCE8F6; box-shadow: 0 10px 26px rgba(15,72,150,0.08);\">\n"
        + "      <div style=\"font-size: 34px; font-weight: 800; color: #1B6EC2;\">左侧核心分析区</div>\n"
        + "      <div style=\"margin-top: 24px; font-size: 28px; color: #334155; line-height: 1.7;\">双击此处编辑要点，选中任意文字可单独改色或加渐变强调重点结论。</div>\n"
        + "    </div>\n"
        + "    <div style=\"position: absolute; left: 964px; top: 190px; width: 872px; height: 780px; padding: 42px; border-radius: 20px; background: #FFFFFF; border: 2px solid #DCE8F6; box-shadow: 0 10px 26px rgba(15,72,150,0.08);\">\n"
        + "      <div style=\"font-size: 34px; font-weight: 800; color: #E8621A;\">右侧图表 / 图片展示区</div>\n"
        + "      <div style=\"margin-top: 24px; font-size: 28px; color: #334155; line-height: 1.7;\">点击顶部「插入 → 图片」或「形状」即可自由拼装答辩级视觉图表。</div>\n"
        + "    </div>\n"
        + "  </div>\n</body>\n</html>\n"
    )
    return [
        ("slide_01_cover.html", cover),
        ("slide_02_toc.html", toc),
        ("slide_03_content.html", content),
    ]


def natural_sort_key(name: str):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", name)]


def extract_html_title(html_path: Path) -> str:
    try:
        head = html_path.read_text(encoding="utf-8", errors="ignore")[:4096]
        m = re.search(r"<title[^>]*>(.*?)</title>", head, re.IGNORECASE | re.DOTALL)
        if m:
            return re.sub(r"\s+", " ", m.group(1)).strip()
    except Exception:
        pass
    return html_path.stem


def list_deck_slides(deck_dir: Path) -> list[dict]:
    html_files = sorted(
        [p.name for p in deck_dir.iterdir() if p.is_file() and p.suffix.lower() == ".html"],
        key=natural_sort_key,
    )
    order_file = deck_dir / ".slide_order.json"
    if order_file.exists():
        try:
            saved_order = json.loads(order_file.read_text(encoding="utf-8"))
            if isinstance(saved_order, list):
                ordered = [n for n in saved_order if n in html_files]
                remaining = [n for n in html_files if n not in ordered]
                html_files = ordered + remaining
        except Exception:
            pass

    slides = []
    backup_dir = deck_dir / ".backup"
    for name in html_files:
        p = deck_dir / name
        slides.append(
            {
                "name": name,
                "title": extract_html_title(p),
                "size": p.stat().st_size,
                "hasBackup": (backup_dir / name).exists(),
                "dirty": name in STATE.drafts,
            }
        )
    return slides


def safe_subpath(root: Path, rel: str) -> Path | None:
    rel = rel.lstrip("/\\")
    candidate = (root / rel).resolve()
    try:
        candidate.relative_to(root.resolve())
        return candidate
    except ValueError:
        return None


def resolve_font_fallback(rel_path: str) -> Path | None:
    fonts_dir = STATE.fonts_dir
    if not fonts_dir:
        return None
    norm = rel_path.replace("\\", "/").lstrip("/")
    # Strip leading assets/fonts/ or fonts/
    for prefix in ("assets/fonts/", "fonts/"):
        if norm.lower().startswith(prefix):
            sub = norm[len(prefix):]
            cand = safe_subpath(fonts_dir, sub)
            if cand and cand.is_file():
                return cand
    # Fallback by filename anywhere inside fonts_dir
    fname = Path(norm).name
    if fname and Path(fname).suffix.lower() in (".ttf", ".otf", ".woff", ".woff2"):
        for cand in fonts_dir.rglob(fname):
            if cand.is_file():
                return cand
    return None


def pick_windows_dialog(mode: str = "folder") -> str:
    """Open native Windows folder or file picker (TopMost so it never hides behind browser)."""
    owner_setup = (
        "Add-Type -AssemblyName System.Windows.Forms; "
        "$owner = New-Object System.Windows.Forms.Form; "
        "$owner.TopMost = $true; $owner.StartPosition = 'Manual'; "
        "$owner.Location = New-Object System.Drawing.Point(-32000, -32000); "
        "$owner.Size = New-Object System.Drawing.Size(1, 1); "
        "$owner.Show(); $owner.Activate(); "
    )
    if mode == "file":
        ps_script = (
            owner_setup
            + "$d = New-Object System.Windows.Forms.OpenFileDialog; "
            "$d.Filter = 'HTML Slides (*.html)|*.html'; "
            "$d.Title = '选择 HTML 幻灯片文件'; "
            "if ($d.ShowDialog($owner) -eq 'OK') { Write-Output $d.FileName }; "
            "$owner.Dispose()"
        )
    else:
        ps_script = (
            owner_setup
            + "$d = New-Object System.Windows.Forms.FolderBrowserDialog; "
            "$d.Description = '选择包含 HTML 幻灯片的目录'; "
            "if ($d.ShowDialog($owner) -eq 'OK') { Write-Output $d.SelectedPath }; "
            "$owner.Dispose()"
        )
    try:
        res = subprocess.run(
            ["powershell", "-NoProfile", "-STA", "-Command", ps_script],
            capture_output=True,
            text=True,
            timeout=120,
        )
        return res.stdout.strip()
    except Exception:
        return ""


class DomDeckHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        # Quiet normal static requests; log API and errors
        if args and isinstance(args[0], str) and ("/api/" in args[0] or "500" in str(args)):
            sys.stderr.write(f"[DomDeck] {self.address_string()} - {format % args}\n")

    def _send_json(self, data: dict, status: int = 200):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path: Path, cache: bool = False):
        if not path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        ctype, _ = mimetypes.guess_type(str(path))
        if not ctype:
            ctype = "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        data = path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "public, max-age=3600" if cache else "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length < 0 or length > MAX_JSON_BODY_BYTES:
            self.close_connection = True
            raise ValueError("PAYLOAD_TOO_LARGE")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        try:
            self._handle_get()
        except Exception as e:
            self.send_error(HTTPStatus.INTERNAL_SERVER_ERROR, str(e))

    def _handle_get(self):
        parsed = urllib.parse.urlsplit(self.path)
        path = urllib.parse.unquote(parsed.path)
        if "\x00" in path:
            self.send_error(HTTPStatus.BAD_REQUEST, "Invalid path")
            return

        # 1. API routes
        if path == "/api/projects":
            if READONLY_MODE:
                demo_dir = BUILTIN_DEMO_DIR.resolve()
                demo_pid = make_project_id(demo_dir)
                info = inspect_project_dir(demo_dir)
                cover = info["coverSlide"]
                enriched = [
                    {
                        "id": demo_pid,
                        "name": "DomDeck 官方示例",
                        "path": "samples/domdeck-demo",
                        "pinned": True,
                        "builtin": True,
                        "lastOpened": now_iso(),
                        "isActive": True,
                        "coverThumbUrl": f"/project-thumb/{demo_pid}/{urllib.parse.quote(cover)}" if cover else "",
                        **info,
                    }
                ]
                self._send_json(
                    {
                        "projects": enriched,
                        "activeProjectId": demo_pid,
                        "defaultParentDir": "",
                        "readonly": True,
                        "fontsStatus": {**get_fonts_status(), "path": ""},
                    }
                )
                return

            active_id = make_project_id(STATE.deck_dir) if STATE.deck_dir else ""
            with STATE.config_lock:
                raw_list = [dict(p) for p in STATE.config.get("recent_projects", [])]
                default_parent = STATE.config.get("default_projects_parent", "")
            if not default_parent and STATE.deck_dir:
                default_parent = str(STATE.deck_dir.parent)

            enriched = []
            for rec in raw_list:
                pdir = Path(rec.get("path", ""))
                info = inspect_project_dir(pdir)
                pid = rec.get("id") or make_project_id(pdir)
                cover = info["coverSlide"]
                enriched.append(
                    {
                        "id": pid,
                        "name": rec.get("name") or pdir.name,
                        "path": str(pdir),
                        "pinned": bool(rec.get("pinned", False)),
                        "lastOpened": rec.get("lastOpened", ""),
                        "isActive": pid == active_id,
                        "coverThumbUrl": f"/project-thumb/{pid}/{urllib.parse.quote(cover)}" if cover else "",
                        **info,
                    }
                )
            enriched.sort(key=lambda x: (not x["pinned"], x.get("lastOpened", "")), reverse=False)
            # Sort: pinned first, then lastOpened descending
            enriched.sort(key=lambda x: (1 if x["pinned"] else 0, x.get("lastOpened", "")), reverse=True)
            self._send_json(
                {
                    "projects": enriched,
                    "activeProjectId": active_id,
                    "defaultParentDir": default_parent,
                    "readonly": False,
                    "fontsStatus": get_fonts_status(),
                }
            )
            return

        if path == "/api/config":
            catalog = {"calligraphy": [], "non_calligraphy": []}
            if STATE.fonts_dir:
                cat_file = STATE.fonts_dir / "font_catalog.json"
                if cat_file.exists():
                    try:
                        catalog = json.loads(cat_file.read_text(encoding="utf-8"))
                    except Exception:
                        pass
            active_dir = BUILTIN_DEMO_DIR.resolve() if READONLY_MODE else STATE.deck_dir
            slides = list_deck_slides(active_dir) if active_dir else []
            self._send_json(
                {
                    "deckDir": ("samples/domdeck-demo" if READONLY_MODE else (str(active_dir) if active_dir else "")),
                    "fontsDir": ("" if READONLY_MODE else (str(STATE.fonts_dir) if STATE.fonts_dir else "")),
                    "readonly": READONLY_MODE,
                    "slides": slides,
                    "fontCatalog": catalog,
                }
            )
            return

        if path == "/api/slides":
            active_dir = BUILTIN_DEMO_DIR.resolve() if READONLY_MODE else STATE.deck_dir
            if not active_dir:
                self._send_json({"deckDir": "", "slides": []})
                return
            self._send_json(
                {
                    "deckDir": "samples/domdeck-demo" if READONLY_MODE else str(active_dir),
                    "readonly": READONLY_MODE,
                    "slides": list_deck_slides(active_dir),
                }
            )
            return

        if path == "/api/fonts/css":
            # Dynamically generate @font-face CSS pointing to /fonts/... so editor UI & canvas always have all 35 fonts
            css_lines = []
            if STATE.fonts_dir:
                cat_file = STATE.fonts_dir / "font_catalog.json"
                if cat_file.exists():
                    try:
                        cat = json.loads(cat_file.read_text(encoding="utf-8"))
                    except Exception:
                        cat = {}
                    for item in cat.get("calligraphy", []):
                        url = "/fonts/" + urllib.parse.quote(item["file"])
                        fmt = item.get("format", "truetype")
                        css_lines.append(
                            f"@font-face {{ font-family: '{item['family']}'; src: url('{url}') format('{fmt}'); font-weight: 400; font-style: normal; }}"
                        )
                    for item in cat.get("non_calligraphy", []):
                        for f in item.get("files", []):
                            url = "/fonts/" + urllib.parse.quote(f["file"])
                            fmt = f.get("format", "truetype")
                            w = f.get("weight", 400)
                            css_lines.append(
                                f"@font-face {{ font-family: '{item['family']}'; src: url('{url}') format('{fmt}'); font-weight: {w}; font-style: normal; }}"
                            )
            body = "\n".join(css_lines).encode("utf-8")
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/css; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "public, max-age=3600")
            self.end_headers()
            self.wfile.write(body)
            return

        # 2. Direct built-in fonts serving (/fonts/... and /assets/fonts/... from ../assets/fonts in library_base.css)
        if path.startswith("/fonts/") or path.startswith("/assets/fonts/"):
            rel = path[len("/fonts/"):] if path.startswith("/fonts/") else path[len("/assets/fonts/"):]
            if STATE.fonts_dir:
                fp = safe_subpath(STATE.fonts_dir, rel)
                if fp and fp.is_file():
                    self._send_file(fp, cache=True)
                    return
            self.send_error(HTTPStatus.NOT_FOUND, "Font not found")
            return

        # 3. Active slide deck static files (/deck/<relpath>)
        if path.startswith("/deck/"):
            active_dir = BUILTIN_DEMO_DIR.resolve() if READONLY_MODE else STATE.deck_dir
            if not active_dir:
                self.send_error(HTTPStatus.NOT_FOUND, "No deck opened")
                return
            rel = path[len("/deck/"):]
            parts = [pt for pt in rel.replace("\\", "/").split("/") if pt]
            if not parts or any(pt.startswith(".") for pt in parts):
                self.send_error(HTTPStatus.FORBIDDEN, "Access denied")
                return
            # Serve in-memory unsaved draft first so deck-level editing & thumbnails stay 100% live
            # while keeping URL=/deck/<name> (preserving relative assets/ and SVG url(#id) refs!)
            if not READONLY_MODE:
                with STATE.drafts_lock:
                    draft_html = STATE.drafts.get(rel)
                if draft_html is not None:
                    data = draft_html.encode("utf-8")
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Content-Length", str(len(data)))
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    self.wfile.write(data)
                    return
            target = safe_subpath(active_dir, rel)
            if target and target.is_file():
                is_font = target.suffix.lower() in (".ttf", ".otf", ".woff", ".woff2")
                self._send_file(target, cache=is_font)
                return
            # Automatic fallback to built-in font library
            fb = resolve_font_fallback(rel)
            if fb:
                self._send_file(fb, cache=True)
                return
            self.send_error(HTTPStatus.NOT_FOUND, f"Deck asset not found: {rel}")
            return

        # 3.4 Official Demo Slides Route (/demo-slides/<relpath>) for Landing Page live interactive iframes
        if path.startswith("/demo-slides/"):
            rel = path[len("/demo-slides/"):]
            parts = [pt for pt in rel.replace("\\", "/").split("/") if pt]
            if not parts or any(pt.startswith(".") for pt in parts):
                self.send_error(HTTPStatus.FORBIDDEN, "Access denied")
                return
            demo_root = BASE_DIR / "samples" / "domdeck-demo"
            target = safe_subpath(demo_root, rel)
            if target and target.is_file():
                is_font = target.suffix.lower() in (".ttf", ".otf", ".woff", ".woff2")
                self._send_file(target, cache=is_font)
                return
            fb = resolve_font_fallback(rel)
            if fb:
                self._send_file(fb, cache=True)
                return
            self.send_error(HTTPStatus.NOT_FOUND, f"Demo asset not found: {rel}")
            return

        # 3.5 Whitelisted Project Cover Thumbnail Route (/project-thumb/<project_id>/<relpath>)
        if path.startswith("/project-thumb/assets/fonts/"):
            rel = path[len("/project-thumb/assets/fonts/"):]
            if STATE.fonts_dir:
                fp = safe_subpath(STATE.fonts_dir, rel)
                if fp and fp.is_file():
                    self._send_file(fp, cache=True)
                    return
            fb = resolve_font_fallback("assets/fonts/" + rel)
            if fb:
                self._send_file(fb, cache=True)
                return
            self.send_error(HTTPStatus.NOT_FOUND, "Font not found")
            return

        if path.startswith("/project-thumb/"):
            rest = path[len("/project-thumb/"):]
            if "/" not in rest:
                self.send_error(HTTPStatus.BAD_REQUEST, "Invalid project thumbnail path")
                return
            pid, rel = rest.split("/", 1)
            if READONLY_MODE:
                demo_dir = BUILTIN_DEMO_DIR.resolve()
                if pid != make_project_id(demo_dir):
                    self.send_error(HTTPStatus.NOT_FOUND, "Project not registered")
                    return
                proj_root = demo_dir
            else:
                rec = STATE.find_project_by_id(pid)
                if not rec:
                    self.send_error(HTTPStatus.NOT_FOUND, "Project not registered")
                    return
                proj_root = Path(rec["path"]).resolve()
            # Block hidden files/dirs (.backup, .trash, .slide_order.json)
            parts = [pt for pt in rel.replace("\\", "/").split("/") if pt]
            if not parts or any(pt.startswith(".") for pt in parts):
                self.send_error(HTTPStatus.FORBIDDEN, "Access denied")
                return
            target = safe_subpath(proj_root, rel)
            if target and target.is_file():
                is_font = target.suffix.lower() in (".ttf", ".otf", ".woff", ".woff2")
                self._send_file(target, cache=is_font)
                return
            fb = resolve_font_fallback(rel)
            if fb:
                self._send_file(fb, cache=True)
                return
            self.send_error(HTTPStatus.NOT_FOUND, "Project preview asset not found")
            return

        # 4. Editor UI & Pre-pages static files
        norm = path.rstrip("/") or "/"
        if norm == "/":
            self._send_file(WEB_DIR / "landing.html")
            return
        if norm == "/projects":
            self._send_file(WEB_DIR / "projects.html")
            return
        if norm == "/editor" or norm == "/index.html":
            self._send_file(WEB_DIR / "index.html")
            return
        rel_web = path.lstrip("/")
        web_target = safe_subpath(WEB_DIR, rel_web)
        if web_target and web_target.is_file():
            self._send_file(web_target)
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not found")

    def do_POST(self):
        parsed = urllib.parse.urlsplit(self.path)
        path = urllib.parse.unquote(parsed.path)

        try:
            if READONLY_MODE:
                if path == "/api/projects/open":
                    demo_dir = BUILTIN_DEMO_DIR.resolve()
                    demo_pid = make_project_id(demo_dir)
                    self._send_json({"ok": True, "readonly": True, "project": {"id": demo_pid, "name": "DomDeck 官方示例", "path": "samples/domdeck-demo"}})
                    return
                if path in ("/api/drafts/update", "/api/drafts/discard"):
                    self.close_connection = True
                    self._send_json({"ok": True, "readonly": True, "dirtySlides": []})
                    return
                self.close_connection = True
                self._send_json({"error": READONLY_MSG, "readonly": True}, 403)
                return

            if path == "/api/browse":
                if sys.platform != "win32":
                    self._send_json({"error": "当前服务器环境不支持弹窗浏览本地目录", "unsupported": True}, 501)
                    return
                body = self._read_json_body()
                mode = body.get("mode", "folder")
                selected = pick_windows_dialog(mode)
                self._send_json({"path": selected})
                return

            if path == "/api/open-deck":
                body = self._read_json_body()
                raw_path = (body.get("path") or "").strip().strip('"')
                if not raw_path:
                    self._send_json({"error": "路径不能为空"}, 400)
                    return
                p = Path(raw_path).resolve()
                active_slide = None
                if p.is_file() and p.suffix.lower() == ".html":
                    active_slide = p.name
                    deck_dir = p.parent
                elif p.is_dir():
                    deck_dir = p
                else:
                    self._send_json({"error": f"路径不存在或不是有效的目录/HTML文件: {raw_path}"}, 400)
                    return

                prev_dir = STATE.deck_dir
                STATE.deck_dir = deck_dir
                if prev_dir != deck_dir:
                    with STATE.drafts_lock:
                        STATE.drafts.clear()
                STATE.upsert_project(deck_dir, save=True)
                slides = list_deck_slides(deck_dir)
                if not active_slide and slides:
                    active_slide = slides[0]["name"]
                self._send_json(
                    {
                        "deckDir": str(deck_dir),
                        "slides": slides,
                        "activeSlide": active_slide,
                    }
                )
                return

            if path == "/api/projects/import":
                body = self._read_json_body()
                raw_path = (body.get("path") or "").strip().strip('"')
                if not raw_path:
                    self._send_json({"error": "请选择或输入项目文件夹路径"}, 400)
                    return
                p = Path(raw_path).resolve()
                if not p.is_dir():
                    self._send_json({"error": "导入标准为一个本地文件夹，请传入存在的文件夹路径"}, 400)
                    return
                info = inspect_project_dir(p)
                rec = STATE.upsert_project(p, name=body.get("name"), save=False)
                if body.get("open", True):
                    prev_dir = STATE.deck_dir
                    STATE.deck_dir = p
                    if prev_dir != p:
                        with STATE.drafts_lock:
                            STATE.drafts.clear()
                STATE.save_config()
                self._send_json({"ok": True, "project": {**rec, **info}})
                return

            if path == "/api/projects/create":
                body = self._read_json_body()
                raw_parent = (body.get("parentDir") or "").strip().strip('"')
                folder_name = (body.get("folderName") or "").strip()
                project_name = (body.get("projectName") or folder_name).strip()
                template = body.get("template", "competition_3")
                if not raw_parent or not Path(raw_parent).is_dir():
                    self._send_json({"error": "请选择有效的存放父目录"}, 400)
                    return
                if (
                    not folder_name
                    or folder_name in (".", "..")
                    or re.search(r'[\\/:*?"<>|]', folder_name)
                    or folder_name.endswith((".", " "))
                    or folder_name.upper() in WINDOWS_RESERVED_NAMES
                ):
                    self._send_json({"error": "文件夹名称不合法，请避免特殊字符或系统保留名"}, 400)
                    return
                parent = Path(raw_parent).resolve()
                dest = safe_subpath(parent, folder_name)
                if not dest or dest.parent != parent:
                    self._send_json({"error": "非法目标路径"}, 400)
                    return
                if dest.exists():
                    self._send_json({"error": f"目录已存在：{dest.name}，请更换项目文件夹名称"}, 400)
                    return

                dest.mkdir(parents=True, exist_ok=False)
                (dest / "assets").mkdir(exist_ok=True)
                starter_files = build_starter_slides(template, project_name)
                order = []
                for fname, fhtml in starter_files:
                    (dest / fname).write_text(fhtml, encoding="utf-8")
                    order.append(fname)
                (dest / ".slide_order.json").write_text(
                    json.dumps(order, ensure_ascii=False, indent=2), encoding="utf-8"
                )

                with STATE.config_lock:
                    STATE.config["default_projects_parent"] = str(parent)
                rec = STATE.upsert_project(dest, name=project_name, save=False)
                if body.get("open", True):
                    STATE.deck_dir = dest
                    with STATE.drafts_lock:
                        STATE.drafts.clear()
                STATE.save_config()
                info = inspect_project_dir(dest)
                self._send_json({"ok": True, "project": {**rec, **info}})
                return

            if path == "/api/projects/open":
                body = self._read_json_body()
                pid = (body.get("id") or "").strip()
                raw_path = (body.get("path") or "").strip().strip('"')
                rec = STATE.find_project_by_id(pid) if pid else None
                target_path = Path(rec["path"]).resolve() if rec else (Path(raw_path).resolve() if raw_path else None)
                if not target_path or not target_path.is_dir():
                    self._send_json({"error": "项目目录不存在或已被移动"}, 404)
                    return
                prev_dir = STATE.deck_dir
                STATE.deck_dir = target_path
                if prev_dir != target_path:
                    with STATE.drafts_lock:
                        STATE.drafts.clear()
                updated = STATE.upsert_project(target_path, save=True)
                self._send_json({"ok": True, "project": updated})
                return

            if path == "/api/projects/pin":
                body = self._read_json_body()
                pid = (body.get("id") or "").strip()
                found = False
                new_val = False
                with STATE.config_lock:
                    for p in STATE.config.get("recent_projects", []):
                        if p.get("id") == pid:
                            new_val = bool(body["pinned"]) if "pinned" in body else not bool(p.get("pinned", False))
                            p["pinned"] = new_val
                            found = True
                            break
                if not found:
                    self._send_json({"error": "项目不存在"}, 404)
                    return
                STATE.save_config()
                self._send_json({"ok": True, "id": pid, "pinned": new_val})
                return

            if path == "/api/projects/rename":
                body = self._read_json_body()
                pid = (body.get("id") or "").strip()
                new_name = (body.get("name") or "").strip()
                if not new_name:
                    self._send_json({"error": "项目名称不能为空"}, 400)
                    return
                found = False
                with STATE.config_lock:
                    for p in STATE.config.get("recent_projects", []):
                        if p.get("id") == pid:
                            p["name"] = new_name[:80]
                            found = True
                            break
                if not found:
                    self._send_json({"error": "项目不存在"}, 404)
                    return
                STATE.save_config()
                self._send_json({"ok": True, "id": pid, "name": new_name[:80]})
                return

            if path == "/api/projects/remove":
                body = self._read_json_body()
                pid = (body.get("id") or "").strip()
                with STATE.config_lock:
                    STATE.config["recent_projects"] = [
                        p for p in STATE.config.get("recent_projects", []) if p.get("id") != pid
                    ]
                STATE.save_config()
                self._send_json({"ok": True, "id": pid})
                return

            if path == "/api/projects/reveal":
                if sys.platform != "win32":
                    self._send_json({"error": "当前服务器环境不支持打开系统资源管理器", "unsupported": True}, 501)
                    return
                body = self._read_json_body()
                pid = (body.get("id") or "").strip()
                sub = (body.get("sub") or "").strip()
                rec = STATE.find_project_by_id(pid)
                if not rec:
                    self._send_json({"error": "未登记的项目"}, 404)
                    return
                root = Path(rec["path"]).resolve()
                target = (root / "exports") if sub == "exports" and (root / "exports").is_dir() else root
                if not target.is_dir():
                    self._send_json({"error": "目录不存在"}, 404)
                    return
                try:
                    subprocess.Popen(["explorer.exe", str(target)])
                except Exception as exc:
                    self._send_json({"error": f"打开资源管理器失败: {exc}"}, 500)
                    return
                self._send_json({"ok": True, "path": str(target)})
                return

            if path == "/api/projects/export-pptx":
                body = self._read_json_body()
                pid = (body.get("id") or "").strip()
                rec = STATE.find_project_by_id(pid)
                if not rec:
                    self._send_json({"error": "未登记的项目"}, 404)
                    return
                target_dir = Path(rec["path"]).resolve()
                if not target_dir.is_dir():
                    self._send_json({"error": "项目目录不存在"}, 404)
                    return
                slides = [s["name"] for s in list_deck_slides(target_dir)]
                if not slides:
                    self._send_json({"error": "该项目一级目录下没有 .html 幻灯片"}, 400)
                    return
                import exporter

                port = self.server.server_address[1]
                prefix = "/deck" if STATE.deck_dir == target_dir else f"/project-thumb/{pid}"
                res = exporter.export_deck_pptx(target_dir, slides, port, url_prefix=prefix)
                self._send_json(res)
                return

            if path == "/api/drafts/update":
                if not STATE.deck_dir:
                    self._send_json({"error": "尚未打开幻灯片目录"}, 400)
                    return
                body = self._read_json_body()
                name = body.get("name", "")
                html = body.get("html", "")
                target = safe_subpath(STATE.deck_dir, name)
                if not name or not target or target.parent != STATE.deck_dir or target.suffix.lower() != ".html":
                    self._send_json({"error": "无效的幻灯片文件名"}, 400)
                    return
                with STATE.drafts_lock:
                    STATE.drafts[name] = html
                    dirty_list = list(STATE.drafts.keys())
                self._send_json({"ok": True, "dirtySlides": dirty_list})
                return

            if path == "/api/slides/save-all":
                if not STATE.deck_dir:
                    self._send_json({"error": "尚未打开幻灯片目录"}, 400)
                    return
                body = self._read_json_body()
                extra = body.get("drafts") or {}
                with STATE.drafts_lock:
                    if isinstance(extra, dict):
                        for k, v in extra.items():
                            if isinstance(k, str) and isinstance(v, str):
                                cand = safe_subpath(STATE.deck_dir, k)
                                if cand and cand.parent == STATE.deck_dir and cand.suffix.lower() == ".html":
                                    STATE.drafts[k] = v
                    snapshot = list(STATE.drafts.items())

                saved = []
                backed_up = []
                backup_dir = STATE.deck_dir / ".backup"
                for name, html in snapshot:
                    target = safe_subpath(STATE.deck_dir, name)
                    if not target or target.parent != STATE.deck_dir or target.suffix.lower() != ".html":
                        continue
                    if target.exists():
                        backup_file = backup_dir / name
                        if not backup_file.exists():
                            backup_dir.mkdir(parents=True, exist_ok=True)
                            shutil.copy2(target, backup_file)
                            backed_up.append(name)
                    fd, tmp_name = tempfile.mkstemp(dir=target.parent, prefix=".sf_", suffix=".tmp")
                    tmp = Path(tmp_name)
                    clean_disk_html = re.sub(r'\s+data-sf-shape="[^"]*"', "", html)
                    try:
                        with os.fdopen(fd, "w", encoding="utf-8") as f:
                            f.write(clean_disk_html)
                        tmp.replace(target)
                    except Exception:
                        if tmp.exists():
                            tmp.unlink(missing_ok=True)
                        raise
                    saved.append(name)
                    with STATE.drafts_lock:
                        if STATE.drafts.get(name) == html:
                            STATE.drafts.pop(name, None)

                self._send_json({"ok": True, "saved": saved, "backedUp": backed_up})
                return

            if path == "/api/slides/save":
                if not STATE.deck_dir:
                    self._send_json({"error": "尚未打开幻灯片目录"}, 400)
                    return
                body = self._read_json_body()
                name = body.get("name", "")
                html = body.get("html", "")
                if not name or not name.lower().endswith(".html"):
                    self._send_json({"error": "无效的文件名"}, 400)
                    return
                target = safe_subpath(STATE.deck_dir, name)
                if not target or target.parent != STATE.deck_dir:
                    self._send_json({"error": "非法文件路径"}, 400)
                    return

                # Automatic first-time backup into .backup/
                backed_up = False
                if target.exists():
                    backup_dir = STATE.deck_dir / ".backup"
                    backup_file = backup_dir / name
                    if not backup_file.exists():
                        backup_dir.mkdir(parents=True, exist_ok=True)
                        shutil.copy2(target, backup_file)
                        backed_up = True

                # Atomic write via unique temp file (thread-safe under concurrent Ctrl+S)
                fd, tmp_name = tempfile.mkstemp(dir=target.parent, prefix=".sf_", suffix=".tmp")
                tmp = Path(tmp_name)
                try:
                    with os.fdopen(fd, "w", encoding="utf-8") as f:
                        f.write(html)
                    tmp.replace(target)
                except Exception:
                    if tmp.exists():
                        tmp.unlink(missing_ok=True)
                    raise
                with STATE.drafts_lock:
                    STATE.drafts.pop(name, None)
                self._send_json({"ok": True, "backedUp": backed_up, "name": name})
                return

            if path == "/api/upload-asset":
                if not STATE.deck_dir:
                    self._send_json({"error": "尚未打开幻灯片目录"}, 400)
                    return
                body = self._read_json_body()
                orig_name = body.get("filename", "image.png")
                data_url = body.get("dataUrl", "")
                if "," not in data_url:
                    self._send_json({"error": "无效的图片数据"}, 400)
                    return
                _, b64 = data_url.split(",", 1)
                raw = base64.b64decode(b64)

                assets_dir = STATE.deck_dir / "assets"
                assets_dir.mkdir(parents=True, exist_ok=True)
                safe_name = re.sub(r"[^\w.\-\u4e00-\u9fff]", "_", Path(orig_name).name)
                if not safe_name:
                    safe_name = "image.png"
                stem = Path(safe_name).stem
                suffix = (Path(safe_name).suffix or ".png").lower()
                if suffix not in ALLOWED_IMAGE_EXTS:
                    self._send_json({"error": f"不支持的图片格式 {suffix}，仅支持 PNG/JPG/WebP/GIF"}, 400)
                    return
                dest = assets_dir / f"{stem}{suffix}"
                idx = 1
                while dest.exists():
                    dest = assets_dir / f"{stem}_{idx}{suffix}"
                    idx += 1
                dest.write_bytes(raw)
                self._send_json({"ok": True, "relPath": f"assets/{dest.name}"})
                return

            if path == "/api/slides/reorder":
                if not STATE.deck_dir:
                    self._send_json({"error": "尚未打开幻灯片目录"}, 400)
                    return
                body = self._read_json_body()
                order = body.get("order", [])
                if not isinstance(order, list):
                    self._send_json({"error": "无效排序"}, 400)
                    return
                (STATE.deck_dir / ".slide_order.json").write_text(
                    json.dumps(order, ensure_ascii=False, indent=2),
                    encoding="utf-8",
                )
                self._send_json({"ok": True, "slides": list_deck_slides(STATE.deck_dir)})
                return

            if path == "/api/drafts/discard":
                if not STATE.deck_dir:
                    self._send_json({"error": "尚未打开幻灯片目录"}, 400)
                    return
                body = self._read_json_body()
                name = body.get("name", "")
                with STATE.drafts_lock:
                    STATE.drafts.pop(name, None)
                    dirty_list = list(STATE.drafts.keys())
                self._send_json({"ok": True, "dirtySlides": dirty_list, "slides": list_deck_slides(STATE.deck_dir)})
                return

            if path == "/api/slides/create":
                if not STATE.deck_dir:
                    self._send_json({"error": "尚未打开幻灯片目录"}, 400)
                    return
                body = self._read_json_body()
                after_name = body.get("afterName", "")
                title = html_lib.escape((body.get("title") or "新建幻灯片").strip())
                idx = 1
                while True:
                    new_name = f"slide_new_{idx:02d}.html"
                    dest = STATE.deck_dir / new_name
                    if not dest.exists():
                        break
                    idx += 1
                has_lib = (STATE.deck_dir / "library_base.css").exists()
                lib_link = '  <link rel="stylesheet" href="library_base.css" />\n' if has_lib else ""
                blank_html = (
                    "<!DOCTYPE html>\n"
                    "<html lang=\"zh-CN\">\n"
                    "<head>\n"
                    "  <meta charset=\"UTF-8\" />\n"
                    f"  <title>{title}</title>\n"
                    f"{lib_link}"
                    "  <style>\n"
                    "    * { box-sizing: border-box; margin: 0; padding: 0; }\n"
                    "    html, body { width: 1920px; height: 1080px; overflow: hidden; background: #FFFFFF; }\n"
                    "    .slide { position: relative; width: 1920px; height: 1080px; overflow: hidden; background: linear-gradient(180deg, #F8FBFF 0%, #FFFFFF 100%); font-family: 'OPPOSans', 'SourceHanSansCN', 'Microsoft YaHei', sans-serif; }\n"
                    "  </style>\n"
                    "</head>\n"
                    "<body>\n"
                    "  <div class=\"slide\">\n"
                    "    <div style=\"position: absolute; left: 96px; top: 88px; font-size: 56px; font-weight: 800; color: #0E417A;\">点击输入页面标题</div>\n"
                    "    <div style=\"position: absolute; left: 96px; top: 186px; width: 1728px; height: 3px; background: linear-gradient(90deg, #1B6EC2 0%, rgba(27,110,194,0.08) 100%);\"></div>\n"
                    "  </div>\n"
                    "</body>\n"
                    "</html>\n"
                )
                dest.write_text(blank_html, encoding="utf-8")
                current = [s["name"] for s in list_deck_slides(STATE.deck_dir)]
                if new_name in current:
                    current.remove(new_name)
                pos = current.index(after_name) + 1 if after_name in current else len(current)
                current.insert(pos, new_name)
                (STATE.deck_dir / ".slide_order.json").write_text(
                    json.dumps(current, ensure_ascii=False, indent=2),
                    encoding="utf-8",
                )
                self._send_json({"ok": True, "newName": new_name, "slides": list_deck_slides(STATE.deck_dir)})
                return

            if path == "/api/slides/rename":
                if not STATE.deck_dir:
                    self._send_json({"error": "尚未打开幻灯片目录"}, 400)
                    return
                body = self._read_json_body()
                old_name = (body.get("oldName") or "").strip()
                raw_new = (body.get("newName") or "").strip()
                if not old_name or not raw_new:
                    self._send_json({"error": "文件名不能为空"}, 400)
                    return
                safe_new = re.sub(r'[\\/:*?"<>|]', "_", Path(raw_new).name)
                if not safe_new.lower().endswith(".html"):
                    safe_new += ".html"
                if safe_new.startswith(".") or safe_new.lower() == ".html":
                    self._send_json({"error": "无效的文件名"}, 400)
                    return
                src = safe_subpath(STATE.deck_dir, old_name)
                dest = safe_subpath(STATE.deck_dir, safe_new)
                if not src or not src.is_file() or src.parent != STATE.deck_dir or src.suffix.lower() != ".html":
                    self._send_json({"error": "原幻灯片不存在"}, 404)
                    return
                if not dest or dest.parent != STATE.deck_dir:
                    self._send_json({"error": "目标文件名非法"}, 400)
                    return
                if dest.exists() and dest != src:
                    self._send_json({"error": f"已存在同名文件: {safe_new}"}, 400)
                    return
                if dest != src:
                    src.rename(dest)
                    with STATE.drafts_lock:
                        if old_name in STATE.drafts:
                            STATE.drafts[safe_new] = STATE.drafts.pop(old_name)
                    backup_old = STATE.deck_dir / ".backup" / old_name
                    backup_new = STATE.deck_dir / ".backup" / safe_new
                    if backup_old.exists() and not backup_new.exists():
                        backup_old.rename(backup_new)
                    order_file = STATE.deck_dir / ".slide_order.json"
                    if order_file.exists():
                        try:
                            ord_list = json.loads(order_file.read_text(encoding="utf-8"))
                            if isinstance(ord_list, list):
                                ord_list = [safe_new if x == old_name else x for x in ord_list]
                                order_file.write_text(json.dumps(ord_list, ensure_ascii=False, indent=2), encoding="utf-8")
                        except Exception:
                            pass
                self._send_json({"ok": True, "oldName": old_name, "newName": safe_new, "slides": list_deck_slides(STATE.deck_dir)})
                return

            if path == "/api/slides/delete":
                if not STATE.deck_dir:
                    self._send_json({"error": "尚未打开幻灯片目录"}, 400)
                    return
                body = self._read_json_body()
                name = (body.get("name") or "").strip()
                target = safe_subpath(STATE.deck_dir, name)
                if not target or not target.is_file() or target.parent != STATE.deck_dir or target.suffix.lower() != ".html":
                    self._send_json({"error": "目标幻灯片不存在"}, 404)
                    return
                trash_dir = STATE.deck_dir / ".trash"
                trash_dir.mkdir(parents=True, exist_ok=True)
                trash_dest = trash_dir / target.name
                idx = 1
                while trash_dest.exists():
                    trash_dest = trash_dir / f"{target.stem}_{idx}{target.suffix}"
                    idx += 1
                shutil.move(str(target), str(trash_dest))
                with STATE.drafts_lock:
                    STATE.drafts.pop(name, None)
                order_file = STATE.deck_dir / ".slide_order.json"
                if order_file.exists():
                    try:
                        ord_list = json.loads(order_file.read_text(encoding="utf-8"))
                        if isinstance(ord_list, list):
                            ord_list = [x for x in ord_list if x != name]
                            order_file.write_text(json.dumps(ord_list, ensure_ascii=False, indent=2), encoding="utf-8")
                    except Exception:
                        pass
                self._send_json({"ok": True, "deleted": name, "slides": list_deck_slides(STATE.deck_dir)})
                return

            if path == "/api/slides/duplicate":
                if not STATE.deck_dir:
                    self._send_json({"error": "尚未打开幻灯片目录"}, 400)
                    return
                body = self._read_json_body()
                name = body.get("name", "")
                src = safe_subpath(STATE.deck_dir, name)
                if not src or not src.is_file() or src.parent != STATE.deck_dir or src.suffix.lower() != ".html":
                    self._send_json({"error": "源文件不存在或路径非法"}, 404)
                    return
                stem = src.stem
                idx = 1
                while True:
                    new_name = f"{stem}_copy{'' if idx == 1 else idx}.html"
                    dest = STATE.deck_dir / new_name
                    if not dest.exists():
                        break
                    idx += 1
                with STATE.drafts_lock:
                    draft_src = STATE.drafts.get(name)
                if draft_src is not None:
                    dest.write_text(draft_src, encoding="utf-8")
                else:
                    shutil.copy2(src, dest)
                # Insert right after src in .slide_order.json
                current = [s["name"] for s in list_deck_slides(STATE.deck_dir)]
                if new_name in current:
                    current.remove(new_name)
                pos = current.index(name) + 1 if name in current else len(current)
                current.insert(pos, new_name)
                (STATE.deck_dir / ".slide_order.json").write_text(
                    json.dumps(current, ensure_ascii=False, indent=2),
                    encoding="utf-8",
                )
                self._send_json(
                    {"ok": True, "newName": new_name, "slides": list_deck_slides(STATE.deck_dir)}
                )
                return

            if path == "/api/export/png" or path == "/api/export/pptx":
                if not STATE.deck_dir:
                    self._send_json({"error": "尚未打开幻灯片目录"}, 400)
                    return
                import exporter

                body = self._read_json_body()
                port = self.server.server_address[1]
                if path == "/api/export/png":
                    name = body.get("name", "")
                    target = safe_subpath(STATE.deck_dir, name)
                    if not target or not target.is_file() or target.parent != STATE.deck_dir or target.suffix.lower() != ".html":
                        self._send_json({"error": "无效的幻灯片文件名"}, 400)
                        return
                    res = exporter.export_single_png(STATE.deck_dir, name, port)
                else:
                    slides = [s["name"] for s in list_deck_slides(STATE.deck_dir)]
                    res = exporter.export_deck_pptx(STATE.deck_dir, slides, port)
                self._send_json(res)
                return

            self._send_json({"error": f"Unknown API endpoint: {path}"}, 404)
        except ValueError as e:
            if str(e) == "PAYLOAD_TOO_LARGE":
                self._send_json({"error": "请求体积超出 15MB 限制"}, 413)
            else:
                self._send_json({"error": str(e)}, 400)
        except Exception as e:
            self._send_json({"error": str(e)}, 500)


def main():
    global READONLY_MODE
    parser = argparse.ArgumentParser(description="DomDeck HTML PPT Editor Server")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", STATE.config.get("port", 8765))))
    parser.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
    parser.add_argument("--readonly", action="store_true", default=READONLY_MODE, help="Run in public read-only demo sandbox mode")
    args = parser.parse_args()
    READONLY_MODE = bool(args.readonly)
    if READONLY_MODE and BUILTIN_DEMO_DIR.is_dir():
        STATE.deck_dir = BUILTIN_DEMO_DIR.resolve()

    server = ThreadingHTTPServer((args.host, args.port), DomDeckHandler)
    mode_tag = " [READ-ONLY SANDBOX]" if READONLY_MODE else ""
    print(f"DomDeck Editor{mode_tag} running at http://{args.host}:{args.port}/")
    if STATE.deck_dir:
        print(f"Active deck: {STATE.deck_dir}")
    if STATE.fonts_dir:
        print(f"Fonts library: {STATE.fonts_dir}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
        server.server_close()


if __name__ == "__main__":
    main()
