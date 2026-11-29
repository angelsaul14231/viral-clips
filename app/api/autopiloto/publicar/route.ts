import { NextRequest, NextResponse } from "next/server";
import { autorizadoWorker, leerConfig, tokenDePagina } from "@/lib/autopilot";
import type { IgPendiente } from "@/lib/autopilot";
import { signClipPaths } from "@/lib/storage";
import { publicarEnPagina } from "@/lib/fbServer";
import { cuentaIgActiva, publicarReelIg } from "@/lib/igServer";
import { supabaseAdmin } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// El worker llama aquí firmando el cuerpo con R2_SECRET_ACCESS_KEY (la misma llave de Tigris).
// La web busca el token fresco de la página en su Supabase, firma el clip y publica el Reel.
// Si el piloto tiene Instagram activo, el MISMO clip sale también en tu perfil profesional de Instagram
// (cuenta conectada por su propio login, sin pasar por la Página de Facebook).
const POST_RE = /^[\da-f-]{36}$/i;

async function datosCrudos(): Promise<Record<string, unknown>> {
  const { data } = await supabaseAdmin
    .from("connections")
    .select("data")
    .eq("network", "autopilot")
    .maybeSingle();
  const d = data?.data;
  return d && typeof d === "object" && !Array.isArray(d) ? (d as Record<string, unknown>) : {};
}

async function guardarDatos(d: Record<string, unknown>): Promise<void> {
  await supabaseAdmin.from("connections").upsert({
    network: "autopilot",
    data: d,
    updated_at: new Date().toISOString(),
  });
}

export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (!autorizadoWorker(raw, req.headers.get("x-autopiloto"))) {
    return NextResponse.json({ ok: false, error: "No autorizado (falta la llave R2/Tigris en Vercel)" }, { status: 401 });
  }
  let b: any = {};
  try {
    b = raw ? JSON.parse(raw) : {};
  } catch {
    return NextResponse.json({ ok: false, error: "JSON inválido" }, { status: 400 });
  }
  const pageId = String(b.page_id ?? "");
  const path = String(b.storage_path ?? "");
  if (!/^\d{5,}$/.test(pageId)) return NextResponse.json({ ok: false, error: "Página no válida" }, { status: 400 });
  if (!/^[\w./-]+\.mp4$/i.test(path) || path.includes("..")) {
    return NextResponse.json({ ok: false, error: "Archivo no válido" }, { status: 400 });
  }
  const title = String(b.title ?? "").slice(0, 255);
  const message = String(b.message ?? "").slice(0, 5000);

  try {
    const t = await tokenDePagina(pageId);
    if (!t.token) return NextResponse.json({ ok: false, error: t.error || "Sin token para esa página" }, { status: 404 });

    const firmados = await signClipPaths([path], 6 * 3600);
    const url = firmados[0]?.signedUrl;
    if (!url) return NextResponse.json({ ok: false, error: "No pude firmar el clip (revisa /almacenamiento)" }, { status: 500 });

    const r = await publicarEnPagina({
      paginaId: pageId,
      token: t.token,
      tipo: "reel",
      urlArchivo: url,
      titulo: title || null,
      mensaje: message || null,
    });

    // ---- Instagram: login propio, Reel directo al perfil profesional (NO va a la Página de FB).
    const cfg = await leerConfig();
    if (cfg.error || !cfg.data.instagram) return NextResponse.json({ ...r, ig: { ok: true, skipped: true } });

    const postId = POST_RE.test(String(b.post_id ?? "")) ? String(b.post_id) : "";
    const datos0 = await datosCrudos();
    const yaEnviado = (Array.isArray(datos0.ig_done) ? datos0.ig_done.map(String) : []).includes(postId) && !!postId;
    if (yaEnviado) return NextResponse.json({ ...r, ig: { ok: true, skipped: true, reason: "ya publicado en Instagram" } });

    try {
      const { cuenta, error } = await cuentaIgActiva();
      if (!cuenta) {
        return NextResponse.json({ ...r, ig: { ok: false, error: error || "Conecta tu Instagram en /autopiloto" } });
      }
      const coverPath = String(b.cover_path ?? "");
      const coverUrl = /^[\w./-]+\.(jpg|jpeg|png|webp)$/i.test(coverPath) && !coverPath.includes("..")
        ? (await signClipPaths([coverPath], 6 * 3600))[0]?.signedUrl ?? null
        : null;
      const caption = [title, message].filter(Boolean).join("\n\n").slice(0, 2200);
      const ig = await publicarReelIg({
        igId: cuenta.igId,
        token: cuenta.token,
        videoUrl: url,
        caption,
        coverUrl,
        waitMs: 12_000,
      });
      const datos = await datosCrudos();
      const pendientes = (Array.isArray(datos.ig_pending) ? datos.ig_pending : []) as IgPendiente[];
      const done = [...new Set([...(Array.isArray(datos.ig_done) ? datos.ig_done.map(String) : []), ...(postId ? [postId] : [])])].slice(-200);
      let sigPendientes = pendientes;
      if (ig.pending && ig.containerId) {
        // Meta sigue procesando: la sync de la cola termina el contenedor, sin crear otro.
        const nuevo: IgPendiente = { post_id: postId, page_id: pageId, container_id: ig.containerId, caption, created_at: new Date().toISOString() };
        sigPendientes = [...pendientes.filter((p) => p.post_id !== postId || !postId), nuevo].slice(-20);
      }
      if (ig.ok) await guardarDatos({ ...datos, ig_done: done, ig_pending: sigPendientes });
      return NextResponse.json({ ...r, ig });
    } catch (e: any) {
      // Facebook ya salió: un fallo de IG no debe marcar el post como fallido ni repetirlo.
      return NextResponse.json({ ...r, ig: { ok: false, error: String(e?.message || e).slice(0, 300) } });
    }
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: String(e?.message || e).slice(0, 300) }, { status: 500 });
  }
}
