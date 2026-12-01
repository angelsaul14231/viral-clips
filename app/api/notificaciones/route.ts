import { NextResponse } from "next/server";
import { serverClient } from "@/lib/supabase";

export const dynamic = "force-dynamic";

/** Avisos para la campana. Si la migraci├│n 0024 a├║n no corri├│, devuelve una lista vac├¡a en vez de romper el panel. */
export async function GET(req: Request) {
  const db = serverClient();
  if (!db) return NextResponse.json({ notificaciones: [], unread: 0 });
  const limit = Math.min(50, Math.max(1, Number(new URL(req.url).searchParams.get("limit")) || 20));
  try {
    const [list, count] = await Promise.all([
      db.from("notificaciones")
        .select("id,titulo,cuerpo,url,tipo,leida,creado_en")
        .order("creado_en", { ascending: false })
        .limit(limit),
      db.from("notificaciones").select("id", { count: "exact", head: true }).eq("leida", false),
    ]);
    if (list.error) throw list.error;
    const rows = list.data ?? [];
    const unread = count.error ? rows.filter((n: any) => !n.leida).length : Number(count.count ?? 0);
    return NextResponse.json({ notificaciones: rows, unread });
  } catch {
    return NextResponse.json({ notificaciones: [], unread: 0 });
  }
}

/** Marca una notificaci├│n (o todas) como le├¡da. */
export async function PATCH(req: Request) {
  const db = serverClient();
  if (!db) return NextResponse.json({ ok: false }, { status: 503 });
  const b = await req.json().catch(() => ({}));
  try {
    let q = db.from("notificaciones").update({ leida: true });
    if (b.all === true) q = q.eq("leida", false);
    else if (b.id) q = q.eq("id", String(b.id));
    else return NextResponse.json({ error: "Falta id o all" }, { status: 400 });
    const { error } = await q;
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "No se pudo marcar" }, { status: 500 });
  }
}
