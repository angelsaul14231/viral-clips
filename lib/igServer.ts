// Instagram API con LOGIN DE INSTAGRAM: publica Reels directo al perfil profesional de la cuenta
// conectada. NO depende de la Página de Facebook (ese es el otro flujo, que aquí no usamos).
// La cuenta debe ser Business o Creator. Flujo: crear contenedor -> esperar FINISHED -> media_publish.

import { supabaseAdmin } from "./db";
import { desencriptar, encriptar } from "./crypto";
import { limpiarEnv } from "./env";

const VERSION = limpiarEnv(process.env.IG_GRAPH_VERSION) || "v25.0";
export const IG_GRAPH = `https://graph.instagram.com/${VERSION}`;
export const IG_OAUTH = "https://www.instagram.com/oauth/authorize";
export const IG_TOKEN_URL = "https://api.instagram.com/oauth/access_token";

export type IgResult = {
  ok: boolean;
  id?: string;
  containerId?: string;
  pending?: boolean;
  error?: string;
  reintentable?: boolean;
};
export type IgCuenta = { igId: string; token: string; username: string; accountType?: string };

const CODIGOS_FATALES = new Set([190, 102, 200, 10, 100, 368, 506]);

class IgError extends Error {
  constructor(mensaje: string, public codigo?: number, public reintentable = true) {
    super(mensaje);
  }
}

async function llamar(url: string, init?: RequestInit): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(30_000) });
  } catch (e: any) {
    throw new IgError(`Sin respuesta de Instagram: ${e?.message || e}`, undefined, true);
  }
  let data: any;
  try {
    data = await res.json();
  } catch {
    throw new IgError(`Respuesta no válida de Instagram (HTTP ${res.status})`, undefined, res.status >= 500);
  }
  if (data?.error_type || data?.error_message) {
    const codigo = typeof data.code === "number" ? data.code : undefined;
    throw new IgError(`${data.error_message || "Error de Instagram"} (código ${codigo ?? "?"})`, codigo, false);
  }
  if (data?.error) {
    const e = data.error;
    const codigo = typeof e.code === "number" ? e.code : undefined;
    const sub = typeof e.error_subcode === "number" ? `/${e.error_subcode}` : "";
    const mensaje = `${e.message || "Error de Instagram"} (código ${codigo ?? "?"}${sub})`;
    if (codigo === 9007) throw new IgError(mensaje, codigo, true); // contenedor aún en proceso
    throw new IgError(mensaje, codigo, codigo === undefined ? true : !CODIGOS_FATALES.has(codigo));
  }
  return data;
}

function formulario(campos: Record<string, string | undefined | null>): URLSearchParams {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(campos)) if (v !== undefined && v !== null && v !== "") p.set(k, v);
  return p;
}

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));
const esId = (x: unknown) => /^\d{5,}$/.test(String(x ?? ""));

/** Canjea el token de corta duración por uno de larga duración (~60 días). */
export async function tokenLargoInstagram(codeToken: string, appSecret: string): Promise<string> {
  const j = await llamar(
    `${IG_GRAPH.replace(/\/v[^/]+$/, "")}/access_token?grant_type=ig_exchange_token` +
      `&client_secret=${encodeURIComponent(appSecret)}&access_token=${encodeURIComponent(codeToken)}`,
  );
  return String(j?.access_token || codeToken);
}

/** Renueva un token de Instagram que está por vencer (no necesita secret). */
export async function renovarTokenIg(token: string): Promise<{ token: string; expiresAt: string | null }> {
  const j = await llamar(
    `${IG_GRAPH.replace(/\/v[^/]+$/, "")}/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(token)}`,
  );
  const nuevo = String(j?.access_token || token);
  return {
    token: nuevo,
    expiresAt: typeof j?.expires_in === "number"
      ? new Date(Date.now() + j.expires_in * 1000).toISOString()
      : null,
  };
}

/** Cuenta IG conectada en la web. Renueva el token automáticamente si está cerca de vencer. */
export async function cuentaIgActiva(): Promise<{ cuenta: IgCuenta | null; error?: string }> {
  const { data, error } = await supabaseAdmin
    .from("cuentas_ig")
    .select("id,ig_user_id,username,account_type,token_encriptado,token_expira_en")
    .is("token_invalido_en", null)
    .order("actualizado_en", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    return { cuenta: null, error: /cuentas_ig/i.test(error.message)
      ? "Falta correr supabase/PEGAR-AHORA.sql en la Supabase de la web (tabla cuentas_ig)."
      : error.message };
  }
  if (!data?.token_encriptado || !esId(data?.ig_user_id)) {
    return { cuenta: null, error: "Conecta tu cuenta de Instagram en /autopiloto" };
  }
  let token: string;
  try {
    token = desencriptar(String(data.token_encriptado));
  } catch {
    return { cuenta: null, error: "No pude leer el token de Instagram (revisa ENCRYPTION_KEY en Vercel)" };
  }
  const expira = data.token_expira_en ? Date.parse(String(data.token_expira_en)) : 0;
  if (expira && expira - Date.now() < 7 * 86_400_000) {
    try {
      const r = await renovarTokenIg(token);
      token = r.token;
      const { error: upErr } = await supabaseAdmin.from("cuentas_ig").update({
        token_encriptado: encriptar(token),
        token_expira_en: r.expiresAt,
        actualizado_en: new Date().toISOString(),
      }).eq("id", data.id);
      if (upErr) console.error("No se pudo guardar el token IG renovado:", upErr.message);
    } catch (e: any) {
      return { cuenta: null, error: `El token de Instagram venció y no se pudo renovar: ${String(e?.message || e).slice(0, 160)}. Reconecta en /autopiloto.` };
    }
  }
  return {
    cuenta: {
      igId: String(data.ig_user_id),
      token,
      username: String(data.username || ""),
      accountType: data.account_type ? String(data.account_type) : undefined,
    },
  };
}

/** Crea el contenedor del Reel. La URL debe ser pública (firmada); Meta la descarga al procesar. */
export async function crearContenedorReel(p: {
  igId: string;
  token: string;
  videoUrl: string;
  caption: string;
  coverUrl?: string | null;
}): Promise<string> {
  if (!esId(p.igId) || !p.token || !p.videoUrl) throw new IgError("Faltan datos para crear el Reel en Instagram");
  const base = {
    media_type: "REELS",
    video_url: p.videoUrl,
    caption: (p.caption || "").slice(0, 2200),
    share_to_feed: "true",
    access_token: p.token,
  };
  if (p.coverUrl) {
    try {
      const conPortada = await llamar(`${IG_GRAPH}/${p.igId}/media`, {
        method: "POST",
        body: formulario({ ...base, cover_url: p.coverUrl }),
      });
      if (esId(conPortada?.id)) return String(conPortada.id);
    } catch (e: any) {
      console.error("Instagram rechazó la portada:", String(e?.message || e).slice(0, 160));
    }
  }
  const j = await llamar(`${IG_GRAPH}/${p.igId}/media`, { method: "POST", body: formulario(base) });
  if (!esId(j?.id)) throw new IgError("Instagram no devolvió el contenedor del Reel");
  return String(j.id);
}

export async function estadoContenedor(containerId: string, token: string): Promise<{ code: string; detalle: string }> {
  if (!esId(containerId) || !token) throw new IgError("Contenedor o token no válido");
  const j = await llamar(`${IG_GRAPH}/${containerId}?fields=status_code,status&access_token=${encodeURIComponent(token)}`);
  return { code: String(j?.status_code || ""), detalle: typeof j?.status === "string" ? j.status : JSON.stringify(j?.status || "") };
}

/** Un solo intento: si la respuesta se pierde NO se reintenta (evita duplicar el Reel). */
export async function publicarContenedor(igId: string, containerId: string, token: string): Promise<string> {
  if (!esId(igId) || !esId(containerId) || !token) throw new IgError("Faltan datos para publicar en Instagram");
  const j = await llamar(`${IG_GRAPH}/${igId}/media_publish`, {
    method: "POST",
    body: formulario({ creation_id: containerId, access_token: token }),
  });
  if (!esId(j?.id)) throw new IgError("Instagram no devolvió el id del Reel publicado");
  return String(j.id);
}

/** Publica el Reel completo. Si Meta sigue procesando, devuelve pending para que la sync lo termine. */
export async function publicarReelIg(p: {
  igId: string;
  token: string;
  videoUrl: string;
  caption: string;
  coverUrl?: string | null;
  containerId?: string | null;
  waitMs?: number;
}): Promise<IgResult> {
  try {
    const containerId = p.containerId && esId(p.containerId) ? p.containerId : await crearContenedorReel(p);
    const end = Date.now() + Math.min(45_000, Math.max(0, p.waitMs ?? 20_000));
    let ultimo = "";
    while (true) {
      const st = await estadoContenedor(containerId, p.token);
      ultimo = st.code || ultimo;
      if (st.code === "FINISHED") {
        const id = await publicarContenedor(p.igId, containerId, p.token);
        return { ok: true, id, containerId };
      }
      if (st.code === "PUBLISHED") return { ok: true, id: containerId, containerId };
      if (st.code === "ERROR" || st.code === "EXPIRED") {
        return { ok: false, containerId, error: `Instagram no pudo procesar el Reel (${st.detalle || st.code})`, reintentable: false };
      }
      if (Date.now() >= end) return { ok: true, pending: true, containerId, error: `En proceso (${ultimo || "IN_PROGRESS"})` };
      await dormir(3000);
    }
  } catch (e: any) {
    const m = String(e?.message || e);
    if (/código 9007/i.test(m)) return { ok: true, pending: true, error: "En proceso (IN_PROGRESS)" };
    return { ok: false, error: m.slice(0, 300), reintentable: e instanceof IgError ? e.reintentable : true };
  }
}
