"""Formatos 1:1 / 16:9 y avisos de campana. Ejecuta: python test_formatos.py"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import types
from pathlib import Path

ROOT = Path(os.environ.get("CLIPFORGE_ROOT", Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "worker"))

try:  # en local no hace falta instalar supabase: el cliente se sustituye por un fake
    import supabase  # noqa: F401
    if not hasattr(supabase, "create_client"):
        raise ImportError
except ImportError:
    _sb = types.ModuleType("supabase")
    _sb.create_client = lambda *a, **k: None
    sys.modules["supabase"] = _sb

import db  # noqa: E402
import formats  # noqa: E402

ok = 0


def check(name, cond):
    global ok
    assert cond, name
    ok += 1


# ---- grafo de ffmpeg (sin ejecutar nada)
sq = formats.filter_graph("square")
wd = formats.filter_graph("wide")
check("1:1 usa 1080x1080", "scale=1080:1080" in sq)
check("16:9 usa 1920x1080", "scale=1920:1080" in wd)
check("ambos centr an con overlay", "overlay=(W-w)/2:(H-h)/2" in sq and "overlay=(W-w)/2:(H-h)/2" in wd)
check("fondo difuminado, sin barras negras", "boxblur" in sq and "boxblur" in wd)
try:
    formats.filter_graph("raro")
    raise AssertionError("formato raro deber├¡a fallar")
except ValueError:
    ok += 1
check("ruta de almacenamiento por clip", formats.storage_path("abc", "wide") == "formats/abc/wide.mp4")

# ---- aviso para la campana (sin red)
class FakeTable:
    def insert(self, row):
        self.row = row
        return self

    def execute(self):
        return type("R", (), {"data": [self.row]})()


class FakeSb:
    def __init__(self):
        self.table_obj = FakeTable()
        self.table_name = ""

    def table(self, name):
        self.table_name = name
        return self.table_obj


fake = FakeSb()
old = db.sb
try:
    db.sb = fake
    db.notify("user-1", "Clip listo", "La pelea", url="/editor/clip-1", tipo="ok", clip_id="clip-1")
finally:
    db.sb = old
row = fake.table_obj.row
check("notificaci├│n en la tabla correcta", fake.table_name == "notificaciones")
check("notificaci├│n con due├▒o, tipo y enlace", row["user_id"] == "user-1" and row["tipo"] == "ok" and row["url"] == "/editor/clip-1")
check("notificaci├│n sin datos sensibles", set(row) == {"user_id", "titulo", "cuerpo", "tipo", "clip_id", "url"})

# ---- render real con ffmpeg (si est├í disponible)
if shutil.which("ffmpeg") and shutil.which("ffprobe"):
    tmp = Path(tempfile.mkdtemp())
    try:
        src = tmp / "vertical.mp4"
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi",
                        "-i", "testsrc=size=1080x1920:rate=25:duration=3", "-pix_fmt", "yuv420p", str(src)], check=True)
        for kind, w, h in (("square", 1080, 1080), ("wide", 1920, 1080)):
            out = tmp / f"{kind}.mp4"
            formats.make(src, out, kind, preset="ultrafast")
            info = json.loads(subprocess.check_output(
                ["ffprobe", "-v", "error", "-select_streams", "v:0",
                 "-show_entries", "stream=width,height", "-of", "json", str(out)]))["streams"][0]
            check(f"ffmpeg genera {kind} {w}x{h}", info["width"] == w and info["height"] == h and out.stat().st_size > 1000)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

print(f"RESULTADO formatos: {ok} checks, fail=0")
