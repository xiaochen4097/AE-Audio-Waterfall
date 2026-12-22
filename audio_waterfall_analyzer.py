#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Audio Waterfall Analyzer for After Effects
==========================================
Decodes any audio/video file via FFmpeg, computes perceptually optimized STFT
frequency spectra (Mel / Log / Hybrid / Linear scale, spectral tilt compensation,
robust dB dynamic range, asymmetric attack/release smoothing), and exports:
  1. spectrogram_raw.png   - Full-duration high-res lossless grayscale strip for 2D Waterfall
  2. waterfall_data.json   - Compact 10-bit encoded spectrum & energy data for 3D Ridges
  3. audio_ae.wav          - Optional lossless WAV proxy for formats AE cannot import (e.g. FLAC)

Supports either:
  - --job <utf8_job.json>  (recommended when called from After Effects ExtendScript on Windows)
  - Direct CLI flags (--input, --out-dir, ...)
"""

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

try:
    from scipy.ndimage import gaussian_filter1d
    HAS_SCIPY = True
except Exception:
    HAS_SCIPY = False


AE_NATIVE_AUDIO_EXTS = {
    ".wav", ".aif", ".aiff", ".mp3", ".m4a", ".aac",
    ".mp4", ".mov", ".m4v", ".avi", ".wmv", ".mpg", ".mpeg"
}

ENC_BASE = 256   # U+0100 (safe BMP non-ASCII, no JSON escaping needed, 1 UTF-16 code unit in JS)
ENC_MAX = 1023   # 10-bit precision: U+0100 .. U+04FF


def _find_ffmpeg(custom_path=None):
    if custom_path and os.path.isfile(custom_path):
        return custom_path
    found = shutil.which("ffmpeg")
    if found:
        return found
    common = [
        r"C:\ProgramData\chocolatey\bin\ffmpeg.exe",
        r"C:\ffmpeg\bin\ffmpeg.exe",
        "/usr/local/bin/ffmpeg",
        "/opt/homebrew/bin/ffmpeg",
        "/usr/bin/ffmpeg",
    ]
    for p in common:
        if os.path.isfile(p):
            return p
    raise FileNotFoundError(
        "未找到 ffmpeg。请安装 FFmpeg 并将其加入系统 PATH，或在面板中指定 ffmpeg 路径。"
    )


def _decode_audio_ffmpeg(audio_path, sample_rate, ffmpeg_exe, start_sec=0.0, duration_sec=0.0):
    cmd = [ffmpeg_exe, "-nostdin", "-v", "error"]
    if start_sec and start_sec > 0:
        cmd += ["-ss", f"{float(start_sec):.6f}"]
    cmd += ["-i", str(audio_path)]
    if duration_sec and duration_sec > 0:
        cmd += ["-t", f"{float(duration_sec):.6f}"]
    cmd += [
        "-vn",
        "-ac", "1",
        "-ar", str(int(sample_rate)),
        "-f", "f32le",
        "pipe:1",
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg 解码失败 (code {proc.returncode}): {err}")
    samples = np.frombuffer(proc.stdout, dtype=np.float32)
    if samples.size == 0:
        raise RuntimeError("解码结果为空：音频文件可能不包含有效音轨或时长为 0。")
    return samples


def _transcode_ae_wav(audio_path, wav_out_path, ffmpeg_exe, start_sec=0.0, duration_sec=0.0, wav_sr=44100):
    wav_sr_eff = max(22050, min(96000, int(wav_sr)))
    cmd = [ffmpeg_exe, "-nostdin", "-y", "-v", "error"]
    if start_sec and start_sec > 0:
        cmd += ["-ss", f"{float(start_sec):.6f}"]
    cmd += ["-i", str(audio_path)]
    if duration_sec and duration_sec > 0:
        cmd += ["-t", f"{float(duration_sec):.6f}"]
    cmd += [
        "-vn",
        "-acodec", "pcm_s16le",
        "-ar", str(wav_sr_eff),
        str(wav_out_path),
    ]
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg 生成 WAV 代理失败: {err}")


def _hz_to_mel(hz):
    return 2595.0 * np.log10(1.0 + hz / 700.0)


def _mel_to_hz(mel):
    return 700.0 * (10.0 ** (mel / 2595.0) - 1.0)


def _make_freq_grid(n_bins, f_min, f_max, scale="mel"):
    """Return center frequencies (n_bins,) and normalized position mapper hz -> [0, 1]."""
    f_min = max(10.0, float(f_min))
    f_max = max(f_min + 50.0, float(f_max))
    scale = (scale or "mel").lower()
    u = np.linspace(0.0, 1.0, int(n_bins), dtype=np.float64)

    if scale == "linear":
        centers = f_min + u * (f_max - f_min)
        def hz_to_norm(hz):
            return (hz - f_min) / (f_max - f_min)
    elif scale == "log":
        log_min, log_max = math.log(f_min), math.log(f_max)
        centers = np.exp(log_min + u * (log_max - log_min))
        def hz_to_norm(hz):
            return (math.log(hz) - log_min) / (log_max - log_min)
    elif scale == "hybrid":
        # Musical perceptual scale (Bark/ERB-inspired log(1 + f/120)):
        # ~20% bass (30-250Hz), ~24% low-mid (250-1kHz), ~29% vocal/presence (1-4kHz), ~27% air (4-14kHz)
        k_break = 120.0
        w_min = math.log(1.0 + f_min / k_break)
        w_max = math.log(1.0 + f_max / k_break)
        centers = k_break * (np.exp(w_min + u * (w_max - w_min)) - 1.0)
        def hz_to_norm(hz):
            return (math.log(1.0 + hz / k_break) - w_min) / (w_max - w_min)
    else:  # "mel"
        mel_min, mel_max = float(_hz_to_mel(f_min)), float(_hz_to_mel(f_max))
        centers = _mel_to_hz(mel_min + u * (mel_max - mel_min))
        def hz_to_norm(hz):
            return (float(_hz_to_mel(hz)) - mel_min) / (mel_max - mel_min)

    return centers, hz_to_norm


def _build_filterbank(fft_freqs, centers):
    """
    Build a smooth, unit-gain-normalized matrix M of shape (len(centers), len(fft_freqs)).
    Uses triangular integration where bin width covers multiple FFT bins, and seamlessly
    falls back to linear interpolation in the low bass where target spacing < FFT bin spacing.
    Eliminates bass stair-stepping completely!
    """
    n_out = len(centers)
    n_fft_bins = len(fft_freqs)
    df = float(fft_freqs[1] - fft_freqs[0])
    f_max_fft = float(fft_freqs[-1])

    # Compute bin edges via midpoints
    edges = np.empty(n_out + 2, dtype=np.float64)
    edges[1:-1] = centers
    edges[0] = max(0.0, centers[0] - (centers[1] - centers[0]))
    edges[-1] = min(f_max_fft, centers[-1] + (centers[-1] - centers[-2]))

    fb = np.zeros((n_out, n_fft_bins), dtype=np.float32)

    for k in range(n_out):
        f_l = edges[k]
        f_c = edges[k + 1]
        f_r = edges[k + 2]

        # How many FFT bins lie strictly inside (f_l, f_r)?
        i_start = int(math.ceil(f_l / df))
        i_end = int(math.floor(f_r / df))
        i_start = max(0, min(n_fft_bins - 1, i_start))
        i_end = max(0, min(n_fft_bins - 1, i_end))

        if (f_r - f_l) >= 2.2 * df and i_end > i_start:
            # Smooth triangular filter over FFT bins
            idx = np.arange(i_start, i_end + 1)
            f_slice = fft_freqs[idx]
            w = np.zeros_like(f_slice, dtype=np.float64)
            left_mask = (f_slice >= f_l) & (f_slice <= f_c)
            right_mask = (f_slice > f_c) & (f_slice <= f_r)
            if f_c > f_l:
                w[left_mask] = (f_slice[left_mask] - f_l) / (f_c - f_l)
            if f_r > f_c:
                w[right_mask] = (f_r - f_slice[right_mask]) / (f_r - f_c)
            s = w.sum()
            if s > 1e-12:
                fb[k, idx] = (w / s).astype(np.float32)
                continue

        # Narrow low-frequency bin: continuous linear interpolation between adjacent FFT bins
        pos = np.clip(f_c / df, 0.0, n_fft_bins - 1.000001)
        i0 = int(math.floor(pos))
        i1 = min(n_fft_bins - 1, i0 + 1)
        frac = pos - i0
        fb[k, i0] = float(1.0 - frac)
        fb[k, i1] += float(frac)

    return fb


def _compute_projected_stft(samples, sample_rate, n_fft, target_fps, fb_2d_T, fb_3d_T=None):
    """
    Memory-efficient streaming STFT + filterbank projection.
    Computes exact frame-centered Hann-windowed FFT magnitudes at t_i = i / target_fps
    and projects directly onto 2D (& optional 3D) filterbanks inside each chunk,
    keeping peak RAM low even for n_fft=32768 and sample_rate=192000 Hz!
    """
    duration = len(samples) / float(sample_rate)
    n_frames = max(1, int(math.ceil(duration * target_fps)))
    n_fft = int(n_fft)
    half = n_fft // 2

    padded = np.pad(samples, (half, half), mode="constant")
    window = np.hanning(n_fft).astype(np.float32)
    win_norm = np.float32(2.0 / float(np.sum(window)))

    frame_starts = np.round(np.arange(n_frames, dtype=np.float64) * (sample_rate / float(target_fps))).astype(np.int64)
    max_start = len(padded) - n_fft
    frame_starts = np.clip(frame_starts, 0, max_start)

    # Dynamic chunk size keeps per-chunk FFT working memory ~16-32 MB even at n_fft=32768
    chunk_frames = max(64, min(1024, int(4194304 // max(1024, n_fft))))
    offsets = np.arange(n_fft, dtype=np.int64)[None, :]

    spec_2d = np.empty((n_frames, fb_2d_T.shape[1]), dtype=np.float32)
    ridge_at_spec_fps = np.empty((n_frames, fb_3d_T.shape[1]), dtype=np.float32) if fb_3d_T is not None else None

    for start_i in range(0, n_frames, chunk_frames):
        end_i = min(n_frames, start_i + chunk_frames)
        idx = frame_starts[start_i:end_i, None] + offsets
        frames_mat = padded[idx] * window[None, :]
        spec = np.abs(np.fft.rfft(frames_mat, axis=1)).astype(np.float32) * win_norm
        spec_2d[start_i:end_i] = spec @ fb_2d_T
        if ridge_at_spec_fps is not None:
            ridge_at_spec_fps[start_i:end_i] = spec @ fb_3d_T

    return spec_2d, ridge_at_spec_fps, duration


def _smooth_gaussian_1d(arr, sigma):
    if sigma <= 0.01:
        return arr
    if HAS_SCIPY:
        return gaussian_filter1d(arr, sigma=float(sigma), axis=1, mode="nearest")
    # Pure NumPy fallback
    radius = max(1, int(math.ceil(3.0 * sigma)))
    x = np.arange(-radius, radius + 1, dtype=np.float32)
    k = np.exp(-0.5 * (x / float(sigma)) ** 2)
    k /= k.sum()
    padded = np.pad(arr, ((0, 0), (radius, radius)), mode="edge")
    out = np.zeros_like(arr)
    for i, w in enumerate(k):
        out += w * padded[:, i:i + arr.shape[1]]
    return out


def _temporal_attack_release(arr, attack, release):
    """Apply asymmetric exponential smoothing along time axis (axis=0)."""
    atk = float(np.clip(attack, 0.02, 1.0))
    rel = float(np.clip(release, 0.02, 1.0))
    if atk >= 0.999 and rel >= 0.999:
        return arr
    out = np.empty_like(arr)
    cur = arr[0].copy()
    out[0] = cur
    for i in range(1, arr.shape[0]):
        x = arr[i]
        diff = x - cur
        cur = cur + np.where(diff >= 0.0, atk * diff, rel * diff)
        out[i] = cur
    return out


def _normalize_perceptual(mapped_mag, min_db=-65.0, gamma=1.25, ref_percentile=99.92):
    """Map linear magnitudes to perceptual [0, 1] using robust peak dB reference with soft-knee headroom."""
    # Subsample cleanly for ultra-fast percentile estimation on very high-res spectrograms
    step_r = max(1, mapped_mag.shape[0] // 4096)
    step_c = max(1, mapped_mag.shape[1] // 1024)
    sub = mapped_mag[::step_r, ::step_c]
    nonzero = sub[sub > 1e-8]
    if nonzero.size > 0:
        ref = float(np.percentile(nonzero, ref_percentile))
    else:
        ref = 1.0
    ref = max(ref, 1e-7)

    db = 20.0 * np.log10(np.maximum(mapped_mag, 1e-10) / ref)
    span = max(6.0, -float(min_db))
    lin = np.maximum(0.0, (db - float(min_db)) / span)
    # Soft-knee roll-off above 0.85 prevents flat-topped plateaus on loud chorus peaks!
    norm = np.where(lin <= 0.85, lin, 0.85 + 0.15 * np.tanh((lin - 0.85) / 0.20))
    norm = np.clip(norm, 0.0, 1.0)
    if abs(float(gamma) - 1.0) > 1e-3:
        norm = np.power(norm, float(gamma))
    return norm.astype(np.float32)


def _encode_10bit_row(values_01):
    """Encode 1D float array in [0, 1] into compact BMP Unicode string (U+0100..U+04FF)."""
    q = np.clip(np.rint(values_01 * ENC_MAX), 0, ENC_MAX).astype(np.int32) + ENC_BASE
    return "".join(chr(int(c)) for c in q)


def _build_freq_ticks(f_min, f_max, hz_to_norm):
    candidates = [
        (30, "30Hz"), (50, "50Hz"), (80, "80Hz"), (100, "100Hz"),
        (150, "150Hz"), (250, "250Hz"), (500, "500Hz"),
        (1000, "1kHz"), (2000, "2kHz"), (4000, "4kHz"),
        (8000, "8kHz"), (12000, "12kHz"), (16000, "16kHz"),
        (20000, "20kHz"), (24000, "24kHz"), (32000, "32kHz"),
        (48000, "48kHz"), (64000, "64kHz"),
    ]
    ticks = []
    last_norm = -1.0
    for hz, label in candidates:
        if f_min <= hz <= f_max:
            n = float(hz_to_norm(hz))
            if 0.02 <= n <= 0.98 and (n - last_norm) >= 0.065:
                ticks.append({"hz": hz, "label": label, "norm": round(n, 4)})
                last_norm = n
    return ticks


def _sanitize_name(name):
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", name).strip(" .")
    return cleaned or "audio_waterfall"


def analyze_audio(cfg):
    t0 = time.perf_counter()

    audio_path = Path(cfg["audio_path"])
    if not audio_path.is_file():
        raise FileNotFoundError(f"找不到音频文件: {audio_path}")

    out_dir = Path(cfg["output_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)

    sample_rate = max(8000, min(192000, int(cfg.get("sample_rate", 44100))))
    n_fft = max(512, min(65536, int(cfg.get("n_fft", 4096))))
    fps = float(cfg.get("fps", 30.0))
    # 3D JSON sampling rate (user-configurable 20 / 30 / 60 fps, linearly interpolated in AE)
    json_fps = max(10.0, min(120.0, float(cfg.get("json_fps", 30.0))))
    spec_fps_req = max(10.0, min(480.0, float(cfg.get("spec_fps", 60.0))))
    spec_width = max(256, min(8192, int(cfg.get("spec_width", 1024))))
    bins = max(16, min(256, int(cfg.get("bins", 80))))
    f_min = float(cfg.get("f_min", 30.0))
    f_max = float(cfg.get("f_max", 14000.0))
    freq_scale = str(cfg.get("freq_scale", "hybrid")).lower()
    tilt_db_per_oct = float(cfg.get("tilt_db_per_oct", 3.2))
    min_db = float(cfg.get("min_db", -52.0))
    gamma = float(cfg.get("gamma", 1.65))
    attack = float(cfg.get("attack", 0.72))
    release = float(cfg.get("release", 0.30))
    freq_smooth = float(cfg.get("freq_smooth", 0.85))
    create_ae_wav = bool(cfg.get("create_ae_wav", True))
    need_vector_data = bool(cfg.get("need_vector_data", True))
    chunk_sec = max(2.0, min(60.0, float(cfg.get("chunk_sec", 10.0))))
    rms_fps = max(5.0, min(30.0, float(cfg.get("rms_fps", 12.0))))
    start_sec = float(cfg.get("start_sec", 0.0))
    duration_sec = float(cfg.get("duration_sec", 0.0))
    max_spec_height = int(cfg.get("max_spec_height", 28000))
    ffmpeg_exe = _find_ffmpeg(cfg.get("ffmpeg_path"))

    # 1. Decode audio via FFmpeg at requested sample rate
    samples = _decode_audio_ffmpeg(audio_path, sample_rate, ffmpeg_exe, start_sec, duration_sec)
    duration = len(samples) / float(sample_rate)

    # Cap spectrogram image height safely within AE's 30,000 px max footage limit
    spec_fps = spec_fps_req
    if duration * spec_fps > max_spec_height:
        spec_fps = max(10.0, float(max_spec_height - 1) / max(duration, 1e-3))

    # 2. Precompute FFT frequencies, spectral tilt & filterbanks BEFORE streaming STFT
    fft_freqs = np.fft.rfftfreq(n_fft, d=1.0 / float(sample_rate))
    f_max_eff = min(f_max, 0.49 * sample_rate)

    if abs(tilt_db_per_oct) > 1e-4:
        octaves = np.log2(np.maximum(fft_freqs, 20.0) / 250.0)
        tilt_gain = np.power(10.0, (tilt_db_per_oct * octaves) / 20.0).astype(np.float32)
    else:
        tilt_gain = np.ones(len(fft_freqs), dtype=np.float32)

    spec_centers, hz_to_norm = _make_freq_grid(spec_width, f_min, f_max_eff, freq_scale)
    fb_2d = _build_filterbank(fft_freqs, spec_centers)
    fb_2d_T = np.ascontiguousarray((fb_2d * tilt_gain[None, :]).T)

    fb_3d_T = None
    if need_vector_data:
        ridge_centers, _ = _make_freq_grid(bins, f_min, f_max_eff, freq_scale)
        fb_3d = _build_filterbank(fft_freqs, ridge_centers)
        fb_3d_T = np.ascontiguousarray((fb_3d * tilt_gain[None, :]).T)

    # 3. Streaming STFT + direct filterbank projection (low RAM even at n_fft=32768 & 192kHz!)
    spec_2d, ridge_at_spec_fps, duration = _compute_projected_stft(
        samples, sample_rate, n_fft, spec_fps, fb_2d_T, fb_3d_T
    )
    n_spec_frames = spec_2d.shape[0]

    # 4. Post-process 2D Spectrogram Strip (n_spec_frames x spec_width)
    spec_2d = _normalize_perceptual(spec_2d, min_db=min_db, gamma=max(gamma, 1.75))
    spec_2d = _temporal_attack_release(spec_2d, attack=min(0.96, attack + 0.22), release=min(0.85, release + 0.25))
    if freq_smooth > 0:
        spec_2d = _smooth_gaussian_1d(spec_2d, sigma=freq_smooth * 0.35)

    # Save 8-bit grayscale lossless PNG (row 0 = t=0, row H-1 = t=duration)
    spec_u8 = np.clip(np.rint(spec_2d * 255.0), 0, 255).astype(np.uint8)
    spec_png_path = out_dir / "spectrogram_raw.png"
    Image.fromarray(spec_u8, mode="L").save(str(spec_png_path), format="PNG", compress_level=6)

    # 4b. Compute compact RMS keyframe curve (for native AE setValuesAtTimes baking -> 0 JSON reads!)
    col_step = max(1, spec_width // 64)
    rms_spec = np.sqrt(np.mean(spec_2d[:, ::col_step] ** 2, axis=1))
    rms_p99 = float(np.percentile(rms_spec, 99.0)) if rms_spec.size else 1.0
    if rms_p99 > 1e-4:
        rms_spec = np.clip(rms_spec / rms_p99, 0.0, 1.0)
    n_rms_keys = max(2, int(math.ceil(duration * rms_fps)) + 1)
    rms_times_arr = np.linspace(0.0, float(duration), n_rms_keys, dtype=np.float64)
    rms_pos = np.clip(rms_times_arr * float(spec_fps), 0.0, max(0.0, n_spec_frames - 1.000001))
    ri0 = np.floor(rms_pos).astype(np.int64)
    ri1 = np.minimum(n_spec_frames - 1, ri0 + 1)
    rfr = (rms_pos - ri0).astype(np.float32)
    rms_vals_arr = rms_spec[ri0] * (1.0 - rfr) + rms_spec[ri1] * rfr
    rms_times_list = [round(float(t), 3) for t in rms_times_arr]
    rms_vals_list = [round(float(v), 3) for v in rms_vals_arr]

    # 5. Optional 3D Vector Ridge Data (chunked ~25KB JSON files for ultra-fast Vector Engine!)
    n_json_frames = 0
    vector_chunk_paths = []
    frames_per_chunk = 0
    if need_vector_data and ridge_at_spec_fps is not None:
        n_json_frames = max(1, int(math.ceil(duration * json_fps)))
        dst_times = np.arange(n_json_frames, dtype=np.float64) / float(json_fps)
        pos = np.clip(dst_times * float(spec_fps), 0.0, max(0.0, n_spec_frames - 1.000001))
        i0 = np.floor(pos).astype(np.int64)
        i1 = np.minimum(n_spec_frames - 1, i0 + 1)
        frac = (pos - i0).astype(np.float32)[:, None]

        ridge_at_spec_fps = _normalize_perceptual(ridge_at_spec_fps, min_db=min_db, gamma=gamma)
        ridge_at_spec_fps = _temporal_attack_release(ridge_at_spec_fps, attack=attack, release=release)
        if freq_smooth > 0:
            ridge_at_spec_fps = _smooth_gaussian_1d(ridge_at_spec_fps, sigma=freq_smooth)

        ridge_frames = ridge_at_spec_fps[i0] * (1.0 - frac) + ridge_at_spec_fps[i1] * frac
        ridge_frames = np.clip(ridge_frames, 0.0, 1.0)

        chunks_dir = out_dir / "chunks"
        chunks_dir.mkdir(parents=True, exist_ok=True)
        for old_f in chunks_dir.glob("aw_chunk_*.json"):
            try:
                old_f.unlink()
            except Exception:
                pass

        frames_per_chunk = max(1, int(round(chunk_sec * json_fps)))
        num_chunks = int(math.ceil(n_json_frames / float(frames_per_chunk)))
        for c_idx in range(num_chunks):
            f_start = c_idx * frames_per_chunk
            f_end = min(n_json_frames, f_start + frames_per_chunk)
            chunk_slice = ridge_frames[f_start:f_end]
            chunk_payload = {
                "version": 3,
                "fps": round(float(json_fps), 4),
                "bins": bins,
                "startFrame": int(f_start),
                "frames": int(f_end - f_start),
                "encBase": ENC_BASE,
                "encMax": ENC_MAX,
                "data": _encode_10bit_row(chunk_slice.reshape(-1)),
            }
            c_path = chunks_dir / f"aw_chunk_{c_idx:03d}.json"
            with open(c_path, "w", encoding="utf-8") as cf:
                json.dump(chunk_payload, cf, ensure_ascii=False, separators=(",", ":"))
            vector_chunk_paths.append(str(c_path))

    freq_ticks = _build_freq_ticks(f_min, f_max_eff, hz_to_norm)

    # 6. Optional WAV proxy if source format is not AE-native (e.g. .flac, .ogg, .opus)
    ae_audio_path = str(audio_path)
    wav_generated = False
    if create_ae_wav and (audio_path.suffix.lower() not in AE_NATIVE_AUDIO_EXTS or start_sec > 0 or duration_sec > 0):
        wav_out = out_dir / "audio_ae.wav"
        can_reuse = (
            wav_out.is_file()
            and wav_out.stat().st_size > 4096
            and start_sec <= 0
            and duration_sec <= 0
            and wav_out.stat().st_mtime >= audio_path.stat().st_mtime
        )
        if not can_reuse:
            try:
                _transcode_ae_wav(audio_path, wav_out, ffmpeg_exe, start_sec, duration_sec, wav_sr=min(sample_rate, 96000))
            except RuntimeError:
                # If AE currently holds a read lock on audio_ae.wav, write a fresh versioned filename
                wav_out = out_dir / f"audio_ae_{int(time.time())}.wav"
                _transcode_ae_wav(audio_path, wav_out, ffmpeg_exe, start_sec, duration_sec, wav_sr=min(sample_rate, 96000))
        ae_audio_path = str(wav_out)
        wav_generated = True

    # 7. Write waterfall_meta.json (pure ASCII \uXXXX, instant parse in ExtendScript ES3)
    meta_json_path = out_dir / "waterfall_meta.json"
    elapsed = round(time.perf_counter() - t0, 3)

    result = {
        "ok": True,
        "version": 3,
        "elapsedSec": elapsed,
        "sourceName": audio_path.name,
        "sourcePath": str(audio_path),
        "aeAudioPath": ae_audio_path,
        "wavGenerated": wav_generated,
        "spectrogramPng": str(spec_png_path),
        "metaJson": str(meta_json_path),
        "outputDir": str(out_dir),
        "duration": round(float(duration), 4),
        "sampleRate": sample_rate,
        "nFft": n_fft,
        "freqStepHz": round(float(sample_rate) / float(n_fft), 2),
        "fps": round(float(fps), 4),
        "jsonFps": round(float(json_fps), 4),
        "specFps": round(float(spec_fps), 6),
        "specFpsRequested": round(float(spec_fps_req), 2),
        "specWidth": spec_width,
        "specHeight": int(n_spec_frames),
        "bins": bins,
        "frames": int(n_json_frames),
        "hasVectorChunks": len(vector_chunk_paths) > 0,
        "vectorChunkSec": round(float(chunk_sec), 4),
        "vectorFramesPerChunk": int(frames_per_chunk),
        "vectorChunks": vector_chunk_paths,
        "fMin": f_min,
        "fMax": round(float(f_max_eff), 1),
        "freqScale": freq_scale,
        "freqTicks": freq_ticks,
        "rmsTimes": rms_times_list,
        "rmsValues": rms_vals_list,
    }
    with open(meta_json_path, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=True, indent=2)
    return result


def main():
    parser = argparse.ArgumentParser(description="Audio Waterfall Analyzer for After Effects")
    parser.add_argument("--job", help="Path to UTF-8 job JSON file")
    parser.add_argument("--result", help="Optional path to write UTF-8 result JSON")
    parser.add_argument("--input", help="Input audio/video file path")
    parser.add_argument("--out-dir", help="Output directory for generated assets")
    parser.add_argument("--sample-rate", type=int, default=44100)
    parser.add_argument("--fps", type=float, default=30.0)
    parser.add_argument("--json-fps", type=float, default=30.0)
    parser.add_argument("--spec-fps", type=float, default=60.0)
    parser.add_argument("--spec-width", type=int, default=1024)
    parser.add_argument("--bins", type=int, default=80)
    parser.add_argument("--n-fft", type=int, default=4096)
    parser.add_argument("--f-min", type=float, default=30.0)
    parser.add_argument("--f-max", type=float, default=14000.0)
    parser.add_argument("--freq-scale", default="hybrid", choices=["hybrid", "mel", "log", "linear"])
    parser.add_argument("--tilt", type=float, default=3.2)
    parser.add_argument("--min-db", type=float, default=-52.0)
    parser.add_argument("--gamma", type=float, default=1.65)
    parser.add_argument("--attack", type=float, default=0.72)
    parser.add_argument("--release", type=float, default=0.30)
    parser.add_argument("--freq-smooth", type=float, default=0.85)
    parser.add_argument("--start-sec", type=float, default=0.0)
    parser.add_argument("--duration-sec", type=float, default=0.0)
    parser.add_argument("--no-wav", action="store_true")
    parser.add_argument("--no-vector", action="store_true")
    parser.add_argument("--chunk-sec", type=float, default=10.0)
    parser.add_argument("--ffmpeg", default=None)
    args = parser.parse_args()

    result_path = args.result
    try:
        if args.job:
            with open(args.job, "r", encoding="utf-8") as f:
                cfg = json.load(f)
            if not result_path:
                result_path = cfg.get("result_path")
        else:
            if not args.input:
                raise ValueError("必须提供 --job 或 --input 参数。")
            in_path = Path(args.input)
            default_out = in_path.parent / "AudioWaterfall_Assets" / _sanitize_name(in_path.stem)
            cfg = {
                "audio_path": str(in_path),
                "output_dir": args.out_dir or str(default_out),
                "sample_rate": args.sample_rate,
                "fps": args.fps,
                "json_fps": args.json_fps,
                "spec_fps": args.spec_fps,
                "spec_width": args.spec_width,
                "bins": args.bins,
                "n_fft": args.n_fft,
                "f_min": args.f_min,
                "f_max": args.f_max,
                "freq_scale": args.freq_scale,
                "tilt_db_per_oct": args.tilt,
                "min_db": args.min_db,
                "gamma": args.gamma,
                "attack": args.attack,
                "release": args.release,
                "freq_smooth": args.freq_smooth,
                "start_sec": args.start_sec,
                "duration_sec": args.duration_sec,
                "create_ae_wav": not args.no_wav,
                "need_vector_data": not args.no_vector,
                "chunk_sec": args.chunk_sec,
                "ffmpeg_path": args.ffmpeg,
            }

        res = analyze_audio(cfg)
    except Exception as exc:
        res = {"ok": False, "error": str(exc)}
        if result_path:
            Path(result_path).parent.mkdir(parents=True, exist_ok=True)
            with open(result_path, "w", encoding="utf-8") as f:
                json.dump(res, f, ensure_ascii=True, indent=2)
        print(json.dumps(res, ensure_ascii=False), file=sys.stderr)
        sys.exit(1)

    if result_path:
        Path(result_path).parent.mkdir(parents=True, exist_ok=True)
        with open(result_path, "w", encoding="utf-8") as f:
            json.dump(res, f, ensure_ascii=True, indent=2)

    stdout_summary = {k: v for k, v in res.items() if k not in ("rmsTimes", "rmsValues")}
    stdout_summary["rmsCount"] = len(res.get("rmsTimes", []))
    print(json.dumps(stdout_summary, ensure_ascii=False))


if __name__ == "__main__":
    main()
