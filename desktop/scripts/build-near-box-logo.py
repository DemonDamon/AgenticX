#!/usr/bin/env python3
"""Build the Near desktop app icon and transparent box marks.

Generates the Obsidian Glass + Liquid Silver desktop app icon master
(icon-master.png) from the isometric Near box source while preserving
existing orange transparent marks for in-app hero animations.

Author: Damon Li
"""

from __future__ import annotations

import argparse
from collections import deque
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

SCRIPT_DIR = Path(__file__).resolve().parent
ASSETS_DIR = SCRIPT_DIR.parent / "assets"
SRC_ASSETS_DIR = SCRIPT_DIR.parent / "src" / "assets"
MASTER_SRC = ASSETS_DIR / "near-box-logo-source.png"
FACE_OUT = ASSETS_DIR / "near-box-logo-face.png"
MASTER_OUT = ASSETS_DIR / "icon-master.png"
TRANSPARENT_OUT = SRC_ASSETS_DIR / "machi-logo-transparent.png"
AVATAR_OUT = ASSETS_DIR / "export_embedded.png"
SIZE = 1024
# dock.setIcon() fills the tile; native .app marks sit slightly inset.
DOCK_MARK_SCALE = 0.86
SQUIRCLE_EXPONENT = 4.35
LIQUID_SILVER_PALETTE: list[tuple[float, tuple[float, float, float]]] = [
    (0.00, (86.0, 91.0, 102.0)),
    (0.32, (142.0, 148.0, 160.0)),
    (0.62, (202.0, 208.0, 218.0)),
    (0.88, (241.0, 244.0, 249.0)),
    (1.00, (255.0, 255.0, 255.0)),
]
OBSIDIAN_EYE_COLOR = (7.0, 8.0, 10.0)


def _luma(rgb: np.ndarray) -> np.ndarray:
    return 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]


def _flood_white_background(rgb: np.ndarray) -> np.ndarray:
    """White eyes stay inside the cube; only border-connected white is background."""
    chroma = rgb.max(axis=2) - rgb.min(axis=2)
    near_white = (_luma(rgb) > 242) & (chroma < 14)
    h, w = near_white.shape
    bg = np.zeros((h, w), dtype=bool)
    queue: deque[tuple[int, int]] = deque()

    def seed(y: int, x: int) -> None:
        if near_white[y, x] and not bg[y, x]:
            bg[y, x] = True
            queue.append((y, x))

    for x in range(w):
        seed(0, x)
        seed(h - 1, x)
    for y in range(h):
        seed(y, 0)
        seed(y, w - 1)

    while queue:
        y, x = queue.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and near_white[ny, nx] and not bg[ny, nx]:
                bg[ny, nx] = True
                queue.append((ny, nx))
    return bg


def extract_mark(src: Image.Image) -> Image.Image:
    rgba = np.array(src.convert("RGBA"), dtype=np.float32)
    rgb = rgba[..., :3]
    bg = _flood_white_background(rgb)
    mark_mask = ~bg
    ys, xs = np.where(mark_mask)
    if ys.size == 0:
        raise RuntimeError("Could not find the orange box in the master image.")
    pad = 12
    y0 = max(int(ys.min()) - pad, 0)
    y1 = min(int(ys.max()) + pad + 1, src.height)
    x0 = max(int(xs.min()) - pad, 0)
    x1 = min(int(xs.max()) + pad + 1, src.width)
    crop = rgba[y0:y1, x0:x1].copy()
    crop_bg = bg[y0:y1, x0:x1]
    crop[..., 3] = np.where(crop_bg, 0.0, 255.0)
    return defringe_white_matte(Image.fromarray(np.clip(crop, 0, 255).astype(np.uint8)))


def defringe_white_matte(mark: Image.Image) -> Image.Image:
    """Peel cream/peach rims left by a white studio matte so dark UIs stay clean."""
    rgba = np.array(mark.convert("RGBA"), dtype=np.uint8)
    rgb = rgba[..., :3].astype(np.float32)
    luma = 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]
    alpha = rgba[..., 3].copy()
    for _ in range(8):
        trans = alpha == 0
        pad = np.pad(trans, 1, constant_values=True)
        near = pad[:-2, 1:-1] | pad[2:, 1:-1] | pad[1:-1, :-2] | pad[1:-1, 2:]
        peel = (alpha > 0) & near & (luma >= 185.0)
        if not np.any(peel):
            break
        alpha[peel] = 0
        rgba[peel] = 0
        luma[peel] = 0
    rgba[..., 3] = alpha
    return Image.fromarray(rgba)


def fit_square(mark: Image.Image, size: int, fill: float) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    target = int(size * fill)
    fitted = mark.copy()
    fitted.thumbnail((target, target), Image.Resampling.LANCZOS)
    x = (size - fitted.width) // 2
    y = (size - fitted.height) // 2
    canvas.paste(fitted, (x, y), fitted)
    return canvas


def extract_clean_cube(src: Image.Image) -> Image.Image:
    """Extract the isometric cube with color-decontaminated anti-aliased alpha."""
    rgb = np.array(src.convert("RGB"), dtype=np.float32)
    h, w, _ = rgb.shape
    chroma = rgb.max(axis=2) - rgb.min(axis=2)
    luma_val = _luma(rgb)

    bg_seed = (luma_val > 235.0) & (chroma < 22.0)
    exterior = np.zeros((h, w), dtype=bool)
    queue: deque[tuple[int, int]] = deque()
    for x in range(w):
        for y in (0, h - 1):
            if bg_seed[y, x] and not exterior[y, x]:
                exterior[y, x] = True
                queue.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if bg_seed[y, x] and not exterior[y, x]:
                exterior[y, x] = True
                queue.append((y, x))

    while queue:
        y, x = queue.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and bg_seed[ny, nx] and not exterior[ny, nx]:
                exterior[ny, nx] = True
                queue.append((ny, nx))

    ext_img = Image.fromarray((exterior.astype(np.uint8) * 255))
    fringe_zone = (np.array(ext_img.filter(ImageFilter.MaxFilter(11))) > 127) & (~exterior)

    alpha = np.where(exterior, 0.0, 1.0).astype(np.float32)
    est_alpha = np.clip((255.0 - rgb[..., 2]) / 235.0, 0.0, 1.0)
    est_alpha = np.clip((est_alpha - 0.04) / 0.90, 0.0, 1.0)
    alpha = np.where(fringe_zone, np.minimum(alpha, est_alpha), alpha)

    clean_rgb = rgb.copy()
    semi = (alpha > 0.02) & (alpha < 0.995) & fringe_zone
    a_safe = np.maximum(alpha[semi], 0.08)[..., None]
    unpremul = (rgb[semi] - (1.0 - alpha[semi][..., None]) * 255.0) / a_safe
    clean_rgb[semi] = np.clip(unpremul, 0.0, 255.0)

    solid_mask = alpha > 0.88
    for _ in range(3):
        need_bleed = (alpha > 0.0) & (~solid_mask)
        if not np.any(need_bleed):
            break
        sum_c = np.zeros_like(clean_rgb)
        cnt = np.zeros((h, w), dtype=np.float32)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            shifted_m = np.roll(np.roll(solid_mask, dy, axis=0), dx, axis=1)
            shifted_c = np.roll(np.roll(clean_rgb, dy, axis=0), dx, axis=1)
            sum_c += shifted_c * shifted_m[..., None]
            cnt += shifted_m.astype(np.float32)
        fillable = need_bleed & (cnt > 0)
        blended = 0.35 * clean_rgb[fillable] + 0.65 * (sum_c[fillable] / cnt[fillable][..., None])
        clean_rgb[fillable] = np.clip(blended, 0.0, 255.0)
        solid_mask = solid_mask | fillable

    ys, xs = np.where(alpha > 0.05)
    if ys.size == 0:
        raise RuntimeError("Could not find the cube mark in the master image.")
    pad = 8
    y0, y1 = max(int(ys.min()) - pad, 0), min(int(ys.max()) + pad + 1, h)
    x0, x1 = max(int(xs.min()) - pad, 0), min(int(xs.max()) + pad + 1, w)
    rgba = np.dstack([
        np.clip(clean_rgb[y0:y1, x0:x1], 0, 255).astype(np.uint8),
        np.clip(alpha[y0:y1, x0:x1] * 255.0, 0, 255).astype(np.uint8),
    ])
    return Image.fromarray(rgba)


def render_liquid_silver_cube(cube: Image.Image) -> Image.Image:
    """Convert the orange cube mark into Liquid Silver finish with obsidian eyes."""
    arr = np.array(cube.convert("RGBA"), dtype=np.float32)
    rgb = arr[..., :3]
    alpha = arr[..., 3] / 255.0
    h, w, _ = rgb.shape
    scale_factor = max(min(h, w) / 700.0, 0.15)

    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    yn = yy / max(h - 1, 1)
    xn = xx / max(w - 1, 1)

    # Extract smooth anti-aliased eye matte from the white eyes on orange face.
    in_eye_region = (xn > 0.55) & (xn < 0.92) & (yn > 0.45) & (yn < 0.82) & (alpha > 0.9)
    raw_eye = np.where(in_eye_region, np.clip((rgb[..., 2] - 38.0) / 195.0, 0.0, 1.0), 0.0)
    eye_alpha = np.clip((raw_eye - 0.05) / 0.88, 0.0, 1.0)

    raw_shade = (0.72 * rgb[..., 1] + 0.28 * rgb[..., 0]) / 255.0
    shade = np.clip((raw_shade - 0.45) / 0.34, 0.0, 1.0)

    # Smoothly inpaint eye holes in the shading field so no bright halo surrounds black eyes.
    dil_k = max(3, int(round(15 * scale_factor)) | 1)
    eye_dil = np.array(
        Image.fromarray(((eye_alpha > 0.01).astype(np.uint8) * 255)).filter(ImageFilter.MaxFilter(dil_k))
    ) > 127
    clean_shade = shade.copy()
    valid = (alpha > 0.85) & (~eye_dil)
    for _ in range(28):
        holes = eye_dil & (~valid)
        if not np.any(holes):
            break
        s_acc = np.zeros_like(clean_shade)
        c_acc = np.zeros_like(clean_shade)
        for dy, dx in ((-2, 0), (2, 0), (0, -2), (0, 2), (-1, -1), (1, 1), (-1, 1), (1, -1)):
            sm = np.roll(np.roll(valid, dy, axis=0), dx, axis=1)
            sv = np.roll(np.roll(clean_shade, dy, axis=0), dx, axis=1)
            s_acc += sv * sm
            c_acc += sm.astype(np.float32)
        fillable = holes & (c_acc > 0)
        clean_shade[fillable] = s_acc[fillable] / c_acc[fillable]
        valid = valid | fillable

    blur_r = max(1.0, 7.5 * scale_factor)
    native_shade = np.array(
        Image.fromarray((np.clip(clean_shade, 0, 1) * 255).astype(np.uint8)).filter(
            ImageFilter.GaussianBlur(blur_r)
        ),
        dtype=np.float32,
    ) / 255.0

    # Sculpt directional 3-face metallic lighting over the isometric bevels.
    y_ridge = 0.48 - 0.34 * np.abs(xn - 0.50)
    below_ridge = np.clip((yn - y_ridge) / 0.10, 0.0, 1.0)
    right_face_w = np.clip((xn - 0.46) / 0.10, 0.0, 1.0) * below_ridge
    left_face_w = np.clip((0.54 - xn) / 0.10, 0.0, 1.0) * below_ridge
    top_face_w = 1.0 - below_ridge

    s = (
        native_shade * 0.65
        + 0.22
        + top_face_w * 0.22
        + left_face_w * 0.04
        - right_face_w * 0.30
        - (yn - 0.12) * top_face_w * 0.10
    )
    ridge_glow = np.exp(-(((xn - 0.49) / 0.38) ** 2 + ((yn - 0.36) / 0.16) ** 2) * 1.9)
    s += ridge_glow * (0.26 * 0.72)
    s -= np.clip((yn - 0.72) / 0.28, 0.0, 1.0) * 0.16

    erode_k = max(3, int(round(11 * scale_factor)) | 1)
    a_u8 = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    eroded = np.array(Image.fromarray(a_u8).filter(ImageFilter.MinFilter(erode_k)), dtype=np.float32) / 255.0
    edge_band = np.clip(alpha - eroded, 0.0, 1.0)
    edge_band = np.array(
        Image.fromarray((edge_band * 255).astype(np.uint8)).filter(
            ImageFilter.GaussianBlur(max(0.8, 3.0 * scale_factor))
        ),
        dtype=np.float32,
    ) / 255.0
    s += edge_band * np.clip(1.05 - yn * 1.25, 0.0, 1.0) * 0.24
    s = np.clip(s, 0.0, 1.0)

    stops = [stop for stop, _ in LIQUID_SILVER_PALETTE]
    colors = [np.array(col, dtype=np.float32) for _, col in LIQUID_SILVER_PALETTE]
    body_rgb = np.zeros((h, w, 3), dtype=np.float32)
    body_rgb += colors[0]
    for i in range(len(stops) - 1):
        s0, s1 = stops[i], stops[i + 1]
        c0, c1 = colors[i], colors[i + 1]
        mask = (s <= s1) if i == 0 else ((s > s0) & (s <= s1))
        t = np.clip((s - s0) / max(s1 - s0, 1e-5), 0.0, 1.0)
        body_rgb = np.where(mask[..., None], c0 * (1.0 - t[..., None]) + c1 * t[..., None], body_rgb)
    body_rgb = np.where((s > stops[-1])[..., None], colors[-1], body_rgb)

    # Recessed metallic micro-highlight along the lower rim of each eye.
    shift_y = max(1, int(round(2 * scale_factor)))
    shift_x = max(1, int(round(1 * scale_factor)))
    eye_shifted = np.roll(np.roll(eye_alpha, shift_y, axis=0), shift_x, axis=1)
    eye_rim = np.clip(eye_shifted - eye_alpha, 0.0, 1.0)
    body_rgb = np.clip(body_rgb + eye_rim[..., None] * 26.0, 0, 255)

    eye_rgb = np.broadcast_to(np.array(OBSIDIAN_EYE_COLOR, dtype=np.float32), (h, w, 3)).copy()
    eye_top_grad = np.clip(1.0 - (yn - 0.50) * 2.2, 0.0, 1.0)
    eye_rgb = np.clip(eye_rgb + eye_top_grad[..., None] * (40.0 * 0.16), 0, 255)

    final_rgb = body_rgb * (1.0 - eye_alpha[..., None]) + eye_rgb * eye_alpha[..., None]
    out = np.dstack([
        np.clip(final_rgb, 0, 255).astype(np.uint8),
        np.clip(alpha * 255.0, 0, 255).astype(np.uint8),
    ])
    return Image.fromarray(out)


def squircle_sdf(size: int, n: float = SQUIRCLE_EXPONENT) -> np.ndarray:
    """Return signed distance field in pixel units for a macOS continuous squircle."""
    axis = np.linspace(-1.0, 1.0, size, dtype=np.float64)
    yy, xx = np.meshgrid(axis, axis, indexing="ij")
    radius = (np.abs(xx) ** n + np.abs(yy) ** n) ** (1.0 / n)
    eps = 1e-9
    gx = (np.abs(xx) + eps) ** (n - 1.0) * np.sign(xx) * (radius ** (1.0 - n))
    gy = (np.abs(yy) + eps) ** (n - 1.0) * np.sign(yy) * (radius ** (1.0 - n))
    gmag = np.sqrt(gx * gx + gy * gy) + 1e-6
    return ((radius - 1.0) / gmag * (size * 0.5)).astype(np.float32)


def mac_icon_mask(size: int) -> np.ndarray:
    """macOS-style superellipse mask so Dock PNGs keep smooth rounded corners."""
    sdf = squircle_sdf(size)
    return np.clip(0.5 - sdf / 1.4, 0.0, 1.0)


def apply_icon_mask(rgb: np.ndarray | Image.Image) -> np.ndarray:
    if isinstance(rgb, Image.Image):
        arr = np.array(rgb.convert("RGB"), dtype=np.uint8)
    else:
        arr = rgb
    size = arr.shape[0]
    alpha = (mac_icon_mask(size) * 255.0).astype(np.uint8)
    return np.dstack((arr, alpha))


def _build_obsidian_bezel(size: int, sdf: np.ndarray) -> Image.Image:
    """Generate razor-crisp metallic glass inner rim highlight for Obsidian Glass."""
    scale = size / 1024.0
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    yn = yy / max(size - 1, 1)
    xn = xx / max(size - 1, 1)
    inside = sdf <= 0.5
    dist_in = np.maximum(-sdf, 0.0)

    ring_width = max(1.2, 3.8 * scale)
    razor_width = max(0.7, 1.1 * scale)
    inner_glow_width = max(4.0, 18.0 * scale)

    rim = np.exp(-((dist_in - 1.6 * scale) / (ring_width * 0.55)) ** 2) * inside
    razor = np.exp(-((dist_in - 0.8 * scale) / razor_width) ** 2) * inside
    bevel = np.exp(-(dist_in / inner_glow_width) ** 1.35) * inside

    top_weight = np.clip(1.0 - yn * 1.4, 0.0, 1.0) ** 1.25
    corner_hint = 0.86 + 0.14 * np.cos((xn - 0.5) * math.pi)
    side_weight = np.clip(1.0 - np.abs(yn - 0.45) * 1.5, 0.0, 1.0) * 0.7
    bottom_weight = np.clip((yn - 0.56) / 0.44, 0.0, 1.0) ** 1.35

    hi_a = rim * (0.58 * top_weight * corner_hint + 0.22 * side_weight)
    hi_a = np.maximum(hi_a, razor * 0.68 * (0.28 + 0.72 * top_weight))
    hi_a = np.maximum(hi_a, bevel * 0.07 * (0.35 + 0.65 * top_weight))
    lo_a = rim * 0.24 * bottom_weight

    tc = np.array([250.0, 252.0, 255.0], dtype=np.float32)
    bc = np.array([230.0, 236.0, 245.0], dtype=np.float32)
    total_a = np.clip(hi_a + lo_a * (1.0 - hi_a), 0.0, 1.0)
    safe_a = np.maximum(total_a, 1e-5)
    rgb = (tc * hi_a[..., None] + bc * (lo_a * (1.0 - hi_a))[..., None]) / safe_a[..., None]

    out = np.zeros((size, size, 4), dtype=np.uint8)
    out[..., :3] = np.clip(rgb, 0, 255).astype(np.uint8)
    out[..., 3] = np.clip(total_a * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(out)


def _contact_shadow(
    size: int, cx: float, cy: float, rx: float, ry: float, opacity: float, blur: float
) -> Image.Image:
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    draw.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], fill=(0, 0, 0, int(255 * opacity)))
    return layer.filter(ImageFilter.GaussianBlur(max(1.0, blur)))


def fill_icon(mark: Image.Image, size: int) -> Image.Image:
    """Obsidian Glass plate + Liquid Silver cube, inset to match native Dock marks."""
    inner = int(round(size * DOCK_MARK_SCALE))
    if inner % 2:
        inner -= 1
    scale = inner / 1024.0

    yy, xx = np.mgrid[0:inner, 0:inner].astype(np.float32)
    yn = yy / max(inner - 1, 1)
    xn = xx / max(inner - 1, 1)

    top_c = np.array([28.0, 29.0, 33.0])
    mid_c = np.array([9.0, 9.5, 11.5])
    bot_c = np.array([3.0, 3.0, 4.0])
    t1 = np.clip(yn / 0.45, 0.0, 1.0)[..., None]
    t2 = np.clip((yn - 0.45) / 0.55, 0.0, 1.0)[..., None]
    bg = np.where(yn[..., None] < 0.45, top_c * (1.0 - t1) + mid_c * t1, mid_c * (1.0 - t2) + bot_c * t2)

    # Specular dome sheen near top edge and subtle silver floor reflection under cube.
    dome = np.exp(-(((xn - 0.50) / 0.58) ** 2 + ((yn + 0.06) / 0.28) ** 2) * 1.7)
    bg += dome[..., None] * np.array([28.0, 29.0, 34.0])
    glow_d = ((xn - 0.50) / 0.36) ** 2 + ((yn - 0.67) / 0.24) ** 2
    bg += np.exp(-glow_d * 2.0)[..., None] * np.array([190.0, 198.0, 215.0]) * 0.16

    plate = Image.fromarray(np.clip(bg, 0, 255).astype(np.uint8)).convert("RGBA")

    s_far = _contact_shadow(
        inner, inner * 0.50, inner * 0.77, inner * 0.26, inner * 0.085, 0.78, 28.0 * scale
    )
    s_near = _contact_shadow(
        inner, inner * 0.50, inner * 0.80, inner * 0.14, inner * 0.045, 0.90, 11.0 * scale
    )
    plate = Image.alpha_composite(plate, s_far)
    plate = Image.alpha_composite(plate, s_near)

    silver_cube = render_liquid_silver_cube(mark)
    target = int(inner * 0.73)
    silver_cube.thumbnail((target, target), Image.Resampling.LANCZOS)
    cx = (inner - silver_cube.width) // 2
    cy = (inner - silver_cube.height) // 2 + int(inner * 0.004)
    overlay = Image.new("RGBA", (inner, inner), (0, 0, 0, 0))
    overlay.paste(silver_cube, (cx, cy), silver_cube)
    plate = Image.alpha_composite(plate, overlay)

    sdf = squircle_sdf(inner)
    plate = Image.alpha_composite(plate, _build_obsidian_bezel(inner, sdf))

    plate_arr = np.array(plate, dtype=np.float32)
    plate_arr[..., 3] *= np.clip(0.5 - sdf / 1.4, 0.0, 1.0)
    masked = Image.fromarray(np.clip(plate_arr, 0, 255).astype(np.uint8))

    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    origin = (size - inner) // 2
    out.paste(masked, (origin, origin), masked)
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Near desktop app icon assets.")
    parser.add_argument(
        "--include-hero-marks",
        action="store_true",
        help="Also regenerate transparent orange marks used by in-app hero views.",
    )
    args = parser.parse_args()

    if not MASTER_SRC.exists():
        raise FileNotFoundError(MASTER_SRC)
    src = Image.open(MASTER_SRC)
    clean_cube = extract_clean_cube(src)
    fill_icon(clean_cube, SIZE).save(MASTER_OUT, "PNG")
    print(f"Wrote {MASTER_OUT}")

    if args.include_hero_marks:
        mark = extract_mark(src)
        transparent = fit_square(mark, SIZE, fill=0.90)
        transparent.save(TRANSPARENT_OUT, "PNG")
        transparent.save(AVATAR_OUT, "PNG")
        if FACE_OUT.exists():
            defringe_white_matte(Image.open(FACE_OUT)).save(FACE_OUT, "PNG")
            print(f"Wrote {FACE_OUT}")
        print(f"Wrote {TRANSPARENT_OUT}")
        print(f"Wrote {AVATAR_OUT}")


if __name__ == "__main__":
    main()
