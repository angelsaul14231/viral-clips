import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/db";
import { encriptar } from "@/lib/crypto";
import { GRAPH_BASE } from "@/lib/graph";
import { noAutorizado, sesionOAcceso } from "@/lib/fbAuth";

export const dynamic = "force-dynamic";

// POST: guarda una cuenta nueva (token de usuario obtenido por OAuth en el
// navegador). Se valida contra Facebook, se encripta y queda ligada al dueño.
export async function POST(req: NextRequest) {
  const sesion = await sesionOAcceso(req);
  if (!sesion) return noAutorizado();

  try {
    const { nombre, userToken } = await req.json();
    if (!nombre || !userToken || typeof nombre !== "string" || nombre.length > 80) {
      return NextResponse.json({ error: "Faltan datos (nombre, userToken)" }, { status: 400 });
    }

    const check = await fetch(`${GRAPH_BASE}/me?fields=id,name&access_token=${encodeURIComponent(userToken)}`);
    const checkData = await check.json();
    if (checkData.error) {
      return NextResponse.json({ error: "Token de Facebook inválido: " + checkData.error.message }, { status: 400 });
    }
    // El dueño es la persona de Facebook del token: da igual si entró con usuario
    // o con la clave de acceso, el piloto verá la cuenta igual.
    const dueno = String(checkData.id || sesion.sub);

    // Una cuenta por persona de Facebook: si ya existe, se actualiza el token en vez
    // de crear filas duplicadas cada vez que se abre /facebook. Así el piloto ve
    // siempre la sesión más reciente.
    const existente = await supabaseAdmin
      .from("cuentas_fb")
      .select("id")
      .eq("propietario_fb_id", dueno)
      .order("creado_en", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (existente.error) throw existente.error;

    const datos = {
      nombre: nombre.trim(),
      token_encriptado: encriptar(userToken),
      propietario_fb_id: dueno,
      token_invalido_en: null,
    };

    const guardar = async (conTokenInvalido: boolean) => {
      const cuerpo = conTokenInvalido ? datos : { nombre: datos.nombre, token_encriptado: datos.token_encriptado, propietario_fb_id: datos.propietario_fb_id };
      if (existente.data?.id) {
        return supabaseAdmin
          .from("cuentas_fb")
          .update(cuerpo)
          .eq("id", existente.data.id)
          .select("id, nombre, creado_en")
          .single();
      }
      return supabaseAdmin
        .from("cuentas_fb")
        .insert(cuerpo)
        .select("id, nombre, creado_en")
        .single();
    };

    let { data, error } = await guardar(true);
    // Si la migración 005 todavía no se corrió, guardamos igual sin esa columna.
    if (error && /token_invalido_en/i.test(error.message)) {
      ({ data, error } = await guardar(false));
    }

    if (error) throw error;
    return NextResponse.json({ cuenta: data, actualizada: Boolean(existente.data?.id) });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Error al guardar la cuenta" }, { status: 500 });
  }
}

// GET: cuentas del usuario (nunca expone tokens)
export async function GET(req: NextRequest) {
  const sesion = await sesionOAcceso(req);
  if (!sesion) return noAutorizado();

  const consulta = (columnas: string) => {
    const q = supabaseAdmin.from("cuentas_fb").select(columnas).order("creado_en", { ascending: false });
    // Con la clave de acceso se listan todas: es el dueño de la instalación.
    return sesion.sub === "acceso" ? q : q.eq("propietario_fb_id", sesion.sub);
  };

  // token_invalido_en lo crea la migración 005: si aún no existe, se lista igual sin ese dato
  let { data, error } = await consulta("id, nombre, creado_en, token_invalido_en");
  if (error) ({ data, error } = await consulta("id, nombre, creado_en"));

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ cuentas: data });
}

