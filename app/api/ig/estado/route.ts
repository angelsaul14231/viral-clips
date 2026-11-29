import { NextResponse } from "next/server";
import { cuentaIgActiva } from "@/lib/igServer";

export const dynamic = "force-dynamic";

/** Estado de la cuenta IG conectada. Nunca devuelve tokens. */
export async function GET() {
  const { cuenta, error } = await cuentaIgActiva();
  if (!cuenta) return NextResponse.json({ conectada: false, error: error || "Sin cuenta conectada" });
  return NextResponse.json({
    conectada: true,
    username: cuenta.username,
    accountType: cuenta.accountType || null,
    igId: cuenta.igId,
  });
}
