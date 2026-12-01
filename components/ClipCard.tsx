"use client";
import { useState } from "react";
import Link from "next/link";
import type { Clip } from "@/lib/types";
import { tagsPara } from "@/lib/social";

type Net = "tiktok" | "shorts" | "reels";

export default function ClipCard({ clip, onDeleted, onAdjusted }: { clip: Clip; onDeleted?: (id: string) => void; onAdjusted?: () => void }) {
  const real = Boolean(clip.videoUrl);
  const [busy, setBusy] = useState(false);
  const [pub, setPub] = useState(clip.isPublic ?? true);
  const [copied, setCopied] = useState<Net | "">("");
  const [adj, setAdj] = useState(false);
  const [a, setA] = useState({ start: clip.start, end: clip.end, layout: "" });
  const [hooks, setHooks] = useState(false);
  const [when, setWhen] = useState("");
  const [sched, setSched] = useState<{ at?: string; status?: string; error?: string }>({ at: clip.scheduledAt, status: clip.publishStatus, error: clip.publishError });
  const [vOpen, setVOpen] = useState(false);
  const [vStatus, setVStatus] = useState(clip.viralStatus);
  const [title, setTitle] = useState(clip.title);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  async function adjust() {
    setBusy(true); setNote(null);
    const r = await fetch(`/api/clips/${clip.id}/rerender`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ start: a.start, end: a.end, layout: a.layout || undefined }),
    }).catch(() => null);
    const j = await r?.json().catch(() => ({}));
    setBusy(false);
    if (r?.ok) { setNote({ ok: true, text: "En cola: el worker lo rehace y se actualiza solo." }); setAdj(false); onAdjusted?.(); }
    else setNote({ ok: false, text: j?.error ?? "No se pudo pedir el ajuste" });
  }

  // Gancho alternativo: rehace el clip con otro texto arriba (para probar A/B publicando las dos versiones)
  async function narrate() {
    setBusy(true); setNote(null);
    const r = await fetch(`/api/clips/${clip.id}/rerender`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ start: clip.start, end: clip.end, narrate: true }),
    }).catch(() => null);
    const j = await r?.json().catch(() => ({}));
    setBusy(false);
    if (r?.ok) { setNote({ ok: true, text: "En cola: el worker genera la versi├│n narrada y se actualiza solo." }); onAdjusted?.(); }
    else setNote({ ok: false, text: j?.error ?? "No se pudo pedir la versi├│n narrada" });
  }

  async function tryHook(h: string) {
    setBusy(true); setNote(null);
    const r = await fetch(`/api/clips/${clip.id}/rerender`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ start: a.start, end: a.end, hook: h }),
    }).catch(() => null);
    const j = await r?.json().catch(() => ({}));
    setBusy(false);
    if (r?.ok) { setNote({ ok: true, text: "En cola: el worker rehace el clip con ese gancho." }); onAdjusted?.(); }
    else setNote({ ok: false, text: j?.error ?? "No se pudo pedir el cambio" });
  }

  async function schedule(cancel = false) {
    if (!cancel && !when) return setNote({ ok: false, text: "Elige fecha y hora" });
    setBusy(true); setNote(null);
    const r = await fetch(`/api/clips/${clip.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scheduled_at: cancel ? null : new Date(when).toISOString() }),
    }).catch(() => null);
    const j = await r?.json().catch(() => ({}));
    setBusy(false);
    if (r?.ok) {
      setSched(cancel ? {} : { at: new Date(when).toISOString(), status: "scheduled" });
      setNote({ ok: true, text: cancel ? "Programaci├│n cancelada." : "Programado. El worker lo publica en tu p├ígina de Facebook a esa hora (necesita FB_PAGE_ID y FB_PAGE_TOKEN)." });
    } else setNote({ ok: false, text: j?.error ?? "No se pudo programar" });
  }

  // ├ürea viral: usar otro t├¡tulo, aprobar/descartar o programar en la mejor hora libre
  async function viralAct(body: Record<string, unknown>, okText: string, after?: () => void) {
    setBusy(true); setNote(null);
    const r = await fetch(`/api/clips/${clip.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const j = await r?.json().catch(() => ({}));
    setBusy(false);
    if (r?.ok) { setNote({ ok: true, text: okText }); after?.(); } else setNote({ ok: false, text: j?.error ?? "No se pudo (┬┐corriste 0009_viral.sql?)" });
  }

  async function remove() {
    if (!confirm("┬┐Seguro que quieres eliminar este clip para siempre?")) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/clips/${clip.id}`, { method: "DELETE" });
      if (res.ok) return onDeleted ? onDeleted(clip.id) : window.location.reload();
      const j = await res.json().catch(() => ({}));
      alert(j.error || "Error al eliminar el clip");
    } catch {
      alert("Error de conexi├│n");
    }
    setBusy(false);
  }

  async function togglePublic() {
    const next = !pub;
    setPub(next);
    const res = await fetch(`/api/clips/${clip.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ is_public: next }),
    }).catch(() => null);
    if (!res || !res.ok) setPub(!next);
  }

  // Texto listo para pegar: frase con sentido + marca primero. Nunca el t├¡tulo del clip.
  function textFor(net: Net) {
    const p = clip.pack;
    const frase = (clip.description || "").split("\n").filter(Boolean)[0]?.trim() || "Mira lo que pas├│";
    if (net === "tiktok") {
      const cuerpo = p?.tiktok?.caption || frase;
      return `${cuerpo}\n${tagsPara(p?.tiktok?.hashtags ?? clip.hashtags, 5).join(" ")}`;
    }
    if (net === "reels") {
      const cuerpo = p?.reels?.caption || frase;
      return `${cuerpo}\n${tagsPara(p?.reels?.hashtags ?? clip.hashtags, 5).join(" ")}`;
    }
    const cuerpo = p?.shorts?.description || frase;
    return `${cuerpo}\n${tagsPara(p?.shorts?.hashtags ?? clip.hashtags, 4).join(" ")}`;
  }

  async function copyText(net: Net) {
    try {
      await navigator.clipboard.writeText(textFor(net));
      setCopied(net);
      setTimeout(() => setCopied(""), 1800);
    } catch { /* sin permiso de portapapeles */ }
  }

  return (
    <div className="clip">
      <div className="v" style={real ? { background: "#000", padding: 0 } : { background: clip.thumb }}>
        {real ? (
          <video src={clip.videoUrl} poster={clip.thumbUrl} controls playsInline preload="metadata" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        ) : (
          <>
            <span className="tag">{clip.start}ΓÇô{clip.end}</span>
            <span className="play">Γû╢</span>
            <div className="cap">{clip.captions}</div>
          </>
        )}
      </div>
      <div className="meta">
        <p>{title}</p>
        {!!Object.keys(clip.formats || {}).length && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "4px 0" }}>
            {Object.entries(clip.formats || {}).map(([kind, f]) => f?.downloadUrl
              ? <a key={kind} className="pill ghost" style={{ fontSize: 11, padding: "2px 8px" }} href={f.downloadUrl} target="_blank" rel="noreferrer">Γ¼ç {f.label || (kind === "square" ? "1:1" : "16:9")}</a>
              : <span key={kind} className="pill ghost" style={{ fontSize: 11, padding: "2px 8px" }}>{f?.label || (kind === "square" ? "1:1" : "16:9")}</span>)}
          </div>
        )}
        <small><span className="viral">{clip.score}% viral</span> ┬╖ {clip.seconds ? `${clip.seconds} s ┬╖ ` : ""}{clip.sizeMb} MB ┬╖ {clip.start}ΓÇô{clip.end}</small>
        {clip.reason && <small style={{ display: "block", marginTop: 6, fontFamily: "inherit" }}>{clip.reason}</small>}

        <div className="acts">
          {clip.downloadUrl
            ? <a className="btn sm" href={clip.downloadUrl} style={{ textAlign: "center" }}>Descargar</a>
            : <button className="btn sm" disabled>Descargar</button>}
          {(["tiktok", "shorts", "reels"] as Net[]).map((n) => (
            <button key={n} className="btn sm ghost" onClick={() => copyText(n)} title="Copia t├¡tulo, descripci├│n y hashtags para esa red">
              {copied === n ? "┬íCopiado!" : `≡ƒôï ${n === "tiktok" ? "TikTok" : n === "shorts" ? "Shorts" : "Reels"}`}
            </button>
          ))}
          <button className="btn sm ghost" onClick={togglePublic} title="Si est├í p├║blico aparece en el Top y el feed de la comunidad">
            {pub ? "≡ƒîÉ P├║blico" : "≡ƒöÆ Privado"}
          </button>
          {clip.pack?.hooks?.length ? <button className="btn sm ghost" onClick={() => setHooks(!hooks)} title="Otros 3 textos para el arranque del clip">≡ƒÄú Ganchos</button> : null}
          {clip.thumbUrl && <a className="btn sm ghost" href={clip.thumbUrl} target="_blank" rel="noreferrer" style={{ textAlign: "center" }} title="Miniatura autom├ítica">≡ƒû╝ Miniatura</a>}
          <Link className="btn sm ghost" href={`/editor/${clip.id}`} style={{ textAlign: "center" }} title="Editor completo: recorte, encuadre, texto y miniaturas">≡ƒÄ¼ Editor</Link>
          <button className="btn sm ghost" onClick={() => setAdj(!adj)}>Γ£Å∩╕Å Ajustar</button>
          <button className="btn sm ghost" onClick={narrate} disabled={busy} title="Genera una versi├│n con voz narrando el contexto (Modo Original)">≡ƒÄÖ Pasar a narrado</button>
          <button className="btn sm" onClick={remove} disabled={busy} style={{ background: "#ef4444", color: "#fff", border: "none" }}>
            {busy ? "EliminandoΓÇª" : "Eliminar clip"}
          </button>
        </div>
        {hooks && clip.pack?.hooks && (
          <div style={{ marginTop: 10, display: "grid", gap: 6 }}>
            <small style={{ color: "var(--muted)" }}>Prueba otro gancho: el worker rehace el clip con ese texto arriba. Publica las dos versiones y compara.</small>
            {clip.pack.hooks.map((h) => (
              <div key={h} style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontSize: 13 }}>{h}</span>
                <button className="btn sm ghost" onClick={() => tryHook(h)} disabled={busy}>Usar</button>
              </div>
            ))}
            {clip.pack.first_comment && <small style={{ color: "var(--muted)" }}>≡ƒÆ¼ Comentario para fijar: {clip.pack.first_comment}</small>}
          </div>
        )}
        {clip.viral && (
          <div style={{ marginTop: 10 }}>
            <button className="btn sm ghost" onClick={() => setVOpen(!vOpen)} style={{ width: "100%", textAlign: "left" }}>
              ≡ƒöÑ Viral {clip.viral.score}/100 ┬╖ {vStatus === "approved" ? "Γ£à aprobado" : clip.viral.verdict === "ready" ? "Γ£à listo para publicar" : clip.viral.verdict === "review" ? "≡ƒæÇ rev├¡salo" : "Γ¢ö flojo"} {vOpen ? "Γû┤" : "Γû╛"}
            </button>
            {vOpen && (
              <div style={{ display: "grid", gap: 8, marginTop: 8, fontSize: 13 }}>
                {clip.viral.risks?.length ? <div className="banner" style={{ margin: 0, fontSize: 12 }}>ΓÜá∩╕Å Riesgo para Facebook: {clip.viral.risks.join(", ")}. Rev├¡salo antes de publicar.</div> : null}
                <small style={{ color: "var(--muted)" }}>T├¡tulos (mejor primero). Actual: <b>{title}</b></small>
                {(clip.viral.titles ?? []).map((t) => (
                  <div key={t.t} style={{ display: "flex", gap: 8, justifyContent: "space-between", alignItems: "center" }}>
                    <span>{t.t} <small style={{ color: "var(--muted)" }}>({t.score}{t.angle ? ` ┬╖ ${t.angle}` : ""})</small></span>
                    <button className="btn sm ghost" disabled={busy || t.t === title} onClick={() => viralAct({ title: t.t }, "T├¡tulo cambiado.", () => setTitle(t.t))}>Usar</button>
                  </div>
                ))}
                {clip.viral.hashtags?.length ? <small>{clip.viral.hashtags.join(" ")} <a href="#" onClick={(e) => { e.preventDefault(); navigator.clipboard?.writeText((clip.viral?.hashtags ?? []).join(" ")); }}>copiar</a></small> : null}
                {clip.thumbBUrl && <small>≡ƒû╝ <a href={clip.thumbBUrl} target="_blank" rel="noreferrer">Miniatura B</a> (prueba A/B contra la principal)</small>}
                <small><a href="/viral">≡ƒÜÇ Abrir en Hacerlo viral</a> para cambiar la miniatura, el t├¡tulo y los hashtags</small>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button className="btn sm" disabled={busy || sched.status === "published"} onClick={() => viralAct({ auto_slot: true }, "Programado en la mejor hora libre. M├¡ralo abajo al recargar.", () => { setVStatus("approved"); setSched({ status: "scheduled" }); })}>≡ƒòÉ Programar a la mejor hora</button>
                  <button className="btn sm ghost" disabled={busy} onClick={() => viralAct({ viral_status: "approved" }, "Aprobado.", () => setVStatus("approved"))}>Γ£à Aprobar</button>
                  <button className="btn sm ghost" disabled={busy} onClick={() => viralAct({ viral_status: "rejected" }, "Descartado.", () => setVStatus("rejected"))}>≡ƒùæ Descartar</button>
                </div>
              </div>
            )}
          </div>
        )}
        <div style={{ marginTop: 10, display: "grid", gap: 6 }}>
          {sched.status === "scheduled" && sched.at && <small>≡ƒùô Programado: {new Date(sched.at).toLocaleString()} ┬╖ <a href="#" onClick={(e) => { e.preventDefault(); schedule(true); }}>cancelar</a></small>}
          {sched.status === "published" && <small>Γ£à Publicado en Facebook</small>}
          {sched.status === "error" && <small style={{ color: "#ef4444" }}>ΓÜá∩╕Å No se public├│: {sched.error}</small>}
          {sched.status !== "published" && sched.status !== "scheduled" && (
            <div style={{ display: "flex", gap: 8 }}>
              <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} style={{ flex: 1 }} aria-label="Programar publicaci├│n en Facebook" />
              <button className="btn sm ghost" onClick={() => schedule()} disabled={busy}>≡ƒùô Programar</button>
            </div>
          )}
        </div>
        {adj && (
          <div style={{ marginTop: 10, display: "grid", gap: 8 }}>
            <small style={{ color: "var(--muted)" }}>Tiempos del video original (ej. 12:30). Cambia el inicio/fin o el encuadre y el worker lo rehace.</small>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <input value={a.start} onChange={(e) => setA({ ...a, start: e.target.value })} placeholder="Inicio" />
              <input value={a.end} onChange={(e) => setA({ ...a, end: e.target.value })} placeholder="Fin" />
            </div>
            <select value={a.layout} onChange={(e) => setA({ ...a, layout: e.target.value })}>
              <option value="">Mismo encuadre</option>
              <option value="crop">Vertical</option>
              <option value="split">Dividido: cara grande</option>
              <option value="split_eq">Dividido: equilibrado</option>
              <option value="split_game">Dividido: juego grande</option>
              <option value="duo">Dos personas</option>
              <option value="blur">Fondo difuminado</option>
            </select>
            <button className="btn sm" onClick={adjust} disabled={busy}>{busy ? "EnviandoΓÇª" : "Rehacer clip"}</button>
          </div>
        )}
        {note && <div className={`banner ${note.ok ? "ok" : ""}`} style={{ marginTop: 8, marginBottom: 0, fontSize: 12 }}>{note.text}</div>}
      </div>
    </div>
  );
}
