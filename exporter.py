#!/usr/bin/env python3
"""
Phase 3: Defense-Grade 4K PNG (3840x2160) & 4K Full-Image .pptx Exporter.
Zero third-party dependencies: uses local Chrome/Edge headless + Python stdlib zipfile.
"""

import os
import shutil
import subprocess
import tempfile
import threading
import urllib.parse
import zipfile
from pathlib import Path

SLIDE_W_PX = 1920
SLIDE_H_PX = 1080
DPR = 2  # 1920x1080 @ 2x = 3840x2160 (4K UHD)

# Standard 16:9 Widescreen PowerPoint slide dimensions in EMUs (13.333" x 7.5")
EMU_W = 12192000
EMU_H = 6858000

_EXPORT_LOCK = threading.Lock()


def find_chromium_browser() -> Path | None:
    env_bin = os.environ.get("CHROME_BIN", "").strip()
    if env_bin and Path(env_bin).is_file():
        return Path(env_bin)
    for name in ("chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "microsoft-edge"):
        found = shutil.which(name)
        if found:
            return Path(found)
    candidates = [
        Path(os.environ.get("PROGRAMFILES", r"C:\Program Files")) / "Google/Chrome/Application/chrome.exe",
        Path(os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")) / "Google/Chrome/Application/chrome.exe",
        Path(os.environ.get("LOCALAPPDATA", "")) / "Google/Chrome/Application/chrome.exe",
        Path(os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")) / "Microsoft/Edge/Application/msedge.exe",
        Path(os.environ.get("PROGRAMFILES", r"C:\Program Files")) / "Microsoft/Edge/Application/msedge.exe",
    ]
    for p in candidates:
        if p.is_file():
            return p
    return None


def render_slide_to_4k_png(slide_name: str, port: int, out_png: Path, url_prefix: str = "/deck") -> Path:
    browser = find_chromium_browser()
    if not browser:
        raise RuntimeError("未检测到本机 Chrome 或 Edge 浏览器，无法执行无头 4K 渲染")

    out_png.parent.mkdir(parents=True, exist_ok=True)
    prefix = url_prefix.rstrip("/")
    url = f"http://127.0.0.1:{port}{prefix}/{urllib.parse.quote(slide_name)}"

    with tempfile.TemporaryDirectory(prefix="sf_profile_") as profile_dir:
        tmp_png = Path(profile_dir) / "shot.png"
        cmd = [
            str(browser),
            "--headless=new",
            "--disable-gpu",
            "--disable-dev-shm-usage",
            "--hide-scrollbars",
            "--no-sandbox",
            "--disable-extensions",
            f"--user-data-dir={profile_dir}",
            f"--window-size={SLIDE_W_PX},{SLIDE_H_PX}",
            f"--force-device-scale-factor={DPR}",
            "--virtual-time-budget=3000",
            f"--screenshot={tmp_png}",
            url,
        ]

        res = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=60,
        )
        if res.returncode != 0 or not tmp_png.is_file():
            raise RuntimeError(f"无头渲染失败 ({res.returncode}): {res.stderr[:400]}")

        # Guarantee exact 3840x2160 if Pillow is available and browser added extra padding
        try:
            from PIL import Image

            with Image.open(tmp_png) as im:
                if im.size != (SLIDE_W_PX * DPR, SLIDE_H_PX * DPR):
                    im = im.crop((0, 0, SLIDE_W_PX * DPR, SLIDE_H_PX * DPR))
                    im.save(tmp_png, "PNG")
        except Exception:
            pass

        # Atomic move into destination via same-directory temp file
        fd, dest_tmp_name = tempfile.mkstemp(dir=out_png.parent, prefix=".sf_png_", suffix=".tmp")
        os.close(fd)
        dest_tmp = Path(dest_tmp_name)
        try:
            dest_tmp.write_bytes(tmp_png.read_bytes())
            dest_tmp.replace(out_png)
        except Exception:
            dest_tmp.unlink(missing_ok=True)
            raise

    return out_png


def export_single_png(deck_dir: Path, slide_name: str, port: int) -> dict:
    if not deck_dir or not slide_name:
        raise ValueError("缺少幻灯片目录或文件名")
    with _EXPORT_LOCK:
        stem = Path(slide_name).stem
        out_dir = deck_dir / "exports"
        out_png = out_dir / f"{stem}_4K.png"
        render_slide_to_4k_png(slide_name, port, out_png)
        return {
            "ok": True,
            "outputPath": str(out_png),
            "sizeBytes": out_png.stat().st_size,
        }


def _build_pptx_from_pngs(png_paths: list[Path], out_pptx: Path):
    """Build a valid 16:9 widescreen OOXML .pptx containing full-bleed 4K PNG slides."""
    n = len(png_paths)
    if n == 0:
        raise ValueError("没有可导出的幻灯片")

    out_pptx.parent.mkdir(parents=True, exist_ok=True)

    # 1. [Content_Types].xml
    slide_overrides = "\n".join(
        f'  <Override PartName="/ppt/slides/slide{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>'
        for i in range(1, n + 1)
    )
    content_types = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
{slide_overrides}
</Types>"""

    # 2. _rels/.rels
    root_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>"""

    # 3. ppt/presentation.xml
    sld_id_list = "\n".join(
        f'    <p:sldId id="{256 + i}" r:id="rId{i + 1}"/>'
        for i in range(1, n + 1)
    )
    presentation_xml = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst>
    <p:sldMasterId id="2147483648" r:id="rId1"/>
  </p:sldMasterIdLst>
  <p:sldIdLst>
{sld_id_list}
  </p:sldIdLst>
  <p:sldSz cx="{EMU_W}" cy="{EMU_H}"/>
  <p:notesSz cx="{EMU_H}" cy="{EMU_W}"/>
</p:presentation>"""

    # 4. ppt/_rels/presentation.xml.rels
    slide_rels = "\n".join(
        f'  <Relationship Id="rId{i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide{i}.xml"/>'
        for i in range(1, n + 1)
    )
    pres_rels = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
{slide_rels}
</Relationships>"""

    # 5. Minimal valid SlideMaster, SlideLayout, and Theme
    slide_master_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
             xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
             xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>"""

    slide_master_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>"""

    slide_layout_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
             xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
             xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">
  <p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
</p:sldLayout>"""

    slide_layout_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>"""

    theme_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="DomDeck">
  <a:themeElements>
    <a:clrScheme name="DomDeck">
      <a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2>
      <a:accent1><a:srgbClr val="1B6EC2"/></a:accent1><a:accent2><a:srgbClr val="E8621A"/></a:accent2>
      <a:accent3><a:srgbClr val="9BBB59"/></a:accent3><a:accent4><a:srgbClr val="8064A2"/></a:accent4>
      <a:accent5><a:srgbClr val="4BACC6"/></a:accent5><a:accent6><a:srgbClr val="F79646"/></a:accent6>
      <a:hlink><a:srgbClr val="0000FF"/></a:hlink><a:folHlink><a:srgbClr val="800080"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="DomDeck">
      <a:majorFont><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="DomDeck">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>"""

    fd, tmp_pptx_name = tempfile.mkstemp(dir=out_pptx.parent, prefix=".sf_pptx_", suffix=".tmp")
    os.close(fd)
    tmp_pptx = Path(tmp_pptx_name)
    try:
        with zipfile.ZipFile(tmp_pptx, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("[Content_Types].xml", content_types)
            zf.writestr("_rels/.rels", root_rels)
            zf.writestr("ppt/presentation.xml", presentation_xml)
            zf.writestr("ppt/_rels/presentation.xml.rels", pres_rels)
            zf.writestr("ppt/slideMasters/slideMaster1.xml", slide_master_xml)
            zf.writestr("ppt/slideMasters/_rels/slideMaster1.xml.rels", slide_master_rels)
            zf.writestr("ppt/slideLayouts/slideLayout1.xml", slide_layout_xml)
            zf.writestr("ppt/slideLayouts/_rels/slideLayout1.xml.rels", slide_layout_rels)
            zf.writestr("ppt/theme/theme1.xml", theme_xml)

            for idx, png_path in enumerate(png_paths, start=1):
                media_name = f"image{idx}.png"
                zf.write(png_path, f"ppt/media/{media_name}", compress_type=zipfile.ZIP_STORED)

                slide_xml = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
       xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
       xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:pic>
        <p:nvPicPr>
          <p:cNvPr id="2" name="Slide {idx}"/>
          <p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>
          <p:nvPr/>
        </p:nvPicPr>
        <p:blipFill>
          <a:blip r:embed="rId2"/>
          <a:stretch><a:fillRect/></a:stretch>
        </p:blipFill>
        <p:spPr>
          <a:xfrm><a:off x="0" y="0"/><a:ext cx="{EMU_W}" cy="{EMU_H}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </p:spPr>
      </p:pic>
    </p:spTree>
  </p:cSld>
</p:sld>"""

                slide_rel_xml = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/{media_name}"/>
</Relationships>"""

                zf.writestr(f"ppt/slides/slide{idx}.xml", slide_xml)
                zf.writestr(f"ppt/slides/_rels/slide{idx}.xml.rels", slide_rel_xml)
        tmp_pptx.replace(out_pptx)
    except Exception:
        tmp_pptx.unlink(missing_ok=True)
        raise


def export_deck_pptx(deck_dir: Path, slide_names: list[str], port: int, url_prefix: str = "/deck") -> dict:
    if not deck_dir or not slide_names:
        raise ValueError("当前目录没有可导出的幻灯片")

    with _EXPORT_LOCK:
        out_dir = deck_dir / "exports"
        out_dir.mkdir(parents=True, exist_ok=True)
        out_pptx = out_dir / f"{deck_dir.name}_4K_defense.pptx"

        with tempfile.TemporaryDirectory(prefix="sf_4k_") as tmp_dir:
            tmp_path = Path(tmp_dir)
            png_paths = []
            for idx, name in enumerate(slide_names, start=1):
                png_file = tmp_path / f"slide_{idx:03d}.png"
                render_slide_to_4k_png(name, port, png_file, url_prefix=url_prefix)
                png_paths.append(png_file)
            _build_pptx_from_pngs(png_paths, out_pptx)

        return {
            "ok": True,
            "outputPath": str(out_pptx),
            "slideCount": len(slide_names),
            "sizeBytes": out_pptx.stat().st_size,
        }
