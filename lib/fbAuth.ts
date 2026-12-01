import { NextRequest, NextResponse } from "next/server";
import { COOKIE_ADMIN, COOKIE_USUARIO, Sesion, verificarSesion } from "@/lib/fbSession";
import { supabaseAdmin } from "@/lib/db";

// El middleware ya bloquea las rutas protegidas; estas funciones se usan
// adem├ís dentro de cada ruta para saber QUI├ëN es el due├▒o (defensa en profundidad).

// --- Revocaci├│n: una cookie firmada vale 7 d├¡as, pero si el admin rechaza a un
// usuario NO debe seguir entrando hasta que caduque. Se consulta la BD directamente
// (sin cach├⌐) para que los cambios de aprobaci├│n se reflejen inmediatamente.
async function usuarioSigueAprobado(fbId: string): Promise<boolean> {
  try {
    const { data, error } = await supabaseAdmin
      .from("usuarios_autorizados")
      .select("estado")
      .eq("fb_id", fbId)
      .maybeSingle();
    // Fallo cerrado: una cookie firmada vale d├¡as; si no podemos confirmar la aprobaci├│n,
    // no dejamos entrar a alguien que pudo ser rechazado mientras la BD no respond├¡a.
    if (error) return false;
    return data?.estado === "aprobado";
  } catch {
    return false;
  }
}

export async function sesionDe(req: NextRequest): Promise<Sesion | null> {
  const s = await verificarSesion(req.cookies.get(COOKIE_USUARIO)?.value);
  if (!s || s.rol !== "usuario") return null;
  return (await usuarioSigueAprobado(s.sub)) ? s : null;
}

export async function adminDe(req: NextRequest): Promise<Sesion | null> {
  const s = await verificarSesion(req.cookies.get(COOKIE_ADMIN)?.value);
  return s && s.rol === "admin" ? s : null;
}

export function noAutorizado() {
  return NextResponse.json({ error: "No autorizado" }, { status: 401 });
}

export function opcionesCookie(maxAgeSegundos: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    maxAge: maxAgeSegundos,
    path: "/",
  };
}
