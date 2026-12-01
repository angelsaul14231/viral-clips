"""Regresiones de las auditor├¡as: grabaci├│n, dedupe y captions limpias.
Ejecuta: python test_resiliencia.py"""
import sys
import tempfile
import types
from pathlib import Path

ok = 0


def check(name, cond):
    global ok
    assert cond, name
    ok += 1


# Sin red ni llaves reales: db solo necesita el cliente simulado para importar.
sys.modules.setdefault("supabase", types.SimpleNamespace(create_client=lambda *a, **k: object()))

import db  # noqa: E402
import live  # noqa: E402
import packager  # noqa: E402

# --- ffmpeg nunca debe reescribir un prefijo ya grabado -----------------------
with tempfile.TemporaryDirectory() as d:
    p = Path(d)
    check("directo nuevo empieza en sesi├│n 1", live._next_session(p, 1) == 1)
    (p / "s01_seg_00000.ts").touch()
    check("sesi├│n usada no se repite", live._next_session(p, 1) == 2)
    (p / "s07_seg_00003.ts").touch()
    check("sesi├│n hu├⌐rfana tambi├⌐n se respeta", live._next_session(p, 2) == 8)
    check("reconexi├│n sube de sesi├│n", live._next_session(p, 8) == 9)

# --- dedupe: 7 s de traslape ya no se considera el mismo momento --------------
a = {"start_sec": 100, "end_sec": 120}
check("7 s de traslape no bloquea", db._overlap_ratio(a, {"start_sec": 113, "end_sec": 133}) == 0.0)
check("10 s de traslape s├¡ cuenta", db._overlap_ratio(a, {"start_sec": 110, "end_sec": 130}) > 0)

# --- requeue no reencola directos --------------------------------------------
class Consulta:
    def __init__(self):
        self.vistos = []

    def table(self, name):
        return self

    def select(self, *a, **k):
        return self

    def eq(self, *a, **k):
        self.vistos.append(("eq",) + a)
        return self

    def neq(self, *a, **k):
        self.vistos.append(("neq",) + a)
        return self

    def lt(self, *a, **k):
        self.vistos.append(("lt",) + a)
        return self

    def execute(self):
        return types.SimpleNamespace(data=[])


consulta = Consulta()
sb_real = db.sb
db.sb = consulta
db.requeue_stale()
db.sb = sb_real
check("requeue excluye jobs de grabaci├│n", any(v[0] == "neq" and v[1] == "type" and v[2] == "record" for v in consulta.vistos))

# --- caption: frase con sentido, marca primero, sin t├¡tulo ni tags prohibidos -
clip = {
    "title": "C├üMARA TEMBL├ô: ┬íSE MURI├ô ALGUIEN!",
    "description": "P1 entra en p├ínico al creer que alguien muri├│, la tensi├│n sube y los dem├ís reaccionan.",
    "pack": {"reels": {"caption": "P1 entra en p├ínico al creer que alguien muri├│.", "hashtags": ["#viral", "#Susto"]}},
    "hashtags": ["#fyp", "#DramaRD"],
}
caption = packager.caption_for(clip, "reels")
check("caption nunca lleva el t├¡tulo", "C├üMARA TEMBL├ô" not in caption and "SE MURI├ô ALGUIEN" not in caption)
check("caption lleva la marca primero", caption.splitlines()[-1].startswith("#lacasadealofoke3 #casaalofoke"))
check("caption sin tags prohibidos", not any(t in caption.lower() for t in ("#fyp", "#viral", "#shorts", "#clips")))
check("caption conserva el tema", "#Susto" in caption and "#DramaRD" in caption)
check("paquete guardado sin t├¡tulo viral", packager.fallback_pack("MIRA ESTO AHORA", "algo pas├│").get("shorts", {}).get("title", "").lower() != "mira esto ahora")

print(f"OK: {ok} comprobaciones de resiliencia")
