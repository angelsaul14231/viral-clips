"""Modo En vivo: graba el directo en trozos, transcribe cada trozo, revisa cada X minutos y corta clips mientras
el directo sigue.

Parte 2:
  - Reconexión automática: si el enlace del stream caduca o se corta, pide uno nuevo y sigue grabando.
  - Pistas en vivo: volumen (🔊), acción en pantalla (🎮, juegos) y chat en vivo de YouTube/Twitch (💬).
  - Tipo de contenido (podcast, entrevista, juego, directo), igual que en Crear clips.
  - Botón "Clip ahora": corta los últimos segundos del directo cuando la web lo pide.
"""
import queue
import re
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path

import brand
import config
import db
import hook as hooks
import detect
import energy
import framing
import voices
import original
import profiles
import snap
import render as _render
from analyze import review_window, title_for
from livechat import LiveChat
from render import render_clip, sync_words_for_clip
from transcribe import transcribe

NOT_LIVE_RECHECK = 10   # segundos entre las dos comprobaciones de "¿ya terminó el directo?"
NOT_LIVE_RE = re.compile(r"not currently live|has ended|is offline|no longer live|stream is offline|is not live|"
                         r"live event will begin|this live event has ended", re.I)


class NotLive(RuntimeError):
    """El link ya no es un directo en vivo (terminó, o nunca lo fue)."""


def choose_live_layout(prof, requested, custom_crop=None):
    """'original' = estilo Transformar: vertical limpio y Modo Original, sin dúo automático."""
    req = str(requested or "crop")
    if req == "original":
        return "crop", True
    return profiles.layout_for(prof, req, custom_crop), False


def render_original_live(win, t, out, work):
    """Iguala el look de Transformar: 1080x1920 con recuadro central + voz, gancho y encuesta propios."""
    stem = Path(out).stem
    norm = Path(work) / f"{stem}_orig_norm.mp4"
    cfg = brand.load(Path(work), template=(t.get("opts") or {}).get("brand_template"))
    logo = Path(cfg["path"]) if cfg.get("path") else None
    has_logo = bool(logo and logo.exists())
    # win trae todos los trozos que cubre el momento (135 s para un clip de 75 s). Recortar aquí a la
    # ventana real evita codificar casi el doble; con 4 CPU y la transcripción compitiendo se pasaba de 300 s.
    ss = max(0.0, float(t["mstart"]) - float(t["base"]))
    dur = max(1.0, float(t["end"]) - float(t["mstart"]))
    # Recortar a 9:16 ANTES de escalar: "scale=increase" agrandaba cada cuadro a 3413x1920 para luego
    # recortar a 1080x1920 (6.5 M px por cuadro). Es el mismo encuadre con ~5x menos píxeles.
    # Encuadre: sigue a la cara en vez de recortar siempre el centro (las cámaras de la casa cambian de persona).
    xexpr = "(iw-ow)/2"
    try:
        p = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                            "stream=width,height", "-of", "csv=p=0", str(win)],
                           capture_output=True, text=True, timeout=30)
        sw, sh = (int(float(v)) for v in re.findall(r"\d+", p.stdout.strip())[:2])
        keys = framing.camera_keys(win, ss, dur, sw, sh, 9 / 16)
        if keys:
            xexpr = framing.x_expression(keys)
    except Exception as e:  # noqa: BLE001 (sin caras fiables, recorte central de siempre)
        print(f"  Encuadre: centro ({type(e).__name__}: {str(e)[:90]})", flush=True)
    boxes = ("crop=round(min(iw\\,ih*9/16)/2)*2:round(min(ih\\,iw*16/9)/2)*2:"
             f"x='{xexpr}':y='(ih-oh)/2'")
    vf = f"{boxes},scale={original.W}:{original.H}:flags=lanczos,setsar=1,fps={original.FPS}"
    cap = original.size_cap(dur)
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-ss", f"{ss:.3f}", "-i", str(win)]
    if has_logo:
        cmd += ["-i", str(logo)]
    probe_a = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index",
                              "-of", "csv=p=0", str(win)], capture_output=True, text=True)
    audio_idx = 0
    if not probe_a.stdout.strip():
        cmd += ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]
        audio_idx = 2 if has_logo else 1
    if has_logo:
        graph = _render._logo_graph(f"[0:v]{vf}[v]", cfg, "v")
        cmd += ["-filter_complex", graph, "-map", "[out]", "-map", f"{audio_idx}:a:0"]
    else:
        cmd += ["-vf", vf, "-map", "0:v:0", "-map", f"{audio_idx}:a:0"]
    # Esta copia intermedia se vuelve a codificar en wrap_clip: aquí manda la velocidad, no la calidad final.
    # Mientras se graba el directo hay transcripción y IA compitiendo por CPU; veryfast+crf16 se pasaba de 300 s.
    cmd += ["-t", f"{dur:.3f}",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "20",
            "-maxrate", str(cap), "-bufsize", str(cap * 2), "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(norm)]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=max(900, int((t["end"] - t["mstart"]) * 8)))
    if r.returncode != 0 or not norm.exists():
        raise RuntimeError("No pude normalizar el clip en vivo: " + (r.stderr or "")[-300:])
    ocfg = original.load(Path(work), content_type=str((t.get("profile") or {}).get("name") or "podcast"))
    ocfg.update({"intro": "cold", "narrate": True, "meter": False, "poll": True})
    lo = float(t["mstart"]) - float(t["base"])
    hi = float(t["end"]) - float(t["base"])
    in_words = [w for w in (t.get("words") or [])
                if float(w.get("end") or 0) >= lo and float(w.get("start") or 0) <= hi]
    text = " ".join(str(w.get("w") or "") for w in in_words).strip()[:2500] or str((t.get("m") or {}).get("title") or "")
    ex = original.extras(text, ocfg)
    ex["context"] = hooks.opening_context(ex, in_words, 0.0)
    # Capciones de lo que se dice, con el mismo estilo de los clips normales. Se queman en el
    # encode final de wrap_clip (no en la normalización) para no pagar dos codificaciones.
    caps = Path(work) / f"{stem}_caps.ass"
    try:
        caps.write_text(_render.build_ass(t.get("words") or [], lo, hi, layout="casa",
                                          style=cfg.get("subs")), encoding="utf-8")
    except Exception as e:  # noqa: BLE001 (sin capciones, pero el clip sigue saliendo)
        print(f"  aviso: no pude generar subtítulos en vivo ({type(e).__name__}: {str(e)[:100]})", flush=True)
        caps = None
    # La marca de agua de la web (@RDmafu) no se estaba dibujando en el directo: el flujo en vivo
    # usa original.wrap_clip, no render.py. Se quema aquí en el mismo encode final.
    wm = cfg.get("watermark") if isinstance(cfg.get("watermark"), dict) else None
    if not wm and config.WATERMARK_TEXT:
        wm = {"text": config.WATERMARK_TEXT, "pos": config.WATERMARK_POS,
              "size": config.WATERMARK_SIZE, "opacity": config.WATERMARK_OPACITY}
    try:
        original.wrap_clip(norm, ex, out, Path(work), ocfg,
                           score=int((t.get("m") or {}).get("score") or 75), hook=t.get("hook"),
                           preset="ultrafast", fast=True, subs=caps, watermark=wm)
    except Exception as e:  # noqa: BLE001 (si falla la voz, se sube el vertical limpio)
        print(f"  aviso: Modo Original en vivo falló ({type(e).__name__}: {str(e)[:120]}); subo el vertical", flush=True)
        shutil.copy(norm, out)
    finally:
        norm.unlink(missing_ok=True)
        if caps is not None:
            caps.unlink(missing_ok=True)


def _duration(path) -> float:
    # Con -isync el audio puede sobresalir del final del trozo. La línea de tiempo del directo la marca el
    # video: usar format=duration acumularía ese cola audio en cada trozo y desfasaría transcripción y clips.
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=duration",
         "-of", "csv=p=0", str(path)], capture_output=True, text=True,
    )
    vals = []
    for line in r.stdout.splitlines():
        v = line.strip().rstrip(",")
        if v and v != "N/A":
            try:
                vals.append(float(v))
            except ValueError:
                pass
    if vals:
        return max(vals)
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
        capture_output=True, text=True,
    )
    try:
        return float(r.stdout.strip())
    except ValueError:
        return 0.0


def _has(f, kind):
    """True si el formato de yt-dlp tiene video ('v') o audio ('a')."""
    c = f.get("vcodec" if kind == "v" else "acodec")
    return c not in (None, "none")


def _resolve(url, quality):
    """Pide a yt-dlp el stream del directo. Devuelve (entradas, mapas_ffmpeg, título). Lanza NotLive si ya terminó."""
    import yt_dlp

    # Grabar en 720p y recortar a 9:16 dejaba la cámara borrosa: piso de 1080p (es -c copy, no cuesta CPU).
    floor = int(getattr(config, "LIVE_MIN_HEIGHT", 1080) or 1080)
    digits = "".join(ch for ch in str(quality) if ch.isdigit())   # "2160p" -> 2160 (4K)
    best = str(quality).strip().lower() in ("best", "max", "source", "original")
    height = max(floor, int(digits) if digits else floor)
    fmt = "bv*+ba/b/b" if best else f"bv*[height<={height}]+ba/b[height<={height}]/bv*+ba/b/b"
    opts = {"quiet": True, "noplaylist": True,
            "format": fmt,
            "remote_components": ["ejs:github"]}
    if config.COOKIES_FILE:
        opts["cookiefile"] = config.COOKIES_FILE
    try:
        with yt_dlp.YoutubeDL(opts) as y:
            info = y.extract_info(url, download=False)
    except Exception as e:  # noqa: BLE001
        if NOT_LIVE_RE.search(str(e)):
            raise NotLive("El directo ya terminó") from e
        raise
    if not info.get("is_live"):
        raise NotLive("Ese link no es un directo en vivo (para videos normales usa 'Crear clips')")

    fmts = [f for f in (info.get("requested_formats") or [info]) if f.get("url")]
    if not fmts:
        raise RuntimeError("No pude obtener el stream del directo")
    got_h = next((f.get("height") for f in fmts if _has(f, "v")), None)
    if got_h:
        print(f"  stream: directo capturado a {got_h}p", flush=True)
    inputs = [(f["url"], f.get("http_headers") or info.get("http_headers") or {}) for f in fmts]

    if len(fmts) >= 2:
        vi = next((i for i, f in enumerate(fmts) if _has(f, "v")), 0)
        ai = next((i for i, f in enumerate(fmts) if i != vi and _has(f, "a")), 1 - vi if vi < 2 else 1)
        inputs = [inputs[vi], inputs[ai]]
        maps = ["-map", "0:v:0", "-map", "1:a:0?"]
        print("  stream: video y audio por separado (los junto al grabar)", flush=True)
    else:
        maps = ["-map", "0:v:0", "-map", "0:a:0?"]
        if not _has(fmts[0], "a"):
            print("  aviso: YouTube no confirma que este formato traiga audio; reviso al grabar.", flush=True)
    return inputs, maps, info.get("title") or url


def _start_ffmpeg(inputs, maps, seg_dir, logf, session=1):
    """Graba en trozos 's01_seg_00000.ts', 's01_seg_00001.ts'… (el número de sesión sube con cada reconexión)."""
    cmd = ["ffmpeg", "-y", "-loglevel", "warning"]
    # Video y audio separados llegan con timestamps del mismo reloj pero con starts distintos. Sin estas
    # opciones ffmpeg separa cada entrada a cero y se come el desfase: el audio sale adelantado o atrasado.
    # -isync 0 (audio -> video) conserva esa diferencia; copyts + start_at_zero lo hace compatible con segment.
    two_inputs = len(inputs) >= 2
    if two_inputs:
        cmd += ["-copyts", "-start_at_zero"]
    for i, (stream, headers) in enumerate(inputs):
        if stream.startswith("http"):
            cmd += ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "10", "-rw_timeout", "30000000"]
            if headers:
                cmd += ["-headers", "".join(f"{k}: {v}\r\n" for k, v in headers.items())]
        if two_inputs and i == 1:
            cmd += ["-isync", "0"]
        cmd += ["-i", stream]
    # -muxdelay/-muxpreload a 0 evita que cada .ts arranque con ~1.4 s de relleno de timestamps.
    # Ese relleno se acumulaba en st["offset"] y terminaba desfasando la transcripción del directo.
    cmd += maps + ["-c", "copy", "-f", "segment", "-segment_time", str(config.SEGMENT_SECONDS),
                   "-segment_format", "mpegts", "-reset_timestamps", "1", "-muxdelay", "0", "-muxpreload", "0",
                   str(seg_dir / f"s{session:02d}_seg_%05d.ts")]
    return subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=logf)


def _seg_session(f):
    m = re.match(r"s(\d+)_", f.name)
    return int(m.group(1)) if m else 1


def _next_session(seg_dir, current=1):
    """Nunca reutilizar un prefijo sXX ya usado en disco (ffmpeg -y reescribiría el seg_00000)."""
    try:
        usados = [_seg_session(f) for f in seg_dir.glob("s*_seg_*.ts")]
    except OSError:
        usados = []
    actual = max(1, int(current or 1))
    return max(usados + [actual]) + 1 if usados else actual


def _audio_offset(path) -> float:
    """Segundos que el audio arranca después del video dentro de un trozo (con -isync puede no ser 0)."""
    def first_pts(selector):
        r = subprocess.run(
            ["ffprobe", "-v", "error", "-read_intervals", "%+#1", "-select_streams", selector,
             "-show_entries", "packet=pts_time", "-of", "csv=p=0", str(path)],
            capture_output=True, text=True,
        )
        for line in r.stdout.splitlines():
            v = line.strip().rstrip(",")
            if v and v != "N/A":
                try:
                    return float(v)
                except ValueError:
                    pass
        return None

    v, a = first_pts("v:0"), first_pts("a:0")
    if v is None or a is None:
        return 0.0
    d = a - v
    if abs(d) < 0.05:   # ruido normal del muxer (AAC priming, B-frames): no merece mover los subtítulos
        return 0.0
    return max(-30.0, min(30.0, d))


def _has_audio(path) -> bool:
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type",
                        "-of", "csv=p=0", str(path)], capture_output=True, text=True)
    return "audio" in r.stdout


def _stop_ffmpeg(proc):
    if proc.poll() is not None:
        return
    try:
        proc.stdin.write(b"q\n")  # cierre limpio: termina el último trozo
        proc.stdin.flush()
        proc.wait(timeout=20)
    except Exception:  # noqa: BLE001
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()


def _fill(d, lo, hi):
    """Lista de valores por segundo de lo a hi a partir de un dict {segundo: valor}; los huecos repiten el valor anterior."""
    out, last = [], None
    for t in range(lo, hi):
        v = d.get(t)
        if v is None:
            v = last
        if v is not None:
            last = v
        out.append(v)
    first = next((v for v in out if v is not None), None)
    return [first if v is None else v for v in out] if first is not None else []


def _clamp(v, default, lo, hi):
    try:
        return max(lo, min(hi, int(float(v))))
    except (TypeError, ValueError):
        return default


def process_live(job):
    sid = job["source_id"]
    src = db.get_source(sid)
    payload = job.get("payload") or {}
    # lo que mandó la web en el trabajo manda sobre lo guardado en la fuente (igual que en Crear clips)
    opts = {**(src.get("options") or {}), **{k: v for k, v in payload.items() if v is not None}}
    prof = profiles.get(opts.get("content_type"), opts.get("game"))
    game = opts.get("game") or prof.get("game")
    custom_crop = src.get("custom_crop")
    clip_layout, original_style = choose_live_layout(prof, opts.get("layout") or src.get("layout"), custom_crop)
    secs = profiles.resolve_secs(payload.get("clip_seconds"), prof)
    quality = payload.get("quality", "720p")
    review_sec = _clamp(payload.get("review_minutes"), config.REVIEW_MINUTES, 1, 10) * 60
    max_new = _clamp(payload.get("max_new"), config.LIVE_MAX_NEW, 1, 10)
    min_score = _clamp(payload.get("min_score"), config.LIVE_MIN_SCORE, 0, 100)
    print(f"  Tipo de contenido: {prof['label']}" + (f" · juego: {game}" if game else "")
          + f" · formato: {'Transformar (voz propia)' if original_style else clip_layout}"
          + f" · máx. {max_new} clips por revisión · puntaje mínimo {min_score}", flush=True)

    work = config.WORK_DIR / sid
    seg_dir = work / "live"
    seg_dir.mkdir(parents=True, exist_ok=True)
    log_path = work / "ffmpeg.log"
    logf = open(log_path, "wb")
    proc = None
    chat = None
    render_thread = None

    segs = []          # trozos ya transcritos: {path,start,end,session}
    all_segments = []  # transcripción global (tiempos desde que empezó la grabación)
    tracker = voices.Tracker()   # Parte 5: la misma persona conserva su P1/P2 entre trozos
    all_words = []
    chosen_all = []
    # Si el worker se reinicia, no debe olvidar los clips que ya sacó de este directo.
    try:
        prev = (db.sb.table("clips").select("id,title,start_sec,end_sec,captions")
                .eq("source_id", sid).order("created_at", desc=True).limit(30).execute().data or [])
        for c in prev:
            words = " ".join(str(w.get("w", "")) for w in (c.get("captions") or []) if isinstance(w, dict))
            chosen_all.append({"start": float(c["start_sec"]), "end": float(c["end_sec"]),
                               "title": c.get("title") or "", "text": words})
    except Exception as e:  # noqa: BLE001 (si falla, el directo sigue)
        print(f"  aviso: no pude cargar clips anteriores ({str(e)[:140]})", flush=True)
    seen_rej = set()
    pending_paths = set()   # trozos que un clip en cola todavía necesita; la limpieza no los toca
    done = set()
    lv_audio, lv_scene = {}, {}      # volumen (dB) y cambio de imagen por segundo de la grabación
    ev_combat, ev_screen = set(), {}   # segundos con tiroteo/explosión y {segundo: 'WASTED'...} (Parte 3)
    waiting = {}                     # pedidos de "Clip ahora" esperando el próximo trozo: id -> {offset, since, secs}
    st = {"offset": 0.0, "last_review": 0.0, "reviews": 0, "clips": 0, "reconnects": 0,
          "session": _next_session(seg_dir, 1), "state": "recording"}
    min_session = st["session"]   # trozos de un intento anterior no se reingieren en este job
    t0 = time.time()
    stopping = False

    # ------------------------------------------------------------------ trozos
    def ingest(f):
        sess = _seg_session(f)
        dur = _duration(f)
        if dur < 0.5:
            f.unlink(missing_ok=True)
            return
        start = st["offset"]
        aoff = _audio_offset(f)   # el audio puede arrancar después del vídeo dentro del .ts
        try:
            if not _has_audio(f):
                if not st.get("warned_mute"):
                    print("  ✗ Este trozo NO trae audio: no hay nada que transcribir. Mira ffmpeg.log / avísame.", flush=True)
                    st["warned_mute"] = True
                raise RuntimeError("trozo sin audio")
            segments, words = transcribe(f, work)
        except Exception as e:  # noqa: BLE001  (un trozo malo no debe cortar el directo)
            print(f"  aviso: no pude transcribir {f.name}: {e}", flush=True)
            segments, words = [], []
        if segments and prof.get("voices"):
            tracker.label(f, segments, words)      # antes de sumar el desfase: los tiempos aún son del trozo
        # Whisper lee el audio desde 0; sumamos el desfase para que palabras y volumen caigan en el segundo
        # de VIDEO correcto (si no, los subtítulos salen adelantados cuando el audio arranca más tarde).
        segments = [{**s, "start": s["start"] + start + aoff, "end": s["end"] + start + aoff} for s in segments]
        words = [{**w, "start": w["start"] + start + aoff, "end": w["end"] + start + aoff} for w in words]
        # descarta audio sin video (cola y, si el audio va adelantado, cabeza)
        segments = [s for s in segments if s["start"] < start + dur and s["end"] > start]
        words = [w for w in words if w["start"] < start + dur and w["end"] > start]
        if segments:
            db.save_transcript(sid, segments)
        all_segments.extend(segments)
        all_words.extend(words)
        # pistas del trozo: volumen y (si el tipo de contenido lo usa) cambios de imagen
        try:
            base = int(start)
            abase = int(round(base + aoff))
            for i, v in enumerate(energy.audio_levels(f)):
                lv_audio[abase + i] = v
            if prof["bonus"].get("motion"):
                for i, v in enumerate(energy.scene_levels(f)):
                    lv_scene[base + i] = v
            sig = prof.get("signals") or {}
            if sig.get("combat") and config.DETECT_AUDIO:
                shots, booms = detect.combat_seconds(f)
                ev_combat.update(abase + t for t in (shots | booms))
            if sig.get("screen") and config.DETECT_SCREEN:
                for t, k in detect.screen_events(f).items():
                    ev_screen[base + t] = k
        except Exception as e:  # noqa: BLE001  (las pistas son un extra)
            print(f"  aviso: no pude calcular pistas de {f.name} ({type(e).__name__})", flush=True)
        segs.append({"path": f, "start": start, "end": start + dur, "session": sess, "vdur": dur})
        st["offset"] = start + dur
        print(f"  trozo {f.name}: {dur:.0f}s, {len(segments)} frases", flush=True)

    def signals(lo, hi):
        """(volumen, acción, chat) como conjuntos de segundos absolutos dentro de [lo, hi)."""
        loud = {lo + i for i in energy.loud_from_levels(_fill(lv_audio, lo, hi))}
        motion = ({lo + i for i in energy.motion_from_levels(_fill(lv_scene, lo, hi))}
                  if prof["bonus"].get("motion") else set())
        hot_chat = set()
        if chat and config.LIVE_CHAT:
            try:
                hot_chat = chat.hot(lo, hi)
            except Exception:  # noqa: BLE001
                hot_chat = set()
        return loud, motion, hot_chat

    def extras(lo, hi, words_win, hot_chat):
        """Marcas de la Parte 3 dentro de [lo, hi): 💥 tiroteo/explosión, 📺 pantalla de GTA, 🗯 discusión."""
        extra, labels = {}, {}
        sig = prof.get("signals") or {}
        if sig.get("combat"):
            c = {t for t in ev_combat if lo <= t < hi}
            if c:
                extra[profiles.EXTRA_MARK["combat"]] = c
        if sig.get("screen"):
            sel = {t: k for t, k in ev_screen.items() if lo <= t < hi}
            if sel:
                extra[profiles.EXTRA_MARK["screen"]] = set(sel)
                labels = {t: detect.SCREEN_MARK[k] for t, k in sel.items()}
        if sig.get("argument") and config.DETECT_ARGUMENT:
            arg = detect.argument_seconds(words_win, _fill(lv_audio, lo, hi), hot_chat, lo=lo, hi=hi)
            if arg:
                extra[profiles.EXTRA_MARK["argument"]] = arg
        return extra, labels

    # ------------------------------------------------------------------ clips
    # El render va en un hilo: mientras ffmpeg codifica un clip, el bucle sigue ingestando trozos y avisando
    # de progreso. Antes, cada clip congelaba la grabación varios minutos en directos largos.
    clip_queue = queue.Queue()
    render_lock = threading.Lock()

    def _save_clip(t):
        cid = t["cid"]
        cov, base = t["cov"], t["base"]
        mstart, end = t["mstart"], t["end"]
        m = t["m"]
        missing = [str(s["path"]) for s in cov if not s["path"].exists()]
        if missing:
            raise RuntimeError("Faltan trozos del directo antes de renderizar: " + ", ".join(missing[-2:]))
        lst = work / f"{cid}.txt"
        # La duración que concat debe usar es la del VIDEO: si el audio arranca desfasado o tiene cola,
        # format=duration es más larga y el concat mete un hueco entre trozos (audio y subtítulos se siguen
        # desfasando en los clips que cruzan más de un segmento).
        lst.write_text("".join(
            f"file '{s['path'].resolve()}'\n"
            f"duration {float(s.get('vdur') or _duration(s['path'])):.3f}\n"
            for s in cov
        ))

        # Unimos los .ts y lo convertimos a .mp4 estándar
        win_ts = work / f"{cid}.ts"
        r = subprocess.run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", str(win_ts)],
                           capture_output=True, text=True)
        if r.returncode != 0:
            raise RuntimeError("ffmpeg concat falló: " + r.stderr[-400:])
        win = work / f"{cid}_clean.mp4"
        r2 = subprocess.run(["ffmpeg", "-y", "-i", str(win_ts), "-c", "copy", str(win)], capture_output=True, text=True)
        if r2.returncode != 0:
            raise RuntimeError("ffmpeg conversion a mp4 falló: " + r2.stderr[-400:])

        out = work / f"{cid}.mp4"
        if t.get("original_style"):
            render_original_live(win, t, out, work)
        else:
            render_clip(win, t["words"], mstart - base, end - base, out, work,
                        custom_crop=t["custom_crop"], layout=t["layout"], brand=t["brand"],
                        hook=t["hook"], profile=t["profile"], opts=t["opts"])
        path = f"{sid}/{cid}.mp4"
        db.upload_clip(path, out)
        m["abs_start"], m["abs_end"] = mstart, end
        # La misma ventana que se quemó en el video: incluye la palabra que venía
        # de antes del corte (SMART_START) y deja los tiempos dentro del clip.
        in_clip = sync_words_for_clip(t["all_words"], mstart, end)
        # Análisis viral AQUÍ, sin esperar a viral.tick: durante un directo el worker
        # está ocupado y ese tick no corre hasta que termina. Así el clip nace listo
        # y el piloto puede publicarlo mientras el directo sigue.
        try:
            import viral as _viral
            texto = " ".join(str(w.get("w", "")) for w in in_clip if isinstance(w, dict))
            v = _viral.run({"title": m.get("title"), "score": m.get("score"), "hashtags": m.get("hashtags")},
                           texto, None, max(1.0, float(end) - float(mstart)))
            m["viral"] = v
            m["viral_status"] = _viral.status_for(v)
            if config.VIRAL_AUTO_TITLE and v.get("title"):
                m["title"] = str(v["title"])[:100]
        except Exception as e:  # noqa: BLE001
            print(f"  aviso: análisis viral del clip en vivo falló ({type(e).__name__}: {str(e)[:100]})", flush=True)
        db.save_clip(sid, t["user_id"], m, path, out.stat().st_size, in_clip)

        for p in (lst, win_ts, win, out):   # borramos todos los temporales
            p.unlink(missing_ok=True)
        with render_lock:
            st["clips"] += 1
            chosen_all.append(m)
        print(f"  clip listo: {m['title']} ({m['score']}%)", flush=True)
        if t.get("command"):
            db.finish_command(t["command"]["id"], True, "Listo", cid)

    def make_clip(m, command=None):
        """Encola el momento m (tiempos de la grabación). Devuelve el id del clip, o None si no hay video de ese tramo."""
        cov = [s for s in segs if s["end"] > m["start"] and s["start"] < m["end"] and s["path"].exists()]
        if cov:
            # si el tramo cruza una reconexión, se queda solo con la última parte seguida (no se pueden pegar dos sesiones)
            last = cov[-1]["session"]
            cov = [s for s in cov if s["session"] == last]
        if not cov:
            if command:
                db.finish_command(command["id"], False, "Ese tramo ya no está en el disco")
            return None
        cid = str(uuid.uuid4())
        base = cov[0]["start"]
        cov = [dict(s) for s in cov]     # copia: el hilo no debe leer la lista que sigue llenando el bucle
        pending_paths.update(str(s["path"]) for s in cov)   # la limpieza no los borra hasta que el clip termine
        wend = cov[-1]["end"]
        mstart = max(m["start"], base)
        end = min(m["end"], wend)
        all_words_snapshot = list(all_words)
        rel_words = [{**w, "start": w["start"] - base, "end": w["end"] - base}
                     for w in all_words_snapshot if w["end"] >= base and w["start"] <= wend]
        # Los clips malos del directo arrancaban con "Música ... ¡Vamos!": descarta momentos sin diálogo real.
        filler = {"música", "musica", "music", "[música]", "(música)", "eh", "bueno", "hola", "hey", "vamos"}
        lo, hi = mstart - base, end - base
        hablado = [w for w in rel_words if w["start"] >= lo and w["start"] <= hi
                   and str(w.get("w") or "").strip().lower().strip(".,!?") not in filler]
        if len(hablado) < 8:
            print(f"  aviso: momento descartado, sin diálogo real ({lo:.0f}-{hi:.0f}s, {len(hablado)} palabras)", flush=True)
            pending_paths.difference_update(str(s["path"]) for s in cov)
            if command:
                db.finish_command(command["id"], False, "Ese momento no tiene diálogo real")
            return None
        try:   # que el texto de arriba enganche también en los clips del directo
            live_hook = hooks.best_hook(m.get("hook"), m["title"], rel_words, mstart - base, end - base)
        except Exception:  # noqa: BLE001
            live_hook = m.get("hook") or m["title"]
        clip_queue.put({
            "cid": cid, "cov": cov, "base": base, "mstart": mstart, "end": end,
            "m": m, "words": rel_words, "all_words": all_words_snapshot,
            "custom_crop": custom_crop, "layout": clip_layout, "brand": st.get("brand"),
            "original_style": original_style,
            "hook": live_hook, "profile": prof, "opts": {**opts, "live_fast": True},
            "user_id": src.get("user_id"), "command": command,
        })
        return cid

    def _clip_worker():
        while True:
            t = clip_queue.get()
            used = {str(s["path"]) for s in (t.get("cov") or [])} if t else set()
            try:
                if t is None:
                    return
                try:
                    _save_clip(t)
                except Exception as e:  # noqa: BLE001 (un clip malo no debe tumbar el directo)
                    print(f"  aviso: no pude crear el clip '{t['m']['title']}': {e}", flush=True)
                    if t.get("command"):
                        try:
                            db.finish_command(t["command"]["id"], False, f"{type(e).__name__}: {e}")
                        except Exception:  # noqa: BLE001
                            pass
            finally:
                pending_paths.difference_update(used)
                clip_queue.task_done()

    def review():
        window_from = max(0.0, st["offset"] - 6 * 60)
        win = [s for s in all_segments if s["end"] >= window_from]
        st["last_review"] = st["offset"]
        st["reviews"] += 1
        if not win:
            return
        try:
            lo, hi = int(window_from), int(st["offset"])
            loud, motion, hot_chat = signals(lo, hi)
            words_win = [w for w in all_words if w["end"] >= window_from]
            extra, labels = extras(lo, hi, words_win, hot_chat)
            n_hot = energy.annotate(win, loud, hot_chat, motion, extra=extra, labels=labels)
            ai_win = (energy.add_action_markers(win, loud, motion, hot_chat, extra=extra, labels=labels)
                      if prof.get("action") else win)
            print(f"  Pistas: {len(loud)} s de volumen alto, {len(motion)} s de acción, {len(hot_chat)} s de chat, "
                  f"{n_hot} frase(s) marcada(s)", flush=True)
            known = [(c.get("text") or " ".join(s2["text"] for s2 in all_segments
                      if s2["end"] > c["start"] and s2["start"] < c["end"]))
                     for c in chosen_all[-30:]] if (prof.get("dedupe") and config.DEDUPE) else []
            new, rej = review_window(ai_win, secs, chosen_all, st["offset"], min_score=min_score, max_new=max_new,
                                     words=words_win, profile=prof, game=game, known_texts=known)
            fresh = [r for r in rej if r["title"] not in seen_rej]
            seen_rej.update(r["title"] for r in fresh)
            db.save_rejected(sid, fresh)
            for m in new:
                try:
                    make_clip(m)
                except Exception as e:  # noqa: BLE001
                    print(f"  aviso: no pude crear el clip '{m['title']}': {e}", flush=True)
        except Exception as e:  # noqa: BLE001
            print(f"  aviso: revisión fallida: {e}", flush=True)
        # libera disco: los clips solo salen de los últimos minutos
        for s in segs:
            if s["end"] < st["offset"] - 20 * 60 and str(s["path"]) not in pending_paths:
                s["path"].unlink(missing_ok=True)

    # ------------------------------------------------------------------ "Clip ahora"
    def serve_clip_now(c, info):
        end = st["offset"]
        n = _clamp(info["secs"], secs, 15, 120)
        start = max(0.0, end - n)
        text = " ".join(s["text"] for s in all_segments if s["end"] > start and s["start"] < end)
        words_win = [w for w in all_words if w["end"] >= start - 6 and w["start"] <= end]
        if words_win:       # que no arranque a media palabra: sube al inicio de la frase más cercano
            start = max(0.0, snap.snap_start(start, words_win))
        meta = title_for(text, fallback="Clip del directo")
        m = {"start": start, "end": end, "score": 70, "title": meta["title"], "hook": meta["hook"],
             "description": meta["description"], "hashtags": meta["hashtags"],
             "reason": "Clip manual (botón Clip ahora)"}
        make_clip(m, command=c)   # el hilo avisa cuando el clip ya está subido

    def handle_commands(force=False):
        for c in db.pending_commands(sid):
            if c["id"] not in waiting:
                waiting[c["id"]] = {"offset": st["offset"], "since": time.time(), "secs": c.get("seconds") or secs, "cmd": c}
        for cid_, info in list(waiting.items()):
            c = info["cmd"]
            new_chunk = st["offset"] > info["offset"] + 0.5
            late = time.time() - info["since"] > config.SEGMENT_SECONDS * 3 + 90
            if not (new_chunk or force or late):
                continue
            waiting.pop(cid_, None)
            if st["offset"] < 5:
                db.finish_command(c["id"], False, "Todavía no hay video grabado")
                continue
            try:
                serve_clip_now(c, info)
            except Exception as e:  # noqa: BLE001
                print(f"  aviso: 'Clip ahora' falló: {e}", flush=True)
                db.finish_command(c["id"], False, f"{type(e).__name__}: {e}")

    # ------------------------------------------------------------------ reconexión
    def reconnect():
        """Pide un enlace nuevo del directo y vuelve a grabar. Devuelve 'ok', 'ended', 'stop' o 'failed'."""
        nonlocal proc
        not_live = 0
        for attempt in range(config.LIVE_RECONNECTS):
            if db.stop_requested(sid):
                return "stop"
            st["state"] = "reconnecting"
            try:
                inputs, maps, _t = _resolve(src["url"], quality)
                st["session"] = _next_session(seg_dir, st["session"])
                proc = _start_ffmpeg(inputs, maps, seg_dir, logf, st["session"])
                if chat:
                    chat.session_start(st["offset"])
                st["reconnects"] += 1
                st["state"] = "recording"
                print(f"  ↻ reconectado (sesión {st['session']}, intento {attempt + 1})", flush=True)
                return "ok"
            except NotLive:
                not_live += 1
                if not_live >= 2:       # dos veces seguidas "ya no está en vivo": terminó de verdad
                    return "ended"
                wait = NOT_LIVE_RECHECK
            except Exception as e:  # noqa: BLE001
                wait = min(60, 5 * 2 ** attempt)
                print(f"  reconexión {attempt + 1}/{config.LIVE_RECONNECTS} falló ({type(e).__name__}: {str(e)[:100]}); "
                      f"pruebo otra vez en {wait} s", flush=True)
            end_wait = time.time() + wait
            while time.time() < end_wait:
                db.heartbeat({"live": sid})
                time.sleep(1)
        return "failed"

    # ------------------------------------------------------------------ bucle principal
    try:
        db.set_source(sid, error=None, progress={})
        st["brand"] = brand.load(work, template=opts.get("brand_template"))
        st["brand"]["progress_bar"] = bool(opts.get("progress_bar"))
        render_thread = threading.Thread(target=_clip_worker, name="live-clip-render", daemon=True)
        render_thread.start()
        inputs, maps, title = _resolve(src["url"], quality)
        proc = _start_ffmpeg(inputs, maps, seg_dir, logf, st["session"])
        db.set_source(sid, title=title, status="recording")
        print(f"  grabando: {title}", flush=True)
        if config.LIVE_CHAT:
            chat = LiveChat(src["url"])
            chat.session_start(0.0)
            chat.start()

        last_touch = 0.0
        last_new_file = time.time()
        n_files = 0
        fails = 0
        while True:
            db.heartbeat({"live": sid})
            if time.time() - last_touch > 60:
                db.touch_job(job["id"])
                last_touch = time.time()
            if not stopping and db.stop_requested(sid):
                stopping = True
                print("  parada pedida, cerrando…", flush=True)
                _stop_ffmpeg(proc)

            ended = proc.poll() is not None
            files = [f for f in sorted(seg_dir.glob("s*_seg_*.ts")) if _seg_session(f) >= min_session]
            prefix = f"s{st['session']:02d}_"
            cur = [f for f in files if f.name.startswith(prefix)]
            writing = cur[-1] if (cur and not ended) else None      # el trozo que ffmpeg todavía está escribiendo
            for f in files:
                if f.name not in done and f != writing:
                    done.add(f.name)
                    ingest(f)
            if len(files) > n_files:
                n_files, last_new_file = len(files), time.time()

            # si ffmpeg sigue vivo pero no sale ningún trozo nuevo, el stream se congeló: se mata para reconectar
            if not ended and not stopping and time.time() - last_new_file > config.SEGMENT_SECONDS * 3 + 60:
                print("  el stream se congeló (sin trozos nuevos), reconecto…", flush=True)
                proc.terminate()
                last_new_file = time.time()

            final = False
            if ended:
                if chat:
                    chat.session_end()
                if stopping:
                    final = True
                else:
                    fails = 0 if cur else fails + 1
                    tail = ""
                    try:
                        logf.flush()
                        tail = log_path.read_text(errors="ignore")[-300:].strip()
                    except Exception:  # noqa: BLE001
                        pass
                    print(f"  ffmpeg se detuvo ({'con' if cur else 'sin'} video nuevo)" + (f": {tail}" if tail else ""), flush=True)
                    res = reconnect() if fails <= config.LIVE_RECONNECTS else "failed"
                    if res == "ok":
                        last_new_file = time.time()
                        n_files = len(list(seg_dir.glob("s*_seg_*.ts")))
                    elif res == "failed" and st["offset"] < 1:
                        raise RuntimeError("ffmpeg no pudo grabar el directo: " + tail)
                    else:
                        final = True        # ended / stop / failed (pero ya había grabado algo)
                        stopping = stopping or res == "stop"

            if st["offset"] - st["last_review"] >= review_sec or (final and st["offset"] - st["last_review"] >= 20):
                review()
            handle_commands(force=final)
            if final:
                clip_queue.join()   # el directo ya terminó: espera a que los clips en cola terminen de subir

            db.set_progress(sid, recorded_sec=int(time.time() - t0), transcribed_sec=int(st["offset"]),
                            reviews=st["reviews"], clips=st["clips"], reconnects=st["reconnects"], state=st["state"],
                            chat_msgs=(chat.count() if chat else 0), pending_now=len(waiting))
            if final:
                break
            time.sleep(config.POLL_SECONDS)

        db.set_source(sid, status="stopped" if stopping else "done")
        db.finish_job(job["id"], ok=True)
    except NotLive as e:
        # el link nunca fue un directo en vivo: se avisa claro y no se reintenta
        db.set_source(sid, status="error", error=str(e)[:500])
        db.finish_job(job["id"], ok=False)
    except Exception as e:  # noqa: BLE001
        import traceback
        traceback.print_exc()
        import jobq
        msg, _retry = jobq.explain(e)   # un directo no se reintenta (ya pasó), pero el error sí se explica claro
        print(f"  ✖ {msg}", flush=True)
        db.set_source(sid, status="error", error=msg[:500])
        db.finish_job(job["id"], ok=False, error=f"{type(e).__name__}: {e}")
    finally:
        for cmd_id, info in list(waiting.items()):      # pedidos que quedaron sin atender
            db.finish_command(info["cmd"]["id"], False, "El directo terminó antes de poder cortar")
        if chat:
            chat.stop()
        if proc:
            _stop_ffmpeg(proc)
        if render_thread:
            clip_queue.join()
            clip_queue.put(None)
            render_thread.join()
        logf.close()
        shutil.rmtree(work, ignore_errors=True)
