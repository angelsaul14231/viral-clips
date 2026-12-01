"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import Avatar from "@/components/Avatar";
import { useMe } from "@/lib/useMe";

const DONATE = process.env.NEXT_PUBLIC_DONATE_URL || "";
type Noti = { id: string; titulo: string; cuerpo?: string | null; url?: string | null; tipo?: string; leida: boolean; creado_en: string };

export default function Topbar() {
  const path = usePathname();
  const { me, loaded } = useMe();
  const [name, setName] = useState("");
  const [open, setOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [notis, setNotis] = useState<Noti[]>([]);
  const [unread, setUnread] = useState(0);

  useEffect(() => { setOpen(false); setBellOpen(false); }, [path]);

  const loadNotis = useCallback(async () => {
    try {
      const r = await fetch("/api/notificaciones?limit=12", { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) return;
      setNotis(j.notificaciones || []);
      setUnread(Number(j.unread) || 0);
    } catch {}
  }, []);

  useEffect(() => {
    if (!me) return;
    loadNotis();
    const t = setInterval(loadNotis, 30_000);
    return () => clearInterval(t);
  }, [me, loadNotis]);

  async function mark(read: { id?: string; all?: boolean }) {
    try {
      const r = await fetch("/api/notificaciones", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(read),
      });
      if (!r.ok) return;
      if (read.all) { setUnread(0); setNotis((v) => v.map((n) => ({ ...n, leida: true }))); }
      else if (read.id) {
        setNotis((v) => v.map((n) => n.id === read.id ? { ...n, leida: true } : n));
        setUnread((v) => Math.max(0, v - 1));
      }
    } catch {}
  }
  useEffect(() => {
    try {
      const saved = localStorage.getItem("cf_clipper") || "";
      // Las p├íginas que ya exist├¡an (Mis redes, Estad├¡sticas, En vivoΓÇª) usan este nombre: con cuenta se llena solo la primera vez.
      if (me && !saved) localStorage.setItem("cf_clipper", me.display_name);
      setName(saved || me?.display_name || "");
    } catch {}
  }, [path, me]);

  async function logout() {
    await fetch("/api/logout", { method: "POST" }).catch(() => null);
    window.location.href = "/login";
  }

  if (path === "/login") return null;
  const item = { display: "block", padding: "10px 14px", fontSize: 14, color: "var(--text)", background: "transparent", border: 0, width: "100%", textAlign: "left" as const, font: "inherit", cursor: "pointer" };
  return (
    <header className="topbar">
      <Link href="/crear" className="logo" style={{ fontWeight: 700, fontSize: 20 }}>ΓÜí Clip<b>Forge</b></Link>
      {DONATE && <a href={DONATE} target="_blank" rel="noreferrer" className="pill green">ΓÖÑ Donar</a>}
      {me && (
        <div style={{ position: "relative", marginLeft: "auto" }}>
          <button type="button" className="pill ghost" onClick={() => { setBellOpen((o) => !o); setOpen(false); if (!bellOpen) loadNotis(); }}
            aria-label="Notificaciones" aria-haspopup="menu" aria-expanded={bellOpen} style={{ position: "relative" }}>
            ≡ƒöö{unread > 0 && <span style={{ position: "absolute", top: -6, right: -5, minWidth: 18, height: 18, borderRadius: 9,
              background: unread > 9 ? "#ef4444" : "var(--cyan)", color: "#fff", fontSize: 10, fontWeight: 800,
              display: "grid", placeItems: "center", padding: "0 4px" }}>{unread > 9 ? "9+" : unread}</span>}
          </button>
          {bellOpen && (
            <>
              <div onClick={() => setBellOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 40 }} />
              <div role="menu" style={{ position: "absolute", right: 0, top: "calc(100% + 8px)", zIndex: 50, width: 320,
                maxHeight: 420, overflowY: "auto", background: "var(--panel)", border: "1px solid var(--line)",
                borderRadius: 14, boxShadow: "0 10px 30px rgba(0,0,0,.45)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center",
                  padding: "12px 14px", borderBottom: "1px solid var(--line)" }}>
                  <b style={{ fontSize: 14 }}>Notificaciones</b>
                  {unread > 0 && <button className="btn ghost sm" onClick={() => mark({ all: true })}>Marcar todas</button>}
                </div>
                {notis.length === 0 ? (
                  <p style={{ padding: 16, color: "var(--muted)", fontSize: 13, margin: 0 }}>Sin avisos por ahora.</p>
                ) : notis.map((n) => {
                  const body = (
                    <>
                      <b style={{ fontSize: 13, color: n.leida ? "var(--muted)" : "var(--text)" }}>{n.titulo}</b>
                      {n.cuerpo && <span style={{ display: "block", color: "var(--muted)", fontSize: 12, marginTop: 2 }}>{n.cuerpo}</span>}
                      <span style={{ display: "block", color: "var(--muted2)", fontSize: 10, marginTop: 4 }}>
                        {new Date(n.creado_en).toLocaleString("es-DO", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </>
                  );
                  return (
                    <div key={n.id} role="menuitem" onClick={() => { setBellOpen(false); if (!n.leida) mark({ id: n.id }); }}
                      style={{ padding: "10px 14px", borderBottom: "1px solid var(--line)", cursor: "pointer",
                        background: n.leida ? "transparent" : "rgba(34,211,238,.07)" }}>
                      {n.url ? <Link href={n.url} style={{ textDecoration: "none", color: "inherit", display: "block" }}>{body}</Link> : body}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}
      {me ? (
        <div style={{ position: "relative" }}>
          <button type="button" className="pill ghost" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} style={{ padding: "4px 14px 4px 4px" }}>
            <Avatar name={me.display_name} src={me.avatar} size={32} />
            {me.display_name}
          </button>
          {open && (
            <>
              <div onClick={() => setOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 40 }} />
              <div role="menu" style={{ position: "absolute", right: 0, top: "calc(100% + 8px)", zIndex: 50, minWidth: 210, background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14, overflow: "hidden", boxShadow: "0 10px 30px rgba(0,0,0,.45)" }}>
                <div style={{ padding: "12px 14px", borderBottom: "1px solid var(--line)" }}>
                  <b>{me.display_name}</b>
                  <div><small style={{ color: "var(--muted)" }}>@{me.username}</small></div>
                </div>
                <Link href="/cuenta" role="menuitem" style={item}>≡ƒæñ Mi cuenta y foto</Link>
                <Link href="/redes" role="menuitem" style={item}>≡ƒöù Mis redes</Link>
                <button type="button" role="menuitem" onClick={logout} style={{ ...item, borderTop: "1px solid var(--line)", color: "#ff6b8f" }}>Γå⌐ Salir</button>
              </div>
            </>
          )}
        </div>
      ) : loaded ? (
        <Link href="/login?crear=1" className="pill ghost">≡ƒæñ {name || "Crear mi cuenta"}</Link>
      ) : null}
    </header>
  );
}
