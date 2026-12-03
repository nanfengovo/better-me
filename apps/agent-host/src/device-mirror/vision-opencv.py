#!/usr/bin/env python3
"""Stateless local visual perception helper for BetterMe phone-use."""

from __future__ import annotations

import base64
import io
import json
import math
import os
import re
import sys
from typing import Any

import numpy as np

try:
    import cv2  # type: ignore

    HAS_CV2 = True
except Exception:
    cv2 = None  # type: ignore
    HAS_CV2 = False

try:
    from PIL import Image, ImageDraw  # type: ignore

    HAS_PIL = True
except Exception:
    Image = None  # type: ignore
    ImageDraw = None  # type: ignore
    HAS_PIL = False


SALARY_PATTERNS = [
    re.compile(r"\d{1,3}\s*[-~至–]\s*\d{1,3}\s*[KkWw万千](?:[·•.\s]*\d{1,2}\s*薪)?"),
    re.compile(r"\d+(?:\.\d+)?\s*[-~至–]\s*\d+(?:\.\d+)?\s*万(?:\s*/\s*[年月])?"),
    re.compile(r"\d{2,4}\s*[-~至–]\s*\d{2,4}\s*元\s*/\s*[天日时月]"),
    re.compile(
        r"(?:\$|¥|£|€|HK\$|SGD)\s*\d[\d,]*(?:\.\d+)?\s*[KkMm]?"
        r"(?:\s*[-~–]\s*(?:\$|¥|£|€|HK\$|SGD)?\s*\d[\d,]*(?:\.\d+)?\s*[KkMm]?)?"
    ),
]

GATE_RULES: list[tuple[str, tuple[str, ...]]] = [
    (
        "device_locked",
        (
            "iPhone使用中",
            "iPhone 使用中",
            "锁定iPhone",
            "镜像已结束",
            "无法连接到iPhone",
            "解锁iPhone以开始",
        ),
    ),
    (
        "captcha",
        (
            "拖动下方滑块",
            "安全验证",
            "点击依次",
            "请依次点击",
            "图形验证",
            "极验",
            "人机验证",
            "滑块",
            "Verify you are human",
            "Security verification",
        ),
    ),
    (
        "risk_control",
        (
            "账号异常",
            "访问频率过快",
            "操作过于频繁",
            "网络环境异常",
        ),
    ),
    (
        "login",
        (
            "请登录",
            "手机号登录",
            "一键登录",
            "验证码登录",
            "扫码登录",
            "登录后查看",
            "Sign in",
        ),
    ),
]

TOP_CHROME_EXACT = {
    "推荐",
    "附近",
    "最新",
    "筛选",
    "综合",
    "全职",
    "兼职",
    "职位",
    "公司",
    "关注",
    "搜索",
    "BOSS直聘",
    "前程无忧",
    "51Job",
    "猎聘",
    "智联招聘",
    "LinkedIn",
    "+",
    "Q",
}

BOTTOM_NAV_EXACT = {
    "职位",
    "发现",
    "消息",
    "我的",
    "首页",
    "有了",
    "职言",
    "人脉",
    "简历",
    "投递",
    "视频",
    "Home",
    "My Network",
    "Post",
    "Notifications",
    "Jobs",
    "Messaging",
}

STATUS_CLOCK_RE = re.compile(r"^\d{1,2}:\d{2}$")


def clamp(val: float, lo: float, hi: float) -> float:
    if not math.isfinite(val):
        return lo
    return max(lo, min(hi, val))


def load_image_bgr(path: str) -> np.ndarray | None:
    if not path or not os.path.isfile(path):
        return None
    if HAS_CV2:
        raw = np.fromfile(path, dtype=np.uint8)
        if raw.size == 0:
            return None
        img = cv2.imdecode(raw, cv2.IMREAD_COLOR)
        return img
    if HAS_PIL:
        with Image.open(path) as pil_img:
            rgb = np.asarray(pil_img.convert("RGB"), dtype=np.uint8)
            return rgb[:, :, ::-1].copy()
    return None


def load_image_gray(path: str) -> np.ndarray | None:
    if not path or not os.path.isfile(path):
        return None
    if HAS_CV2:
        raw = np.fromfile(path, dtype=np.uint8)
        if raw.size == 0:
            return None
        return cv2.imdecode(raw, cv2.IMREAD_GRAYSCALE)
    if HAS_PIL:
        with Image.open(path) as pil_img:
            return np.asarray(pil_img.convert("L"), dtype=np.uint8)
    return None


def resize_gray(gray: np.ndarray, out_w: int, out_h: int) -> np.ndarray:
    out_w = max(16, int(out_w))
    out_h = max(16, int(out_h))
    if gray.shape[1] == out_w and gray.shape[0] == out_h:
        return gray
    if HAS_CV2:
        return cv2.resize(gray, (out_w, out_h), interpolation=cv2.INTER_AREA)
    if HAS_PIL:
        pil_img = Image.fromarray(gray)
        return np.asarray(pil_img.resize((out_w, out_h), Image.Resampling.BILINEAR), dtype=np.uint8)
    ys = np.linspace(0, gray.shape[0] - 1, out_h).astype(np.int32)
    xs = np.linspace(0, gray.shape[1] - 1, out_w).astype(np.int32)
    return gray[np.ix_(ys, xs)]


def crop_vertical_band(gray: np.ndarray, top_crop: float, bottom_crop: float) -> np.ndarray:
    h, w = gray.shape[:2]
    top_r = clamp(top_crop, 0.0, 0.45)
    bot_r = clamp(bottom_crop, 0.0, 0.45)
    y0 = max(0, min(h - 8, int(round(h * top_r))))
    y1 = max(y0 + 8, min(h, int(round(h * (1.0 - bot_r)))))
    x0 = max(0, int(round(w * 0.04)))
    x1 = max(x0 + 8, min(w, int(round(w * 0.96))))
    return gray[y0:y1, x0:x1]


def handle_health() -> dict[str, Any]:
    return {
        "ok": True,
        "opencvVersion": getattr(cv2, "__version__", None) if HAS_CV2 else None,
        "numpyVersion": np.__version__,
    }


def handle_stability(req: dict[str, Any]) -> dict[str, Any]:
    prev_path = str(req.get("prevPath") or "")
    curr_path = str(req.get("currPath") or "")
    top_crop = float(req.get("topCrop", 0.12))
    bottom_crop = float(req.get("bottomCrop", 0.10))
    threshold = float(req.get("threshold", 0.012))

    prev_gray = load_image_gray(prev_path)
    curr_gray = load_image_gray(curr_path)
    if prev_gray is None or curr_gray is None:
        return {"ok": False, "error": "image_load_failed"}

    prev_band = crop_vertical_band(prev_gray, top_crop, bottom_crop)
    curr_band = crop_vertical_band(curr_gray, top_crop, bottom_crop)

    target_w = 240
    aspect = prev_band.shape[0] / max(1.0, float(prev_band.shape[1]))
    target_h = max(32, int(round(target_w * aspect)))

    a = resize_gray(prev_band, target_w, target_h).astype(np.float32)
    b = resize_gray(curr_band, target_w, target_h).astype(np.float32)

    abs_diff = np.abs(a - b)
    diff_score = float(np.mean(abs_diff) / 255.0)
    changed_ratio = float(np.mean(abs_diff > 15.0))

    return {
        "ok": True,
        "stable": bool(diff_score <= threshold),
        "diffScore": round(diff_score, 5),
        "changedRatio": round(changed_ratio, 5),
    }


def handle_scroll_delta(req: dict[str, Any]) -> dict[str, Any]:
    prev_path = str(req.get("prevPath") or "")
    curr_path = str(req.get("currPath") or "")
    top_crop = float(req.get("topCrop", 0.14))
    bottom_crop = float(req.get("bottomCrop", 0.12))

    prev_gray = load_image_gray(prev_path)
    curr_gray = load_image_gray(curr_path)
    if prev_gray is None or curr_gray is None:
        return {"ok": False, "error": "image_load_failed"}

    target_w = 300
    full_aspect = prev_gray.shape[0] / max(1.0, float(prev_gray.shape[1]))
    full_h = max(120, int(round(target_w * full_aspect)))

    prev_std = resize_gray(prev_gray, target_w, full_h)
    curr_std = resize_gray(curr_gray, target_w, full_h)

    prev_strip = crop_vertical_band(prev_std, top_crop, bottom_crop)
    curr_strip = crop_vertical_band(curr_std, top_crop, bottom_crop)
    strip_h, strip_w = prev_strip.shape[:2]

    diff_score = float(np.mean(np.abs(prev_strip.astype(np.float32) - curr_strip.astype(np.float32))) / 255.0)

    if diff_score < 0.0025:
        return {
            "ok": True,
            "deltaYNorm": 0.0,
            "confidence": 0.99,
            "reachedBottom": True,
            "diffScore": round(diff_score, 5),
        }

    pc_shift_px = 0.0
    pc_resp = 0.0
    if HAS_CV2 and strip_h >= 32 and strip_w >= 32:
        f_prev = prev_strip.astype(np.float32)
        f_curr = curr_strip.astype(np.float32)
        f_prev -= float(np.mean(f_prev))
        f_curr -= float(np.mean(f_curr))
        hann = cv2.createHanningWindow((strip_w, strip_h), cv2.CV_32F)
        ( _dx, dy), resp = cv2.phaseCorrelate(f_prev, f_curr, hann)
        # In phaseCorrelate(prev, curr), dy < 0 means curr content moved UP (scrolled down)
        pc_shift_px = float(-dy)
        pc_resp = float(clamp(resp, 0.0, 1.0))

    best_tpl_shift = 0.0
    best_tpl_conf = -1.0
    anchor_ranges = [(0.20, 0.36), (0.42, 0.58), (0.64, 0.80)]

    for r0, r1 in anchor_ranges:
        ty0 = max(0, int(round(strip_h * r0)))
        ty1 = min(strip_h, max(ty0 + 16, int(round(strip_h * r1))))
        if ty1 > strip_h or (ty1 - ty0) >= strip_h - 4:
            continue
        tpl = prev_strip[ty0:ty1, :]
        if float(np.std(tpl)) < 5.0:
            continue
        if HAS_CV2:
            res = cv2.matchTemplate(curr_strip, tpl, cv2.TM_CCOEFF_NORMED)
            _min_v, max_v, _min_l, max_l = cv2.minMaxLoc(res)
            conf = float(max_v)
            matched_y0 = int(max_l[1])
        else:
            tpl_f = tpl.astype(np.float32) - float(np.mean(tpl))
            tpl_norm = float(np.linalg.norm(tpl_f)) + 1e-6
            conf = -1.0
            matched_y0 = ty0
            th = ty1 - ty0
            for cand_y in range(0, strip_h - th + 1, 2):
                win = curr_strip[cand_y : cand_y + th, :].astype(np.float32)
                win -= float(np.mean(win))
                score = float(np.sum(tpl_f * win) / (tpl_norm * (float(np.linalg.norm(win)) + 1e-6)))
                if score > conf:
                    conf = score
                    matched_y0 = cand_y
        if conf > best_tpl_conf:
            best_tpl_conf = conf
            best_tpl_shift = float(ty0 - matched_y0)

    if best_tpl_conf >= 0.55:
        if HAS_CV2 and abs(best_tpl_shift - pc_shift_px) <= 10.0 and pc_resp >= 0.15:
            scroll_px = 0.65 * best_tpl_shift + 0.35 * pc_shift_px
        else:
            scroll_px = best_tpl_shift
        confidence = clamp(best_tpl_conf, 0.0, 1.0)
    elif diff_score < 0.018:
        scroll_px = 0.0
        confidence = clamp(max(best_tpl_conf, 0.90), 0.0, 1.0)
    else:
        # Full-page swipe where visible content completely changed
        scroll_px = pc_shift_px if abs(pc_shift_px) >= 6.0 else float(strip_h * 0.45)
        confidence = clamp(max(pc_resp, best_tpl_conf, 0.35), 0.0, 1.0)

    delta_y_norm = float(scroll_px / float(full_h))
    reached_bottom = bool(abs(delta_y_norm) < 0.015 and diff_score < 0.018)

    return {
        "ok": True,
        "deltaYNorm": round(delta_y_norm, 5),
        "confidence": round(confidence, 4),
        "reachedBottom": reached_bottom,
        "diffScore": round(diff_score, 5),
    }


def has_salary_token(text: str) -> bool:
    if not text:
        return False
    for pat in SALARY_PATTERNS:
        if pat.search(text):
            return True
    return False


def detect_opencv_dividers(
    img_bgr: np.ndarray | None,
    top_crop: float,
    bottom_crop: float,
) -> list[float]:
    if img_bgr is None:
        return []
    h, w = img_bgr.shape[:2]
    if h < 120 or w < 80:
        return []

    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY) if HAS_CV2 else np.mean(img_bgr, axis=2).astype(np.uint8)
    y0 = max(0, int(round(h * clamp(top_crop, 0.05, 0.35))))
    y1 = min(h, int(round(h * (1.0 - clamp(bottom_crop, 0.04, 0.25)))))
    x0 = max(0, int(round(w * 0.06)))
    x1 = min(w, int(round(w * 0.94)))
    if y1 - y0 < 40 or x1 - x0 < 40:
        return []

    roi = gray[y0:y1, x0:x1].astype(np.float32)
    row_mean = np.mean(roi, axis=1)
    row_std = np.std(roi, axis=1)

    if HAS_CV2:
        gx = np.abs(cv2.Sobel(roi, cv2.CV_32F, 1, 0, ksize=3))
        gy = np.abs(cv2.Sobel(roi, cv2.CV_32F, 0, 1, ksize=3))
        row_energy = np.mean(gx + gy, axis=1)
    else:
        dx = np.abs(np.diff(roi, axis=1, prepend=roi[:, :1]))
        dy = np.abs(np.diff(roi, axis=0, prepend=roi[:1, :]))
        row_energy = np.mean(dx + dy, axis=1)

    win_half = max(20, int(round(h * 0.08)))
    padded_mean = np.pad(row_mean, (win_half, win_half), mode="edge")
    local_bg = np.array(
        [np.median(padded_mean[i : i + 2 * win_half + 1]) for i in range(len(row_mean))],
        dtype=np.float32,
    )
    luma_shift = np.abs(row_mean - local_bg)

    # Inter-card separator rows: horizontally uniform across full card width AND either:
    # (a) a distinct gap band between cards (luma differs from card surface), or
    # (b) a 1-2px hairline divider flanked above & below by quiet card padding (not text glyphs).
    vert_step = np.abs(np.diff(row_mean, prepend=row_mean[:1]))
    is_quiet = (row_std < 9.5) & (row_energy < 14.0)
    is_band = is_quiet & (luma_shift >= 3.2)
    is_hairline_raw = (row_std < 8.5) & (vert_step >= 2.8)

    n = len(row_mean)
    is_hairline = np.zeros(n, dtype=bool)
    for i in np.where(is_hairline_raw)[0]:
        up_lo, up_hi = max(0, i - 5), max(0, i - 1)
        dn_lo, dn_hi = min(n, i + 2), min(n, i + 6)
        if up_hi > up_lo and dn_hi > dn_lo:
            if float(np.median(row_std[up_lo:up_hi])) < 9.5 and float(np.median(row_std[dn_lo:dn_hi])) < 9.5:
                is_hairline[i] = True

    mask = is_band | is_hairline

    dividers: list[float] = []
    min_gap_norm = 0.08
    idx = 0
    while idx < n:
        if not mask[idx]:
            idx += 1
            continue
        end = idx + 1
        while end < n and mask[end]:
            end += 1
        run_len = end - idx
        min_band_px = max(3, int(round(h * 0.007)))
        if (run_len >= min_band_px and np.any(is_band[idx:end])) or np.any(is_hairline[idx:end]):
            mid_y = (y0 + (idx + end - 1) * 0.5) / float(h)
            if not dividers or (mid_y - dividers[-1]) >= min_gap_norm:
                dividers.append(round(float(mid_y), 4))
        idx = end

    return dividers


def detect_human_gate(
    blocks: list[dict[str, Any]],
    img_bgr: np.ndarray | None,
    has_job_cards: bool,
) -> dict[str, Any] | None:
    joined_lines = [str(b.get("text") or "").strip() for b in blocks if str(b.get("text") or "").strip()]
    for reason, keywords in GATE_RULES:
        for line in joined_lines:
            lower_line = line.lower()
            for kw in keywords:
                if kw.lower() in lower_line:
                    if kw == "Sign in" and len(line) > 36:
                        continue
                    if kw == "滑块" and ("滑块" not in line or has_job_cards):
                        continue
                    return {
                        "reason": reason,
                        "matchedText": line[:80],
                        "confidence": 0.96,
                    }

    # Secondary visual check: centered bright modal dialog over dimmed dark backdrop when no job cards exist
    if img_bgr is not None and not has_job_cards:
        h, w = img_bgr.shape[:2]
        if h >= 200 and w >= 120:
            gray = (
                cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
                if HAS_CV2
                else np.mean(img_bgr, axis=2).astype(np.float32)
            )
            top_scrim = gray[int(h * 0.12) : int(h * 0.24), int(w * 0.10) : int(w * 0.90)]
            bot_scrim = gray[int(h * 0.78) : int(h * 0.90), int(w * 0.10) : int(w * 0.90)]
            center_box = gray[int(h * 0.32) : int(h * 0.68), int(w * 0.12) : int(w * 0.88)]
            if top_scrim.size > 0 and bot_scrim.size > 0 and center_box.size > 0:
                outer_mean = 0.5 * (float(np.mean(top_scrim)) + float(np.mean(bot_scrim)))
                outer_std = 0.5 * (float(np.std(top_scrim)) + float(np.std(bot_scrim)))
                center_mean = float(np.mean(center_box))
                if outer_mean < 80.0 and outer_std < 22.0 and center_mean > 175.0 and (center_mean - outer_mean) > 100.0:
                    return {
                        "reason": "captcha",
                        "matchedText": "visual_modal_overlay",
                        "confidence": 0.86,
                    }

    return None


def is_header_or_footer_chrome(
    block: dict[str, Any],
    top_crop: float,
    bottom_crop: float,
    first_salary_y0: float | None,
) -> bool:
    text = str(block.get("text") or "").strip()
    if not text:
        return True
    bbox = block.get("bbox") or [0.0, 0.0, 0.0, 0.0]
    y0 = float(bbox[1])
    y1 = float(bbox[3])
    cy = 0.5 * (y0 + y1)

    # Top status bar (clock, carrier, battery, app title)
    if cy < 0.065:
        return True
    if STATUS_CLOCK_RE.match(text) and cy < 0.12:
        return True

    # Bottom navigation tab bar
    if y0 >= (1.0 - max(0.06, bottom_crop * 0.85)):
        compact = text.replace(" ", "")
        if compact in BOTTOM_NAV_EXACT or len(compact) <= 3:
            return True
    if cy >= 0.915:
        return True

    # Top search/filter chrome above the first job card
    effective_top = min(top_crop, (first_salary_y0 - 0.015) if first_salary_y0 is not None else top_crop)
    if cy < max(0.11, effective_top):
        if not has_salary_token(text):
            return True
    if first_salary_y0 is not None and y1 < (first_salary_y0 - 0.012):
        compact = text.replace(" ", "")
        if compact in TOP_CHROME_EXACT or len(compact) <= 6:
            return True

    return False


def render_som_png_base64(img_bgr: np.ndarray, cards: list[dict[str, Any]]) -> str | None:
    h, w = img_bgr.shape[:2]
    canvas = img_bgr.copy()

    if HAS_CV2:
        for card in cards:
            idx_num = int(card["index"]) + 1
            x0, y0, x1, y1 = card["bbox"]
            px0 = max(2, min(w - 4, int(round(x0 * w))))
            py0 = max(2, min(h - 4, int(round(y0 * h))))
            px1 = max(px0 + 4, min(w - 2, int(round(x1 * w))))
            py1 = max(py0 + 4, min(h - 2, int(round(y1 * h))))

            color = (212, 182, 6)  # #06B6D4 in BGR
            cv2.rectangle(canvas, (px0, py0), (px1, py1), color, 2, lineType=cv2.LINE_AA)

            label = f"[{idx_num}]"
            (tw, th), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, 0.52, 2)
            bx1 = min(w - 2, px0 + tw + 12)
            by1 = min(h - 2, py0 + th + 10)
            cv2.rectangle(canvas, (px0, py0), (bx1, by1), color, -1)
            cv2.putText(
                canvas,
                label,
                (px0 + 5, py0 + th + 4),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.52,
                (15, 23, 42),
                2,
                lineType=cv2.LINE_AA,
            )

            tcx, tcy = card["tapCenter"]
            cx_px = int(round(tcx * w))
            cy_px = int(round(tcy * h))
            cv2.circle(canvas, (cx_px, cy_px), 4, (129, 185, 16), -1, lineType=cv2.LINE_AA)

        ok, encoded = cv2.imencode(".png", canvas)
        if not ok:
            return None
        return base64.b64encode(encoded.tobytes()).decode("ascii")

    if HAS_PIL:
        pil_img = Image.fromarray(canvas[:, :, ::-1])
        draw = ImageDraw.Draw(pil_img)
        for card in cards:
            idx_num = int(card["index"]) + 1
            x0, y0, x1, y1 = card["bbox"]
            px0, py0 = int(round(x0 * w)), int(round(y0 * h))
            px1, py1 = int(round(x1 * w)), int(round(y1 * h))
            draw.rectangle([px0, py0, px1, py1], outline=(6, 182, 212), width=2)
            draw.text((px0 + 4, py0 + 2), f"[{idx_num}]", fill=(6, 182, 212))
        buf = io.BytesIO()
        pil_img.save(buf, format="PNG")
        return base64.b64encode(buf.getvalue()).decode("ascii")

    return None


def handle_segment_cards(req: dict[str, Any]) -> dict[str, Any]:
    image_path = str(req.get("imagePath") or "")
    platform = str(req.get("platform") or "boss").strip().lower()
    raw_blocks = req.get("blocks") or []
    top_crop = float(req.get("topCrop", 0.14))
    bottom_crop = float(req.get("bottomCrop", 0.10))
    render_som = bool(req.get("renderSom", False))

    img_bgr = load_image_bgr(image_path) if image_path else None
    divider_ys = detect_opencv_dividers(img_bgr, top_crop, bottom_crop)

    norm_blocks: list[dict[str, Any]] = []
    for i, b in enumerate(raw_blocks):
        if not isinstance(b, dict):
            continue
        text = str(b.get("text") or "").strip()
        if not text:
            continue
        bbox = b.get("bbox")
        if not isinstance(bbox, (list, tuple)) or len(bbox) < 4:
            continue
        x0 = clamp(float(bbox[0]), 0.0, 1.0)
        y0 = clamp(float(bbox[1]), 0.0, 1.0)
        x1 = clamp(float(bbox[2]), x0, 1.0)
        y1 = clamp(float(bbox[3]), y0, 1.0)
        center = b.get("center")
        if isinstance(center, (list, tuple)) and len(center) >= 2:
            cx = clamp(float(center[0]), 0.0, 1.0)
            cy = clamp(float(center[1]), 0.0, 1.0)
        else:
            cx = 0.5 * (x0 + x1)
            cy = 0.5 * (y0 + y1)
        norm_blocks.append(
            {
                "id": int(b.get("id", i + 1)),
                "text": text,
                "confidence": round(float(b.get("confidence", 0.9)), 4),
                "bbox": [round(x0, 4), round(y0, 4), round(x1, 4), round(y1, 4)],
                "center": [round(cx, 4), round(cy, 4)],
            }
        )

    salary_y0s = [
        b["bbox"][1]
        for b in norm_blocks
        if b["bbox"][1] >= 0.12 and b["bbox"][1] <= 0.90 and has_salary_token(b["text"])
    ]
    first_salary_y0 = min(salary_y0s) if salary_y0s else None

    body_blocks = [
        b
        for b in norm_blocks
        if not is_header_or_footer_chrome(b, top_crop, bottom_crop, first_salary_y0)
    ]
    body_blocks.sort(key=lambda b: (b["bbox"][1], b["bbox"][0]))

    # Group blocks into visual horizontal text rows
    rows: list[dict[str, Any]] = []
    for blk in body_blocks:
        bx0, by0, bx1, by1 = blk["bbox"]
        bcy = blk["center"][1]
        if rows:
            prev = rows[-1]
            overlap_y = min(prev["y1"], by1) - max(prev["y0"], by0)
            min_h = max(0.008, min(prev["y1"] - prev["y0"], by1 - by0))
            if abs(bcy - prev["cy"]) <= 0.015 or (overlap_y / min_h) >= 0.45:
                prev["blocks"].append(blk)
                prev["x0"] = min(prev["x0"], bx0)
                prev["y0"] = min(prev["y0"], by0)
                prev["x1"] = max(prev["x1"], bx1)
                prev["y1"] = max(prev["y1"], by1)
                prev["cy"] = 0.5 * (prev["y0"] + prev["y1"])
                continue
        rows.append(
            {
                "blocks": [blk],
                "x0": bx0,
                "y0": by0,
                "x1": bx1,
                "y1": by1,
                "cy": bcy,
            }
        )

    for r in rows:
        r["blocks"].sort(key=lambda b: b["bbox"][0])
        r["lineText"] = " ".join(b["text"] for b in r["blocks"]).strip()
        r["hasSalary"] = any(has_salary_token(b["text"]) for b in r["blocks"])
        r["hasRightSalary"] = any(
            has_salary_token(b["text"]) and (b["bbox"][0] >= 0.48 or b["bbox"][2] >= 0.78)
            for b in r["blocks"]
        )

    row_gaps = [
        max(0.0, rows[i]["y0"] - rows[i - 1]["y1"])
        for i in range(1, len(rows))
    ]
    small_gaps = [g for g in row_gaps if g < 0.025]
    median_intra_gap = float(np.median(small_gaps)) if small_gaps else 0.011

    card_groups: list[list[dict[str, Any]]] = []
    cur_group: list[dict[str, Any]] = []
    cur_has_salary = False

    for idx, row in enumerate(rows):
        if not cur_group:
            cur_group = [row]
            cur_has_salary = bool(row["hasSalary"])
            continue

        prev_row = cur_group[-1]
        gap = row["y0"] - prev_row["y1"]
        has_cv_divider = any(
            (prev_row["y1"] - 0.006) <= dy <= (row["y0"] + 0.006)
            for dy in divider_ys
        )

        # Invariant: a single job card has at most ONE salary row.
        starts_new_by_salary = bool(
            (row["hasRightSalary"] and (cur_has_salary or len(cur_group) >= 2))
            or (row["hasSalary"] and cur_has_salary)
        )
        large_gap_threshold = max(0.023, median_intra_gap * 2.15)
        starts_new_by_divider_and_gap = bool(has_cv_divider and gap >= max(0.014, median_intra_gap * 1.35) and len(cur_group) >= 2)
        starts_new_by_large_gap = bool(gap >= large_gap_threshold and len(cur_group) >= 2)

        # LinkedIn cards often omit salary; split on footer cue + gap/divider
        prev_text_lower = prev_row["lineText"].lower()
        linkedin_footer_cue = platform == "linkedin" and any(
            cue in prev_text_lower
            for cue in ("ago", "easy apply", "promoted", "actively recruiting", "刚刚", "天前", "周前", "小时前")
        )
        starts_new_linkedin = bool(linkedin_footer_cue and (has_cv_divider or gap >= 0.016))

        if starts_new_by_salary or starts_new_by_divider_and_gap or starts_new_by_large_gap or starts_new_linkedin:
            card_groups.append(cur_group)
            cur_group = [row]
            cur_has_salary = bool(row["hasSalary"])
        else:
            cur_group.append(row)
            if row["hasSalary"]:
                cur_has_salary = True

    if cur_group:
        card_groups.append(cur_group)

    cards: list[dict[str, Any]] = []
    for group in card_groups:
        grp_blocks = [b for r in group for b in r["blocks"]]
        ocr_lines = [r["lineText"] for r in group if r["lineText"] and r["lineText"] != "×"]
        if not ocr_lines:
            continue
        joined = " ".join(ocr_lines)
        # Skip single-token noise fragments that have neither a title-length text nor salary
        if len(ocr_lines) == 1 and not has_salary_token(joined) and len(joined) < 6:
            continue

        x0 = clamp(min(b["bbox"][0] for b in grp_blocks) - 0.008, 0.0, 1.0)
        y0 = clamp(min(b["bbox"][1] for b in grp_blocks) - 0.006, 0.0, 1.0)
        x1 = clamp(max(b["bbox"][2] for b in grp_blocks) + 0.008, x0, 1.0)
        y1 = clamp(max(b["bbox"][3] for b in grp_blocks) + 0.006, y0, 1.0)

        # Place tapCenter safely over card title/body (avoiding right-edge 'x' dismiss icon)
        tap_x = clamp(x0 + (x1 - x0) * 0.42, 0.25, 0.62)
        tap_y = clamp(y0 + (y1 - y0) * 0.36, y0 + 0.01, y1 - 0.01)

        cards.append(
            {
                "index": len(cards),
                "bbox": [round(x0, 4), round(y0, 4), round(x1, 4), round(y1, 4)],
                "tapCenter": [round(tap_x, 4), round(tap_y, 4)],
                "ocrLines": ocr_lines,
                "blocks": grp_blocks,
            }
        )

    has_salary_cards = any(has_salary_token(" ".join(c["ocrLines"])) for c in cards)
    human_gate = detect_human_gate(norm_blocks, img_bgr, has_job_cards=(len(cards) >= 2 or has_salary_cards))

    out: dict[str, Any] = {
        "ok": True,
        "platform": platform,
        "cardCount": len(cards),
        "cards": cards,
        "humanGate": human_gate,
        "dividerYs": divider_ys,
    }

    if render_som and img_bgr is not None:
        som_b64 = render_som_png_base64(img_bgr, cards)
        if som_b64:
            out["somPngBase64"] = som_b64

    return out


def prepare_vlm_frame(req: dict[str, Any]) -> dict[str, Any]:
    image_path = str(req.get("imagePath") or "")
    mode = str(req.get("mode") or "stuck_screen")
    raw_candidates = req.get("candidates")
    candidates_in = raw_candidates if isinstance(raw_candidates, list) else []

    img_bgr = load_image_bgr(image_path)
    if img_bgr is None:
        return {"ok": False, "error": "image_load_failed"}

    h, w = img_bgr.shape[:2]
    if h < 40 or w < 40:
        return {"ok": False, "error": "image_too_small"}

    out_candidates: list[dict[str, Any]] = []

    if mode == "home_icons" and not candidates_in:
        # Standard iOS 4x6 Home Screen icon grid (rows y in [0.14..0.81], cols x in [0.15..0.85])
        cols = [0.152, 0.384, 0.616, 0.848]
        rows = [0.148, 0.278, 0.408, 0.538, 0.668, 0.798]
        hsv = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2HSV) if HAS_CV2 else None
        slot_id = 1
        for r_idx, cy in enumerate(rows):
            for c_idx, cx in enumerate(cols):
                x0 = clamp(cx - 0.088, 0.02, 0.98)
                y0 = clamp(cy - 0.044, 0.04, 0.92)
                x1 = clamp(cx + 0.088, x0 + 0.02, 0.98)
                y1 = clamp(cy + 0.044, y0 + 0.02, 0.92)
                px0, py0 = int(round(x0 * w)), int(round(y0 * h))
                px1, py1 = int(round(x1 * w)), int(round(y1 * h))
                patch_bgr = img_bgr[py0:py1, px0:px1]
                sat_mean = 0.0
                teal_ratio = 0.0
                blue_ratio = 0.0
                orange_ratio = 0.0
                if hsv is not None and patch_bgr.size > 0:
                    patch_hsv = hsv[py0:py1, px0:px1]
                    hh = patch_hsv[:, :, 0]
                    ss = patch_hsv[:, :, 1]
                    vv = patch_hsv[:, :, 2]
                    sat_mean = float(np.mean(ss))
                    vivid = (ss >= 65) & (vv >= 55)
                    total_px = max(1, hh.size)
                    # OpenCV Hue range is [0..179]: teal/cyan ~ [78..102], blue ~ [98..126], orange/gold ~ [6..26]
                    teal_ratio = float(np.sum(vivid & (hh >= 78) & (hh <= 102))) / total_px
                    blue_ratio = float(np.sum(vivid & (hh >= 98) & (hh <= 126))) / total_px
                    orange_ratio = float(np.sum(vivid & (hh >= 6) & (hh <= 26))) / total_px
                out_candidates.append(
                    {
                        "id": slot_id,
                        "row": r_idx + 1,
                        "col": c_idx + 1,
                        "bbox": [round(x0, 4), round(y0, 4), round(x1, 4), round(y1, 4)],
                        "center": [round(cx, 4), round(cy, 4)],
                        "satMean": round(sat_mean, 2),
                        "tealRatio": round(teal_ratio, 4),
                        "blueRatio": round(blue_ratio, 4),
                        "orangeRatio": round(orange_ratio, 4),
                    }
                )
                slot_id += 1
    else:
        for idx, item in enumerate(candidates_in):
            if not isinstance(item, dict):
                continue
            cid = int(item.get("id") or (idx + 1))
            bbox = item.get("bbox")
            center = item.get("center")
            if isinstance(bbox, list) and len(bbox) >= 4:
                x0 = clamp(float(bbox[0]), 0.0, 1.0)
                y0 = clamp(float(bbox[1]), 0.0, 1.0)
                x1 = clamp(float(bbox[2]), x0, 1.0)
                y1 = clamp(float(bbox[3]), y0, 1.0)
            elif isinstance(center, list) and len(center) >= 2:
                cx_f = clamp(float(center[0]), 0.0, 1.0)
                cy_f = clamp(float(center[1]), 0.0, 1.0)
                x0 = clamp(cx_f - 0.05, 0.0, 1.0)
                y0 = clamp(cy_f - 0.025, 0.0, 1.0)
                x1 = clamp(cx_f + 0.05, x0, 1.0)
                y1 = clamp(cy_f + 0.025, y0, 1.0)
            else:
                continue
            cx = clamp(float(center[0]), 0.0, 1.0) if isinstance(center, list) and len(center) >= 2 else 0.5 * (x0 + x1)
            cy = clamp(float(center[1]), 0.0, 1.0) if isinstance(center, list) and len(center) >= 2 else 0.5 * (y0 + y1)
            out_candidates.append(
                {
                    "id": cid,
                    "label": str(item.get("label") or ""),
                    "bbox": [round(x0, 4), round(y0, 4), round(x1, 4), round(y1, 4)],
                    "center": [round(cx, 4), round(cy, 4)],
                }
            )

    scale = min(1.0, 336.0 / float(w), 728.0 / float(h))
    out_w = max(120, int(round(w * scale)))
    out_h = max(200, int(round(h * scale)))

    if HAS_PIL:
        rgb = img_bgr[:, :, ::-1]
        pil_img = Image.fromarray(rgb).resize((out_w, out_h), Image.Resampling.BILINEAR)
        draw = ImageDraw.Draw(pil_img)
        font = None
        if hasattr(Image, "truetype"):
            pass
        try:
            from PIL import ImageFont  # type: ignore

            for font_path in (
                "/System/Library/Fonts/Helvetica.ttc",
                "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
            ):
                if os.path.exists(font_path):
                    font = ImageFont.truetype(font_path, 14)
                    break
        except Exception:
            font = None

        for cand in out_candidates:
            bx0, by0, bx1, by1 = cand["bbox"]
            rx0 = int(round(bx0 * out_w))
            ry0 = int(round(by0 * out_h))
            rx1 = int(round(bx1 * out_w))
            ry1 = int(round(by1 * out_h))
            color = (220, 38, 38) if mode == "home_icons" else (16, 185, 129)
            draw.rectangle([rx0, ry0, rx1, ry1], outline=color, width=2)
            tag = str(cand["id"])
            tw = 16 if len(tag) == 1 else 24
            th = 17
            tx0 = max(0, min(out_w - tw, rx0))
            ty0 = max(0, ry0 - th if ry0 >= th + 2 else ry0)
            draw.rectangle([tx0, ty0, tx0 + tw, ty0 + th], fill=color, outline=(255, 255, 255), width=1)
            draw.text((tx0 + 3, ty0 + 1), tag, fill=(255, 255, 255), font=font)

        buf = io.BytesIO()
        pil_img.save(buf, format="JPEG", quality=88)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        return {
            "ok": True,
            "mimeType": "image/jpeg",
            "width": out_w,
            "height": out_h,
            "imageBase64": b64,
            "candidates": out_candidates,
        }

    if HAS_CV2:
        resized = cv2.resize(img_bgr, (out_w, out_h), interpolation=cv2.INTER_AREA)
        for cand in out_candidates:
            bx0, by0, bx1, by1 = cand["bbox"]
            rx0, ry0 = int(round(bx0 * out_w)), int(round(by0 * out_h))
            rx1, ry1 = int(round(bx1 * out_w)), int(round(by1 * out_h))
            bgr_col = (38, 38, 220) if mode == "home_icons" else (129, 185, 16)
            cv2.rectangle(resized, (rx0, ry0), (rx1, ry1), bgr_col, 2)
            cv2.putText(
                resized,
                str(cand["id"]),
                (rx0 + 2, max(14, ry0 + 14)),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.48,
                (255, 255, 255),
                2,
            )
        ok_enc, enc = cv2.imencode(".jpg", resized, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
        if ok_enc:
            return {
                "ok": True,
                "mimeType": "image/jpeg",
                "width": out_w,
                "height": out_h,
                "imageBase64": base64.b64encode(enc.tobytes()).decode("ascii"),
                "candidates": out_candidates,
            }

    return {"ok": False, "error": "no_image_encoder"}


def handle_request(req: Any) -> dict[str, Any]:
    if not isinstance(req, dict):
        return {"ok": False, "error": "invalid_payload"}

    cmd = str(req.get("cmd") or req.get("op") or "").strip()
    try:
        if cmd == "health":
            return handle_health()
        if cmd == "stability":
            return handle_stability(req)
        if cmd == "scroll-delta":
            return handle_scroll_delta(req)
        if cmd == "segment-cards":
            return handle_segment_cards(req)
        if cmd == "prepare-vlm-frame":
            return prepare_vlm_frame(req)
        return {"ok": False, "error": f"unknown_cmd: {cmd}"}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def run_daemon() -> int:
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            payload = json.loads(line)
        except Exception as exc:
            resp: dict[str, Any] = {"ok": False, "error": f"invalid_json: {exc}"}
            sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
            sys.stdout.flush()
            continue

        req_id = payload.get("id") if isinstance(payload, dict) and "id" in payload else None
        resp = handle_request(payload)
        if req_id is not None:
            resp = {"id": req_id, **resp}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    return 0


def main() -> int:
    if "--daemon" in sys.argv[1:]:
        return run_daemon()

    raw_in = sys.stdin.read()
    if not raw_in or not raw_in.strip():
        print(json.dumps({"ok": False, "error": "empty_stdin"}, ensure_ascii=False))
        return 1

    try:
        req = json.loads(raw_in)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"invalid_json: {exc}"}, ensure_ascii=False))
        return 1

    res = handle_request(req)
    print(json.dumps(res, ensure_ascii=False))
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
