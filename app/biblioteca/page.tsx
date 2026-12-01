"use client";
import { useEffect, useRef, useState } from "react";
import ClipCard from "@/components/ClipCard";
import { ACTIVE, STATUS_LABEL } from "@/lib/format";
import type { Clip, SourceRow } from "@/lib/types";

export default function Biblioteca() {
  const [clips, setClips] = useState<Clip[]>([]);
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [demo, setDemo] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [err, setErr] = useState("");
  const [worker, setWorker] = useState<boolean | null>(null);
  const [sort, setSort] = useState<"viral" | "new" | "old">("viral");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState(0);
  const [minScore, setMinScore] = useState(0);
  const [status, setStatus] = useState<"all" | "publicado" | "programado" | "sin_publicar">("all");
  const [length, setLength] = useState<"all" | "short" | "medium" | "long">("all");
  const [onlyFormat, setOnlyFormat] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [note, setNote] = useState("");
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const reload = useRef<() => void>(() => {});

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;

    async function load() {
      clearTimeout(timer);
      let active = false;
      try {
        const r = await fetch("/api/clips", { cache: "no-store" });
        const j = await r.json();
        if (!alive) return;
        if (!r.ok) {
          setErr(j.error ?? "Error al cargar");
        } else {
          // Mantiene la URL del video ya cargada para que el reproductor no se reinicie al refrescar.
          setClips((prev) =>
            (j.clips as Clip[]).map((c) => {
              const old = prev.find((p) => p.id === c.id);
              return old && old.path === c.path ? { ...c, videoUrl: old.videoUrl ?? c.videoUrl, downloadUrl: old.downloadUrl ?? c.downloadUrl } : c;
            }),
          );
          setSources(j.sources);
          setDemo(!!j.demo);
          setWorker(j.worker ?? null);
          setErr("");
          active = (j.sources as SourceRow[]).some((s) => ACTIVE.includes(s.status)) || (j.editing ?? 0) > 0;
          setEditing(j.editing ?? 0);
        }
      } catch {
        if (alive) setErr("No se pudo conectar con el servidor");
      } finally {
        if (alive) setLoaded(true);
      }
      // Solo vuelve a consultar mientras haya trabajos en proceso.
      if (alive && active) timer = setTimeout(load, 5000);
    }

    reload.current = load;
    load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  /** Quita una fuente (id) o todas las pegadas/con error (sin id). */
  async function clean(id?: string) {
    if (!id && !confirm("┬┐Limpiar todo lo que est├í en cola, con error o detenido?\n\nLos clips ya creados NO se borran.")) return;
    setCleaning(true);
    setNote("");
    try {
      const res = await fetch("/api/sources", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(id ? { id } : {}),
      });
      const j = await res.json();
      if (!res.ok) {
        setErr(j.error ?? "No se pudo limpiar");
      } else {
        const parts = [`${j.removed} quitado(s) (encontr├⌐ ${j.found ?? 0})`];
        if (j.kept) parts.push(`${j.kept} se conserv├│ porque ya ten├¡a clips`);
        if (j.stopping) parts.push(`${j.stopping} directo(s) en proceso de parar`);
        if (j.more) parts.push("quedan m├ís: vuelve a tocar el bot├│n");
        setNote(parts.join(" ┬╖ "));
      }
    } catch {
      setErr("No se pudo conectar con el servidor");
    }
    setCleaning(false);
    reload.current();
  }

  /** Pone otra vez en cola una fuente que fall├│ (con las mismas opciones). */
  async function retry(id: string) {
    setCleaning(true);
    try {
      const r = await fetch("/api/sources/retry", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) setErr(j.error ?? "No se pudo reintentar");
      else setNote("Listo: lo puse otra vez en la cola.");
    } catch {
      setErr("No se pudo conectar con el servidor");
    }
    setCleaning(false);
    reload.current();
  }

  async function deleteSelected() {
    if (selected.size === 0) return;
    if (!confirm(`┬┐Eliminar ${selected.size} clip(s) para siempre?`)) return;
    setCleaning(true);
    setNote("");
    let deleted = 0;
    for (const id of selected) {
      try {
        const res = await fetch(`/api/clips/${id}`, { method: "DELETE" });
        if (res.ok) deleted++;
      } catch { /* ignore */ }
    }
    setClips((p) => p.filter((x) => !selected.has(x.id)));
    setSelected(new Set());
    setSelectMode(false);
    setNote(`Eliminados ${deleted} de ${selected.size} clips.`);
    setCleaning(false);
  }

  const working = sources.filter((s) => ACTIVE.includes(s.status));
  const failed = sources.filter((s) => s.status === "error");
  const stuck = sources.filter((s) => s.status === "queued");
  const cleanable = sources.filter((s) => s.status === "error" || s.status === "stopped" || ACTIVE.includes(s.status));
  const term = q.trim().toLowerCase();
  const filtered = clips.filter((c) => {
    if (c.score < minScore) return false;
    if (term && !c.title.toLowerCase().includes(term)) return false;
    if (status === "publicado" && c.publishStatus !== "published") return false;
    if (status === "programado" && c.publishStatus !== "scheduled") return false;
    if (status === "sin_publicar" && !!c.publishStatus) return false;
    const s = Number(c.seconds ?? 0);
    if (length === "short" && !(s > 0 && s <= 30)) return false;
    if (length === "medium" && !(s > 30 && s <= 60)) return false;
    if (length === "long" && !(s > 60)) return false;
    if (onlyFormat && !Object.keys(c.formats || {}).length) return false;
    return true;
  });
  const shown = sort === "viral" ? [...filtered].sort((a, b) => b.score - a.score) : sort === "old" ? [...filtered].reverse() : filtered;
  const STEPS = ["queued", "downloading", "transcribing", "analyzing", "clipping"];

  return (
    <>
      <h1>Biblioteca</h1>
      <p className="sub">Todos tus clips guardados.</p>

      {demo && <div className="banner">Supabase no est├í conectado, no hay clips reales que mostrar.</div>}
      {err && <div className="banner">{err}</div>}
      {note && <div className="banner ok">{note}</div>}
      {editing > 0 && <div className="banner ok">Ajustando {editing} clip(s)ΓÇª se actualizan solos cuando el worker termine.</div>}
      {worker === false && stuck.length > 0 && (
        <div className="banner">Hay trabajos en cola pero el worker est├í apagado. Enci├⌐ndelo en tu PC (docker run ΓÇª) y empezar├í solo.</div>
      )}

      {cleanable.length > 0 && (
        <div style={{ margin: "0 0 14px" }}>
          <button className="btn" onClick={() => clean()} disabled={cleaning}>
            {cleaning ? "LimpiandoΓÇª" : `≡ƒº╣ Limpiar cola y errores (${cleanable.length})`}
          </button>
        </div>
      )}

      {working.map((s) => (
        <div key={s.id} className="step active" style={{ marginBottom: 10, justifyContent: "space-between" }}>
          <div style={{ display: "flex", gap: 12, alignItems: "center", minWidth: 0 }}>
            <i className="dot" />
            <div style={{ minWidth: 0 }}>
              <b>{STATUS_LABEL[s.status] ?? s.status}ΓÇª{STEPS.includes(s.status) ? ` (paso ${STEPS.indexOf(s.status) + 1} de ${STEPS.length})` : ""}</b>
              <span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis" }}>{s.title ?? s.url}</span>
              {s.error && <span style={{ display: "block", color: "var(--muted)", fontSize: 12 }}>{s.error}</span>}
            </div>
          </div>
          <button className="btn ghost sm" onClick={() => clean(s.id)} disabled={cleaning}>
            Quitar
          </button>
        </div>
      ))}
      {failed.map((s) => (
        <div key={s.id} className="banner">
          <b>Fall├│:</b> {s.title ?? s.url}<br />
          <span style={{ color: "var(--muted)", fontSize: 13, wordBreak: "break-word" }}>{s.error}</span>
          <div style={{ marginTop: 8, display: "flex", gap: 8 }}>
            <button className="btn sm" onClick={() => retry(s.id)} disabled={cleaning}>
              Γå╗ Reintentar
            </button>
            <button className="btn ghost sm" onClick={() => clean(s.id)} disabled={cleaning}>
              Quitar
            </button>
          </div>
        </div>
      ))}

      {clips.length > 0 && (
        <div style={{ margin: "14px 0 0", display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="≡ƒöì Buscar por t├¡tuloΓÇª" style={{ maxWidth: 260 }} />
          <select value={sort} onChange={(e) => setSort(e.target.value as "viral" | "new" | "old")} style={{ maxWidth: 220 }}>
            <option value="viral">M├ís virales primero</option>
            <option value="new">M├ís recientes primero</option>
            <option value="old">M├ís antiguos primero</option>
          </select>
          <select value={minScore} onChange={(e) => setMinScore(Number(e.target.value))} style={{ maxWidth: 180 }}>
            <option value={0}>Cualquier score</option>
            <option value={60}>Score 60%+</option>
            <option value={75}>Score 75%+</option>
            <option value={90}>Score 90%+</option>
          </select>
          <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} style={{ maxWidth: 180 }}>
            <option value="all">Cualquier estado</option>
            <option value="publicado">Publicados</option>
            <option value="programado">Programados</option>
            <option value="sin_publicar">Sin publicar</option>
          </select>
          <select value={length} onChange={(e) => setLength(e.target.value as typeof length)} style={{ maxWidth: 170 }}>
            <option value="all">Cualquier duraci├│n</option>
            <option value="short">Hasta 30 s</option>
            <option value="medium">31ΓÇô60 s</option>
            <option value="long">M├ís de 60 s</option>
          </select>
          <label style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--muted)", fontSize: 13 }}>
            <input type="checkbox" checked={onlyFormat} onChange={(e) => setOnlyFormat(e.target.checked)} style={{ width: "auto", margin: 0 }} />
            Con 1:1 / 16:9
          </label>
          <button className="btn ghost sm" onClick={() => { setQ(""); setMinScore(0); setStatus("all"); setLength("all"); setOnlyFormat(false); }}>
            Limpiar filtros
          </button>
          <small style={{ color: "var(--muted)" }}>{filtered.length} de {clips.length} clips</small>
        </div>
      )}

      {clips.length > 0 && (
        <div style={{ margin: "10px 0", display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <button className="btn sm ghost" onClick={() => { setSelectMode(!selectMode); if (selectMode) setSelected(new Set()); }}>
            {selectMode ? "Γ£ò Cancelar selecci├│n" : "Γÿæ Seleccionar clips"}
          </button>
          {selectMode && selected.size > 0 && (
            <button className="btn sm" onClick={deleteSelected} disabled={cleaning} style={{ background: "#ef4444", color: "#fff", border: "none" }}>
              {cleaning ? "EliminandoΓÇª" : `≡ƒùæ Eliminar ${selected.size} clip(s)`}
            </button>
          )}
          {selectMode && (
            <button className="btn sm ghost" onClick={() => setSelected(new Set(shown.map((c) => c.id)))}>
              Seleccionar todos ({shown.length})
            </button>
          )}
        </div>
      )}
      <div className="clips">{shown.map((c) => (
        <div key={c.id} style={{ position: "relative", outline: selectMode && selected.has(c.id) ? "2px solid #3b82f6" : "none", borderRadius: 8 }}>
          {selectMode && (
            <label style={{ position: "absolute", top: 8, left: 8, zIndex: 10, background: "rgba(0,0,0,0.6)", borderRadius: 4, padding: "2px 6px", cursor: "pointer" }}>
              <input type="checkbox" checked={selected.has(c.id)} onChange={(e) => {
                const next = new Set(selected);
                if (e.target.checked) next.add(c.id); else next.delete(c.id);
                setSelected(next);
              }} style={{ width: "auto", margin: 0 }} />
            </label>
          )}
          <ClipCard clip={c} onDeleted={(id) => setClips((p) => p.filter((x) => x.id !== id))} onAdjusted={() => reload.current()} />
        </div>
      ))}</div>

      {loaded && !demo && clips.length === 0 && working.length === 0 && failed.length === 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          A├║n no hay clips. Ve a <b>Crear clips</b>, pega un link y toca Analizar video (con el worker encendido).
        </div>
      )}
    </>
  );
}
