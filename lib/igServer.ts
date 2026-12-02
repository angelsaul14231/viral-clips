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

/** Fila unificada: venga de `cuentas_ig` o del respaldo en `connections`. */
type FilaIg = {
  id: number | "connections";
  ig_user_id: string;
  username: string;
  account_type: string | null;
  token_encriptado: string;
  token_expira_en: string | null;
};

/** ¿Falla porque la tabla `cuentas_ig` todavía no existe en esta Supabase? */
function sinTablaIg(mensaje: unknown): boolean {
  return /cuentas_ig/i.test(String(mensaje || ""));
}

/** Lee la cuenta conectada. Si `cuentas_ig` no existe usa `connections` (network = instagram),
 *  así Instagram funciona sin depender de correr SQL a mano. */
async function leerCuentaIg(): Promise<{ fila: FilaIg | null; error?: string }> {
  try {
    const r = await supabaseAdmin
      .from("cuentas_ig")
      .select("id,ig_user_id,username,account_type,token_encriptado,token_expira_en")
      .is("token_invalido_en", null)
      .order("actualizado_en", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!r.error) {
      const d: any = r.data;
      if (!d) return { fila: null };
      return {
        fila: {
          id: Number(d.id),
          ig_user_id: String(d.ig_user_id || ""),
          username: String(d.username || ""),
          account_type: d.account_type ? String(d.account_type) : null,
          token_encriptado: String(d.token_encriptado || ""),
          token_expira_en: d.token_expira_en ? String(d.token_expira_en) : null,
        },
      };
    }
    if (!sinTablaIg(r.error.message)) return { fila: null, error: r.error.message };
  } catch (e: any) {
    if (!sinTablaIg(e?.message)) return { fila: null, error: String(e?.message || e) };
  }

  const c = await supabaseAdmin.from("connections").select("data").eq("network", "instagram").maybeSingle();
  if (c.error) return { fila: null, error: c.error.message };
  const d = (c.data?.data || {}) as Record<string, any>;
  if (!d.ig_user_id || d.token_invalido_en || !d.token_encriptado) return { fila: null };
  return {
    fila: {
      id: "connections",
      ig_user_id: String(d.ig_user_id),
      username: d.username ? String(d.username) : "",
      account_type: d.account_type ? String(d.account_type) : null,
      token_encriptado: String(d.token_encriptado),
      token_expira_en: d.token_expira_en ? String(d.token_expira_en) : null,
    },
  };
}

/** Guarda (o reemplaza) la cuenta de Instagram conectada. Devuelve el mensaje de error o null. */
export async function guardarCuentaIg(datos: {
  ig_user_id: string;
  username: string;
  account_type: string | null;
  token_encriptado: string;
  token_expira_en: string | null;
}): Promise<string | null> {
  const ahora = new Date().toISOString();
  const up = await supabaseAdmin.from("cuentas_ig").upsert(
    { ...datos, actualizado_en: ahora, token_invalido_en: null },
    { onConflict: "ig_user_id" },
  );
  if (!up.error) return null;
  if (!sinTablaIg(up.error.message)) return up.error.message;

  const prev = await supabaseAdmin.from("connections").select("data").eq("network", "instagram").maybeSingle();
  const w = await supabaseAdmin.from("connections").upsert({
    network: "instagram",
    data: { ...((prev.data?.data as Record<string, unknown>) || {}), ...datos, token_invalido_en: null, actualizado_en: ahora },
    updated_at: ahora,
  });
  return w.error ? w.error.message : null;
}

/** Actualiza el token (renovación) sin importar dónde esté guardada la cuenta. */
async function actualizarTokenIg(fila: FilaIg, token: string, expira: string | null): Promise<void> {
  const campos = { token_encriptado: encriptar(token), token_expira_en: expira, actualizado_en: new Date().toISOString() };
  if (fila.id !== "connections") {
    const { error } = await supabaseAdmin.from("cuentas_ig").update(campos).eq("id", fila.id);
    if (!error) return;
    if (!sinTablaIg(error.message)) {
      console.error("No se pudo guardar el token IG renovado:", error.message);
      return;
    }
  }
  const prev = await supabaseAdmin.from("connections").select("data").eq("network", "instagram").maybeSingle();
  await supabaseAdmin.from("connections").upsert({
    network: "instagram",
    data: {
      ...((prev.data?.data as Record<string, unknown>) || {}),
      ig_user_id: fila.ig_user_id,
      username: fila.username,
      account_type: fila.account_type,
      ...campos,
      token_invalido_en: null,
    },
    updated_at: new Date().toISOString(),
  });
}

/** Cuenta IG conectada en la web. Renueva el token automáticamente si está cerca de vencer. */
export async function cuentaIgActiva(): Promise<{ cuenta: IgCuenta | null; error?: string }> {
  const { fila, error } = await leerCuentaIg();
  if (error) return { cuenta: null, error };
  if (!fila?.token_encriptado || !esId(fila.ig_user_id)) {
    return { cuenta: null, error: "Conecta tu cuenta de Instagram en /autopiloto" };
  }
  let token: string;
  try {
    token = desencriptar(fila.token_encriptado);
  } catch {
    return { cuenta: null, error: "No pude leer el token de Instagram (revisa ENCRYPTION_KEY en Vercel)" };
  }
  const expira = fila.token_expira_en ? Date.parse(fila.token_expira_en) : 0;
  if (expira && expira - Date.now() < 7 * 86_400_000) {
    try {
      const r = await renovarTokenIg(token);
      token = r.token;
      await actualizarTokenIg(fila, token, r.expiresAt);
    } catch (e: any) {
      return { cuenta: null, error: `El token de Instagram venció y no se pudo renovar: ${String(e?.message || e).slice(0, 160)}. Reconecta en /autopiloto.` };
    }
  }
  return {
    cuenta: {
      igId: fila.ig_user_id,
      token,
      username: fila.username,
      accountType: fila.account_type || undefined,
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
