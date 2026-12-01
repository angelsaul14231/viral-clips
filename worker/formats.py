"""Formatos alternos: 1:1 (cuadrado) y 16:9 (horizontal) sin tocar el vertical original.

El fondo difuminado evita el "palo" de barras negras y mantiene el momento en el centro.
Solo ffmpeg: misma filosof├¡a que el resto del worker, sin librer├¡as nuevas.
"""
import subprocess
from pathlib import Path

import config
import db
import original
import storage

WIDTHS = {"square": 1080, "wide": 1920}
HEIGHTS = {"square": 1080, "wide": 1080}
LABELS = {"square": "1:1", "wide": "16:9"}


def filter_graph(kind):
    """Grafo de ffmpeg para un formato. Se prueba sin necesidad de ffmpeg (test_formatos.py)."""
    if kind not in WIDTHS:
        raise ValueError(f"formato desconocido: {kind}")
    w, h = WIDTHS[kind], HEIGHTS[kind]
    # Fondo a 1/4 y difuminado: blur a resoluci├│n completa costaba minutos en la VM.
    bw, bh = max(1, w // 4), max(1, h // 4)
    return (
        "[0:v]split=2[bg][fg];"
        f"[bg]scale={bw}:{bh}:flags=bilinear,boxblur=8:2,eq=brightness=-0.16:saturation=0.85,"
        f"scale={w}:{h}:flags=bicubic[b];"
        f"[fg]scale=-2:{h}:flags=lanczos[f];"
        f"[b][f]overlay=(W-w)/2:(H-h)/2,setsar=1[v]"
    )


def make(source: Path, out: Path, kind: str, preset=None):
    """Genera un archivo del formato pedido. Devuelve la ruta de salida."""
    if kind not in WIDTHS:
        raise ValueError(f"formato desconocido: {kind}")
    source, out = Path(source), Path(out)
    dur = max(1.0, original._dur(source))
    cap = original.size_cap(dur * 1.08)
    cmd = [
        "ffmpeg", "-y", "-i", str(source.resolve()),
        "-filter_complex", filter_graph(kind),
        "-map", "[v]", "-map", "0:a?",
        "-c:v", "libx264", "-preset", str(preset or "veryfast"),
        "-crf", str(config.CLIP_CRF), "-maxrate", str(cap), "-bufsize", str(cap * 2),
        "-profile:v", "high", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
        str(out.resolve()),
    ]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=max(900, int(dur * 12)))
    if r.returncode != 0 or not out.exists():
        raise RuntimeError("ffmpeg no pudo generar el formato: " + (r.stderr or "")[-400:])
    return out


def storage_path(clip_id, kind):
    return f"formats/{clip_id}/{kind}.mp4"


def process(job):
    """Trabajo de cola: descarga el clip vertical, genera la variante y la guarda en `clips.formats`."""
    p = job.get("payload") or {}
    kind = p.get("format") if p.get("format") in WIDTHS else (p.get("kind") if p.get("kind") in WIDTHS else None)
    clip_id = p.get("clip_id")
    if not clip_id or not kind:
        raise ValueError("Faltan clip_id o formato en el trabajo")
    clip = db.get_clip(clip_id)
    if not clip or not clip.get("storage_path"):
        raise RuntimeError("El clip ya no existe o no tiene archivo")
    work = Path(config.WORK_DIR) / f"fmt_{str(job['id'])[:8]}_{kind}"
    work.mkdir(parents=True, exist_ok=True)
    raw, out = work / "source.mp4", work / f"{kind}.mp4"
    try:
        raw.write_bytes(db.download_clip(clip["storage_path"]))
        make(raw, out, kind)
        path = storage_path(clip_id, kind)
        with open(out, "rb") as f:
            storage.upload("clips", path, f.read(), "video/mp4")
        formats = dict(clip.get("formats") or {})
        formats[kind] = {
            "path": path,
            "label": LABELS[kind],
            "size_bytes": out.stat().st_size,
            "updated_at": db.now(),
        }
        try:
            db.update_clip(clip_id, formats=formats)
        except Exception as e:  # noqa: BLE001 (migraci├│n 0025 sin correr)
            print(f"  Formato {LABELS[kind]} generado pero NO guardado en BD ({type(e).__name__}: {str(e)[:100]})", flush=True)
        notify = getattr(db, "notify", None)
        if notify:
            notify(clip.get("user_id"), f"Formato {LABELS[kind]} listo", clip.get("title") or "Clip",
                   url=f"/editor/{clip_id}", tipo="ok")
        print(f"  Formato {LABELS[kind]} listo: {path}", flush=True)
    finally:
        raw.unlink(missing_ok=True)
        out.unlink(missing_ok=True)
        try:
            work.rmdir()
        except OSError:
            pass
