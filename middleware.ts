import { NextResponse, type NextRequest } from "next/server";
import { authToken, sessionSecret, verifySession } from "@/lib/auth";

// Protege toda la app con una contraseña (variable APP_PASSWORD).
// Importante: las rutas /api usan la service role key, así que NO deben quedar abiertas al público.
export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const pw = process.env.APP_PASSWORD;

  if (!pw) {
    if (process.env.NODE_ENV === "production") {
      return new NextResponse("Falta definir la variable APP_PASSWORD en Vercel (Settings > Environment Variables) y volver a desplegar.", { status: 503 });
    }
    return NextResponse.next(); // en tu PC (desarrollo) pasa sin contraseña
  }

  // Rutas que se llaman sin sesión de la app: el cron de Supabase usa Bearer CRON_SECRET
  // y el login del panel de Facebook usa ADMIN_PASSWORD. Cada una valida su propio secreto.
  const publicas = [
    "/login",
    "/api/login",
    "/api/registro",
    "/api/logout",
    "/api/cron",
    "/api/fb/cron",
    "/api/fb/health",   // monitor de disponibilidad: pública y mínima, sin datos sensibles
    "/api/fb/admin/login",
    "/api/ig/auth/callback", // valida el state con su propia cookie; no necesita la sesión de la app
  ];
  if (publicas.includes(pathname)) return NextResponse.next();
  // El worker llama sin cookie de la app: el POST del piloto valida su firma HMAC
  // con R2_SECRET_ACCESS_KEY por dentro (y la UI comprueba su sesión allí mismo).
  // El GET sigue protegido aquí para no exponer la cola públicamente.
  if (req.method === "POST" && (pathname === "/api/autopiloto" || pathname === "/api/autopiloto/publicar")) {
    return NextResponse.next();
  }
  // El panel admin valida su propia cookie firmada dentro de cada ruta.
  if (pathname.startsWith("/api/fb/admin/")) return NextResponse.next();

  // Sesión de cuenta (usuario + contraseña) o, como antes, solo la clave de acceso.
  if (await verifySession(req.cookies.get("cf_session")?.value, sessionSecret())) return NextResponse.next();

  const cookie = req.cookies.get("cf_auth")?.value;
  if (cookie && cookie === (await authToken(pw))) return NextResponse.next();

  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  return NextResponse.redirect(url);
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
