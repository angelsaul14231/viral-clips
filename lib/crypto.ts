import crypto from "crypto";

// ENCRYPTION_KEY debe ser un string hex de 64 caracteres (32 bytes).
// Generar con: openssl rand -hex 32
function getKey(): Buffer {
  const raw = (process.env.ENCRYPTION_KEY || "").trim();
  if (!raw) {
    throw new Error("Falta ENCRYPTION_KEY en Vercel. Pon una clave larga (ideal: 64 caracteres hex).");
  }
  // Formato recomendado: 64 caracteres hex = 32 bytes exactos.
  if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, "hex");
  // Compatibilidad con claves viejas/cortas que ya estén puestas en Vercel:
  // derivamos 32 bytes con SHA-256 en vez de romper el guardado de cuentas.
  return crypto.createHash("sha256").update(raw, "utf8").digest();
}

export function encriptar(texto: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getKey(), iv);
  const encriptado = Buffer.concat([cipher.update(texto, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  // formato: iv:authTag:ciphertext (todo en base64)
  return [iv.toString("base64"), authTag.toString("base64"), encriptado.toString("base64")].join(":");
}

export function desencriptar(payload: string): string {
  const [ivB64, authTagB64, dataB64] = payload.split(":");
  const iv = Buffer.from(ivB64, "base64");
  const authTag = Buffer.from(authTagB64, "base64");
  const data = Buffer.from(dataB64, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", getKey(), iv);
  decipher.setAuthTag(authTag);
  const descifrado = Buffer.concat([decipher.update(data), decipher.final()]);
  return descifrado.toString("utf8");
}

