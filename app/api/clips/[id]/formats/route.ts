import { NextResponse } from "next/server";
import { serverClient } from "@/lib/supabase";
import { signClipPaths } from "@/lib/storage";
import { insertJob } from "@/lib/jobs";

export const dynamic = "force-dynamic";

type Fmt = { path?: string; label?: string; size_bytes?: number; updated_at?: string; url?: string | null; downloadUrl?: string | null };

/** Formatos alternos ya generados, con URLs firmadas (si la migraci├│n 0025 no corri├│, devuelve {}). */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const db = serverClient();
  if (!db) return NextResponse.json({ formats: {} });
  const { data: clip, error } = await db.from("clips").select("formats").eq("id", params.id).maybeSingle();
  if (error) return NextResponse.json({ formats: {} });
  const formats = (clip?.formats && typeof clip.formats === "object" ? clip.formats : {}) as Record<string, Fmt>;
  const paths = Object.values(formats).map((f) => f.path).filter((p): p is string => !!p);
  if (!paths.length) return NextResponse.json({ formats });
  const [view, download] = await Promise.all([
    signClipPaths(paths, 3600, false, db),
    signClipPaths(paths, 3600, true, db),
  ]);
  const v = new Map(view.map((x) => [x.path, x.signedUrl]));
  const d = new Map(download.map((x) => [x.path, x.signedUrl]));
  const out: Record<string, Fmt> = {};
  for (const [kind, f] of Object.entries(formats)) {
    out[kind] = { ...f, url: f.path ? v.get(f.path) ?? null : null, downloadUrl: f.path ? d.get(f.path) ?? null : null };
  }
  return NextResponse.json({ formats: out });
}

/** Pide al worker un formato 1:1 o 16:9. El vertical original nunca se toca. */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const db = serverClient();
  if (!db) return NextResponse.json({ error: "Supabase no est├í conectado" }, { status: 503 });
  const b = await req.json().catch(() => ({}));
  if (b.format !== "square" && b.format !== "wide")
    return NextResponse.json({ error: "Formato no v├ílido (usa square o wide)" }, { status: 400 });

  const { data: clip } = await db.from("clips").select("id,source_id,storage_path").eq("id", params.id).maybeSingle();
  if (!clip) return NextResponse.json({ error: "Clip no encontrado" }, { status: 404 });
  if (!clip.storage_path) return NextResponse.json({ error: "Este clip a├║n no tiene archivo" }, { status: 409 });

  const { data: busy } = await db.from("jobs").select("id").eq("type", "format")
    .in("status", ["queued", "running"]).contains("payload", { clip_id: params.id, format: b.format }).limit(1);
  if (busy?.length) return NextResponse.json({ ok: true, yaEnCola: true });

  const { error } = await insertJob(db, { source_id: clip.source_id, payload: { clip_id: params.id, format: b.format } }, "format");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
