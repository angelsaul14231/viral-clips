import { NextResponse } from "next/server";
import { serverClient } from "@/lib/supabase";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

export async function POST(req: Request) {
  const { source_id } = await req.json().catch(() => ({ source_id: "" }));
  if (!source_id) return NextResponse.json({ error: "Falta source_id" }, { status: 400 });
  const db = serverClient();
  if (!db) return NextResponse.json({ ok: true, demo: true });

  const { error } = await db.from("sources").update({ stop_requested: true }).eq("id", source_id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Cerramos el estado en la web al instante, aunque el worker se apague antes de terminar de cerrar:
  // si no, la pantalla sigue mostrando "Grabando" para siempre tras un reinicio.
  const { data: src } = await db.from("sources").select("kind,status").eq("id", source_id).maybeSingle();
  if (src?.kind === "live") {
    const { data: withClips } = await db.from("clips").select("id").eq("source_id", source_id).limit(1);
    await db.from("sources").update({
      status: withClips?.length ? "done" : "stopped",
      error: null,
    }).eq("id", source_id).in("status", ["queued", "downloading", "recording", "transcribing", "analyzing", "clipping"]);
  }
  await db.from("jobs").update({ status: "done", locked_at: null }).eq("source_id", source_id).in("status", ["queued", "running"]);
  return NextResponse.json({ ok: true });
}
