#!/usr/bin/env python3
"""Detecta el mejor momento de una ventana de directo y recorta un clip de >= 60 s.

Combina señales baratas: subida de volumen, cambios de escena y actividad del
chat (mensajes/s, usuarios únicos, emotes). Estima momentos con potencial de
viralidad; no lo garantiza. Solo requiere FFmpeg y la biblioteca estándar.
"""

import argparse
import array
import json
import math
import re
import statistics
import subprocess
import sys
from pathlib import Path

SAMPLE_RATE = 16000
SCENE_RE = re.compile(r"lavfi\.scd\.score:\s*([\d.]+),\s*lavfi\.scd\.time:\s*([\d.]+)")

PRE_ROLL = 40        # segundos de contexto antes del pico
POST_ROLL = 45       # mínimo de segundos después del pico
MIN_LENGTH = 120     # duración mínima del clip
MAX_LENGTH = 300     # duración máxima del clip
PENDING_MARGIN = 75  # el pico debe tener al menos esto de video posterior


def run(command):
    return subprocess.run(command, check=True, capture_output=True)


def duration_seconds(video):
    result = run([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", str(video),
    ])
    return float(result.stdout.decode().strip())


def audio_levels(video):
    """Nivel RMS en dB por segundo."""
    result = run([
        "ffmpeg", "-v", "error", "-i", str(video), "-vn", "-ac", "1",
        "-ar", str(SAMPLE_RATE), "-f", "s16le", "pipe:1",
    ])
    samples = array.array("h")
    samples.frombytes(result.stdout[: len(result.stdout) // 2 * 2])
    if sys.byteorder != "little":
        samples.byteswap()
    levels = []
    for index in range(0, len(samples), SAMPLE_RATE):
        block = samples[index : index + SAMPLE_RATE]
        if len(block) < SAMPLE_RATE // 2:
            break
        mean_square = sum(value * value for value in block) / len(block)
        levels.append(20 * math.log10(max(math.sqrt(mean_square) / 32768, 1e-6)))
    return levels


def scene_changes(video):
    result = subprocess.run([
        "ffmpeg", "-hide_banner", "-i", str(video), "-an", "-vf",
        "fps=1,scale=320:-1,scdet=threshold=10", "-f", "null", "-",
    ], capture_output=True, text=True)
    if result.returncode:
        return []
    return [(float(time), float(score)) for score, time in SCENE_RE.findall(result.stderr)]


def clamp(value, low=0.0, high=1.0):
    return max(low, min(high, value))


def rolling_median(values, index, span, floor_count=15):
    history = values[max(0, index - span) : index]
    if len(history) < floor_count:
        history = values[: max(floor_count * 2, 1)]
    return statistics.median(history) if history else 0.0


def speech_baseline(levels, index, span=120, gate=-50):
    """Nivel típico de voz: mediana del historial ignorando silencios con puerta de ruido."""
    history = levels[max(0, index - span) : index] or levels[:40]
    active = [level for level in history if level > gate]
    if len(active) < 10:
        active = [level for level in levels if level > gate] or history
    return statistics.median(active) if active else -40.0


def load_chat(chat_path, length):
    """Devuelve series de chat alineadas a la ventana o None si no hay datos."""
    if not chat_path:
        return None
    try:
        data = json.loads(Path(chat_path).read_text())
    except (OSError, ValueError):
        return None
    if not data.get("available"):
        return None
    pad = lambda series: (list(series) + [0] * length)[:length]
    return {key: pad(data.get(key, [])) for key in ("msgs", "users", "emotes")}


def signal_series(levels, scenes, chat):
    """Puntuación 0-1 por segundo para cada señal."""
    length = len(levels)
    audio, scene, chat_signal = [], [], []
    scene_by_second = [0.0] * length
    for time, score in scenes:
        for second in range(max(0, int(time) - 3), min(length, int(time) + 4)):
            scene_by_second[second] = max(scene_by_second[second], score)
    msgs = chat["msgs"] if chat else None
    for second in range(length):
        baseline = speech_baseline(levels, second)
        rise = max(levels[second : second + 2]) - baseline
        quiet = max(levels[second : second + 2]) < -43
        audio.append(clamp((rise - 3) / 9) * (0.2 if quiet else 1))
        scene.append(clamp(scene_by_second[second] / 20))
        if chat:
            window = msgs[max(0, second - 1) : second + 2]
            rate = sum(window) / len(window)
            base_rate = max(0.3, rolling_median(msgs, second, 120, 20))
            ratio_part = clamp((rate / base_rate - 1.5) / 3.5) * clamp(rate / 1.0)
            users = sum(chat["users"][max(0, second - 1) : second + 2])
            emotes = sum(chat["emotes"][max(0, second - 1) : second + 2])
            total = max(1, sum(window))
            emote_part = clamp((emotes / total - 0.15) / 0.5)
            crowd = clamp(users / 20)
            chat_signal.append(0.65 * ratio_part + 0.2 * emote_part + 0.15 * crowd * ratio_part)
        else:
            chat_signal.append(0.0)
    return audio, scene, chat_signal


def combine(audio, scene, chat_signal, has_chat):
    weights = (0.35, 0.15, 0.50) if has_chat else (0.80, 0.20, 0.0)
    return [
        weights[0] * a + weights[1] * s + weights[2] * c
        for a, s, c in zip(audio, scene, chat_signal)
    ]


def find_peak(raw, excluded):
    """Mejor segundo: mezcla de pico corto y actividad sostenida."""
    length = len(raw)
    masked = [0.0 if any(start <= i <= end for start, end in excluded) else value
              for i, value in enumerate(raw)]
    best = None
    for second in range(5, max(6, length - 2)):
        ahead = masked[second : second + 10]
        peak5 = max(masked[second : second + 5] or [0])
        score = 100 * (0.5 * peak5 + 0.5 * (sum(ahead) / max(1, len(ahead))))
        if best is None or score > best[1]:
            best = (second, score)
    return best, masked


def clip_bounds(masked, peak, duration):
    """Contexto previo + pico + cola hasta que la actividad vuelve a la base."""
    start = max(0, peak - PRE_ROLL)
    reference = max(masked[peak : peak + 5] or [0])
    end = min(duration, peak + POST_ROLL)
    while end < min(duration, start + MAX_LENGTH):
        tail = masked[max(0, int(end) - 14) : int(end) + 1]
        if not tail or sum(tail) / len(tail) < 0.3 * reference:
            break
        end += 1
    end = max(end, start + MIN_LENGTH)
    end = min(end, start + MAX_LENGTH, duration)
    if end - start < MIN_LENGTH:
        start = max(0, end - MIN_LENGTH)
    return start, end


def cut_clip(video, output, start, length):
    output.parent.mkdir(parents=True, exist_ok=True)
    copy = subprocess.run([
        "ffmpeg", "-y", "-v", "error", "-ss", str(start), "-i", str(video),
        "-t", str(length), "-map", "0:v:0", "-map", "0:a?", "-c", "copy",
        "-avoid_negative_ts", "make_zero", str(output),
    ], capture_output=True, text=True)
    if copy.returncode == 0 and output.exists() and output.stat().st_size > 0:
        return
    fallback = subprocess.run([
        "ffmpeg", "-y", "-v", "error", "-ss", str(start), "-i", str(video),
        "-t", str(length), "-map", "0:v:0", "-map", "0:a?", "-c:v",
        "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", str(output),
    ], capture_output=True, text=True)
    if fallback.returncode:
        raise RuntimeError(f"No se pudo recortar el video: {fallback.stderr.strip()}")


def analyze(args):
    video = args.video
    duration = duration_seconds(video)
    if duration < MIN_LENGTH:
        return {"selected": False, "reason": "ventana corta", "score": 0}
    levels = audio_levels(video)
    scenes = scene_changes(video)
    chat = load_chat(args.chat, len(levels))
    audio, scene, chat_signal = signal_series(levels, scenes, chat)
    raw = combine(audio, scene, chat_signal, chat is not None)
    excluded = [(s - args.window_start, e - args.window_start) for s, e in args.exclude]
    best, masked = find_peak(raw, excluded)
    if best is None:
        return {"selected": False, "reason": "sin datos", "score": 0}
    peak, score = best
    score = round(score)
    moment = {
        "second": peak,
        "score": score,
        "audio": round(audio[peak], 2),
        "scene": round(scene[peak], 2),
        "chat": round(chat_signal[peak], 2),
        "usedChat": chat is not None,
    }
    if score < args.threshold:
        return {"selected": False, "reason": "bajo el umbral", "score": score, "moment": moment}
    if not args.final and peak > len(levels) - PENDING_MARGIN:
        return {"selected": False, "reason": "esperando cierre del momento", "score": score, "moment": moment}
    start, end = clip_bounds(masked, peak, len(levels))
    output = args.output_dir / f"{args.prefix}-{int(args.window_start + start)}.mp4"
    cut_clip(video, output, round(start, 2), round(end - start, 2))
    return {
        "selected": True,
        "score": score,
        "moment": moment,
        "start": round(start, 2),
        "duration": round(end - start, 2),
        "startEpoch": round(args.window_start + start),
        "endEpoch": round(args.window_start + end),
        "path": str(output.resolve()),
    }


def parse_range(value):
    start, end = value.split(",")
    return float(start), float(end)


def main():
    parser = argparse.ArgumentParser(description="Detecta y recorta un momento destacado.")
    parser.add_argument("video", type=Path)
    parser.add_argument("--output-dir", type=Path, default=Path("clips"))
    parser.add_argument("--threshold", type=int, default=65)
    parser.add_argument("--chat", help="JSON con series de chat alineadas a la ventana")
    parser.add_argument("--window-start", type=float, default=0.0, help="epoch del inicio del video")
    parser.add_argument("--exclude", type=parse_range, action="append", default=[], help="epoch inicio,fin ya recortado")
    parser.add_argument("--prefix", default="clip")
    parser.add_argument("--final", action="store_true", help="el directo terminó: permite picos al final")
    args = parser.parse_args()
    try:
        print(json.dumps(analyze(args), ensure_ascii=False))
    except Exception as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False))
        sys.exit(1)


if __name__ == "__main__":
    main()
