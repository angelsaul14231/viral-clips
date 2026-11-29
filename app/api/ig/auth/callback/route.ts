import { NextRequest, NextResponse } from "next/server";
import { appUrl, fbAppId, fbAppSecret } from "@/lib/graph";
import { supabaseAdmin } from "@/lib/db";
import { encriptar } from "@/lib/crypto";
import { IG_GRAPH, IG_TOKEN_URL, tokenLargoInstagram } from "@/lib/igServer";

export const dynamic = "force-dynamic";

/** Vuelve de Instagram con el código: canjea el token, valida la cuenta y la guarda encriptada. */
export async function GET(req: NextRequest) {
  const { searchParams, origin } = new URL(req.url);
  const base = appUrl(origin);
  const volver = (q: string) => NextResponse.redirect(`${base}/autopiloto?${q}`);

  const state = searchParams.get("state");
  const esperado = req.cookies.get("ig_oauth_state")?.value;
  const error = searchParams.get("error_description") || searchParams.get("error");
  if (error) return volver(`ig=${encodeURIComponent(error)}`);
  if (!state || !esperado || state !== esperado) {
    return volver("ig=" + encodeURIComponent("Login de Instagram inválido o expirado, intenta de nuevo"));
  }
  const code = searchParams.get("code");
  if (!code) return volver("ig=" + encodeURIComponent("Instagram no devolvió el código"));

  const appId = fbAppId();
  const secret = fbAppSecret();
  if (!appId || !secret) return volver("ig=" + encodeURIComponent("Faltan FB_APP_ID / FB_APP_SECRET en Vercel"));

  try {
    const shortRes = await fetch(IG_TOKEN_URL, {
      method: "POST",
      body: new URLSearchParams({
        client_id: appId,
        client_secret: secret,
        grant_type: "authorization_code",
        redirect_uri: `${base}/api/ig/auth/callback`,
        code,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const respuesta: any = await shortRes.json();
    if (respuesta.error) {
      throw new Error(respuesta?.error?.message || respuesta?.error || "No se pudo obtener el token de Instagram");
    }
    // Instagram Login responde { data: [{ access_token, user_id, permissions }] }.
    const short = Array.isArray(respuesta?.data) ? respuesta.data[0] || {} : respuesta;
    if (!short?.access_token) {
      throw new Error("Instagram no devolvió el token de acceso");
    }
    const permisos = String(short.permissions || "");
    if (permisos && !permisos.includes("instagram_business_content_publish")) {
      throw new Error("Falta el permiso instagram_business_content_publish en la app de Meta");
    }
    const token = await tokenLargoInstagram(String(short.access_token), secret);

    const meRes = await fetch(`${IG_GRAPH}/me?fields=id,username,account_type&access_token=${encodeURIComponent(token)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
    const me: any = await meRes.json();
    if (me.error) throw new Error(me.error.message || "Instagram rechazó el token");
    const igId = String(me.user_id || me.id || short.user_id || "");
    if (!/^\d{5,}$/.test(igId)) throw new Error("Instagram no devolvió un id de cuenta válido");
    const tipo = String(me.account_type || "").toUpperCase();
    if (tipo && !["BUSINESS", "CREATOR"].includes(tipo)) {
      throw new Error("Tu Instagram es personal: conviértelo a Business/Creator para poder publicar con la API");
    }

    const { error: upErr } = await supabaseAdmin.from("cuentas_ig").upsert({
      ig_user_id: igId,
      username: String(me.username || ""),
      account_type: tipo || null,
      token_encriptado: encriptar(token),
      token_expira_en: new Date(Date.now() + 60 * 86_400_000).toISOString(),
      actualizado_en: new Date().toISOString(),
      token_invalido_en: null,
    }, { onConflict: "ig_user_id" });
    if (upErr) throw new Error(upErr.message || "No se pudo guardar la cuenta de Instagram");

    const r = volver("ig=ok");
    r.cookies.set("ig_oauth_state", "", { path: "/", maxAge: 0 });
    return r;
  } catch (e: any) {
    return volver("ig=" + encodeURIComponent(String(e?.message || e).slice(0, 200)));
  }
}
