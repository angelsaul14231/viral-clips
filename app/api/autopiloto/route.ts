import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/db";
import { autorizadoWorker, leerConfig, projects } from "@/lib/autopilot";
import type { IgHistorial, IgPendiente, QueueItem } from "@/lib/autopilot";
import { cuentaIgActiva, estadoContenedor, publicarContenedor } from "@/lib/igServer";
import { authToken, sessionSecret, verifySession } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const ID_RE = /^[\da-f-]{36}$/i;
const MAX_QUEUE = 50;

const msg = (m: string) => {
  if (/violates check constraint|check constraint/i.test(m) && /network/i.test(m)) {
    return "Falta correr supabase/PEGAR-AHORA.sql en la Supabase de la web (abre las redes del piloto).";
  }
  if (/connections/i.test(m)) return "Falta correr 0013_conexiones.sql en la Supabase de la web";
  return m;
};

function limpiarQueue(v: unknown): QueueItem[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((q: any) => q && ID_RE.test(String(q.id ?? "")))
    .slice(-MAX_QUEUE)
    .map((q: any) => ({
      id: String(q.id),
      clip_id: String(q.clip_id ?? ""),
      title: String(q.title || "Clip sin título").slice(0, 160),
      page: String(q.page ?? "").slice(0, 40),
      network: String(q.network ?? "").slice(0, 80),
      status: ["queued", "publishing", "error", "published"].includes(String(q.status)) ? String(q.status) : "queued",
      scheduled_at: String(q.scheduled_at || new Date().toISOString()),
      error: q.error ? String(q.error).slice(0, 300) : null,
    }))
    .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
}

/** El middleware deja pasar el POST del piloto para que el worker pueda llamar sin cookie;
 *  aquí distinguimos al worker (firma HMAC) de la UI (sesión de la app). */
async function esUsuario(req: NextRequest): Promise<boolean> {
  const pw = (process.env.APP_PASSWORD || "").trim();
  if (!pw) return true; // desarrollo local, donde el middleware tampoco pide contraseña
  if ((await verifySession(req.cookies.get("cf_session")?.value, sessionSecret())) !== null) return true;
  const cookie = req.cookies.get("cf_auth")?.value;
  return !!cookie && cookie === (await authToken(pw));
}

/** La config y la cola viven en la MISMA fila `autopilot`. Leemos el JSON crudo para no perder
 *  los campos que la UI no muestra (cola espejada, adelantos pendientes). */
async function datosCrudos(): Promise<{ data: Record<string, unknown>; error: string | null }> {
  const { data, error } = await supabaseAdmin
    .from("connections")
    .select("data")
    .eq("network", "autopilot")
    .maybeSingle();
  if (error) return { data: {}, error: msg(error.message) };
  const d = data?.data;
  return { data: d && typeof d === "object" && !Array.isArray(d) ? (d as Record<string, unknown>) : {}, error: null };
}

async function guardar(data: Record<string, unknown>): Promise<string | null> {
  const r = await supabaseAdmin.from("connections").upsert({
    network: "autopilot",
    data,
    updated_at: new Date().toISOString(),
  });
  return r.error ? msg(r.error.message) : null;
}

/** Reels de Instagram que quedaron "en proceso": la sync los termina sin volver a crear el contenedor. */
async function finalizarIg(pendientes: IgPendiente[]): Promise<{ pendientes: IgPendiente[]; historial: IgHistorial[] }> {
  const quedan: IgPendiente[] = [];
  const historial: IgHistorial[] = [];
  const lote = pendientes.filter((p) => /^\d{5,}$/.test(String(p.container_id))).slice(0, 5);
  for (const p of lote) {
    const at = new Date().toISOString();
    try {
      const { cuenta } = await cuentaIgActiva();
      if (!cuenta) throw new Error("Sin cuenta de Instagram conectada en /autopiloto");
      const st = await estadoContenedor(String(p.container_id), cuenta.token);
      if (st.code === "FINISHED") {
        const id = await publicarContenedor(cuenta.igId, String(p.container_id), cuenta.token);
        historial.push({ post_id: p.post_id, page_id: p.page_id, ok: true, id, at });
      } else if (st.code === "PUBLISHED") {
        historial.push({ post_id: p.post_id, page_id: p.page_id, ok: true, id: String(p.container_id), at });
      } else if (st.code === "ERROR" || st.code === "EXPIRED") {
        historial.push({ post_id: p.post_id, page_id: p.page_id, ok: false, error: `Instagram: ${st.detalle || st.code}`, at });
      } else if (Date.now() - Date.parse(String(p.created_at || at)) > 20 * 60_000) {
        historial.push({ post_id: p.post_id, page_id: p.page_id, ok: false, error: "Instagram tardó demasiado en procesar el Reel", at });
      } else {
        quedan.push(p);
      }
    } catch (e: any) {
      if (Date.now() - Date.parse(String(p.created_at || at)) > 20 * 60_000) {
        historial.push({ post_id: p.post_id, page_id: p.page_id, ok: false, error: String(e?.message || e).slice(0, 300), at });
      } else {
        quedan.push(p);
      }
    }
  }
  return { pendientes: [...quedan, ...pendientes.slice(lote.length)].slice(-20), historial };
}

/** Worker y web tienen Supabase distintas: la cola se espeja desde el worker con HMAC. */
function enCola(queue: QueueItem[] | undefined, pageIds: string[]): QueueItem[] {
  if (!pageIds.length) return [];
  const nets = new Set(pageIds.map((id) => `facebook:${id}`));
  return (queue || []).filter((q) => nets.has(q.network)).slice(0, 30);
}

export async function GET() {
  const [cfg, proyectos] = await Promise.all([leerConfig(), projects()]);
  if (cfg.error) return NextResponse.json({ error: cfg.error }, { status: 500 });

  const pageIds = cfg.data.page_ids.length
    ? cfg.data.page_ids
    : proyectos.flatMap((p) => p.paginas.map((x) => x.id));

  return NextResponse.json({
    config: cfg.data,
    projects: proyectos,
    pages: proyectos.flatMap((p) => p.paginas.map((page) => ({ ...page, project: p.nombre, projectId: p.id }))),
    queue: enCola(cfg.data.queue, pageIds),
    status: {
      savedAt: cfg.data.updated_at ?? null,
      workerSyncsEvery: "15 s",
      queueEvery: "1 min",
    },
  });
}

/** La UI guarda la config; el worker lee/espeja con la misma firma HMAC del secreto R2/Tigris. */
export async function POST(req: NextRequest) {
  const raw = await req.text();
  let b: any = {};
  try {
    b = raw ? JSON.parse(raw) : {};
  } catch {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
  }

  const firmado = autorizadoWorker(raw, req.headers.get("x-autopiloto"));

  // El worker sube su cola y recoge los "Publicar ahora" de la UI (misma firma, sin cookie).
  // Va ANTES de la lectura de config: el worker marca estos POST con `worker: true` para
  // que Vercel no los confunda con llamadas de la UI, así que hay que revisar la acción primero.
  if (firmado && b.action === "sync_queue") {
    const { data: actual, error: lectura } = await datosCrudos();
    if (lectura) return NextResponse.json({ error: lectura }, { status: 500 });
    const ack = new Set((Array.isArray(b.ack_advance) ? b.ack_advance : []).map(String).filter((x: string) => ID_RE.test(x)));
    const advance = (Array.isArray(actual.advance) ? actual.advance : [])
      .map(String)
      .filter((x) => ID_RE.test(x) && !ack.has(x))
      .slice(0, 20);
    const pendientes = (Array.isArray(actual.ig_pending) ? actual.ig_pending : []) as IgPendiente[];
    const ig = pendientes.length ? await finalizarIg(pendientes) : { pendientes: [], historial: [] as IgHistorial[] };
    const historial = [...ig.historial, ...(Array.isArray(actual.ig_last) ? actual.ig_last : [])]
      .slice(0, 10) as IgHistorial[];
    const hechos = ig.historial.filter((x) => x.ok && x.post_id).map((x) => String(x.post_id));
    const igDone = [...new Set([...(Array.isArray(actual.ig_done) ? actual.ig_done.map(String) : []), ...hechos])].slice(-200);
    const siguiente = { ...actual, queue: limpiarQueue(b.queue), advance, ig_pending: ig.pendientes, ig_last: historial, ig_done: igDone };
    const error = await guardar(siguiente);
    if (error) return NextResponse.json({ error }, { status: 500 });
    return NextResponse.json({ ok: true, advance, ig: { publicados: ig.historial.filter((x) => x.ok).length, pendientes: ig.pendientes.length } });
  }

  // El worker solo pide la config: no cambia nada aquí.
  if (firmado && b.worker === true) {
    const cfg = await leerConfig();
    if (cfg.error) return NextResponse.json({ ok: false, error: cfg.error }, { status: 500 });
    return NextResponse.json({ ok: true, config: cfg.data });
  }

  if (!firmado && !(await esUsuario(req))) return NextResponse.json({ error: "No autorizado" }, { status: 401 });

  const action = String(b.action ?? "");

  // Adelantar un clip que ya estaba en cola: el worker lo recoge en ~30 s.
  if (action === "ahora") {
    const postId = String(b.post_id ?? "");
    if (!ID_RE.test(postId)) return NextResponse.json({ error: "Post no válido" }, { status: 400 });
    const { data: actual, error: lectura } = await datosCrudos();
    if (lectura) return NextResponse.json({ error: lectura }, { status: 500 });
    const queue = limpiarQueue(actual.queue);
    const item = queue.find((q) => q.id === postId && q.status === "queued");
    if (!item) return NextResponse.json({ error: "Ese clip ya no está en cola" }, { status: 409 });
    item.scheduled_at = new Date(Date.now() - 5000).toISOString();
    const advance = [...new Set([...(Array.isArray(actual.advance) ? actual.advance.map(String) : []), postId])].slice(-20);
    const error = await guardar({ ...actual, queue, advance });
    if (error) return NextResponse.json({ error }, { status: 500 });
    return NextResponse.json({ ok: true, id: postId });
  }

  if (action === "apagar" || action === "config" || action === "encender" || action === "encolar") {
    const { data: actual, error: lectura } = await datosCrudos();
    if (lectura) return NextResponse.json({ error: lectura }, { status: 500 });
    const current = await leerConfig();
    if (current.error) return NextResponse.json({ error: current.error }, { status: 500 });

    if (action === "apagar") {
      const error = await guardar({
        ...actual,
        enabled: false,
        auto_approve: false,
        page_ids: current.data.page_ids,
        max_per_run: current.data.max_per_run,
        instagram: current.data.instagram ?? false,
      });
      if (error) return NextResponse.json({ error }, { status: 500 });
      return NextResponse.json({ ok: true, queued: 0, page_ids: current.data.page_ids });
    }

    const rawPages = b.page_ids === undefined ? current.data.page_ids : b.page_ids;
    const page_ids = (Array.isArray(rawPages) ? rawPages : []).map(String).filter((x) => /^\d+$/.test(x));
    if ((action === "encender" || action === "encolar") && !page_ids.length) {
      return NextResponse.json({ error: "Conecta una cuenta de Facebook y elige al menos una página" }, { status: 400 });
    }
    const max_per_run = Math.max(1, Math.min(25, Number(b.max_per_run ?? current.data.max_per_run) || 5));
    const auto_approve = action === "encender" ? true : b.auto_approve === undefined ? current.data.auto_approve : Boolean(b.auto_approve);
    const enabled = action === "encender" ? true : current.data.enabled;
    const instagram = b.instagram === undefined ? current.data.instagram ?? false : Boolean(b.instagram);
    const error = await guardar({ ...actual, enabled, page_ids, auto_approve, max_per_run, instagram });
    if (error) return NextResponse.json({ error }, { status: 500 });
    return NextResponse.json({ ok: true, queued: 0, warnings: [], page_ids });
  }

  return NextResponse.json({ error: "Acción desconocida" }, { status: 400 });
}
