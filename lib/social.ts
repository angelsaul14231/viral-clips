// Texto que se copia/publica: frase corta con sentido + marca primero.
// Un mismo saneador para la web y el worker evita que el t├¡tulo clickbait o
// #fyp/#viral/#shorts se cuelen al copiar o al guardar el paquete.

export const BRAND_TAGS = ["#lacasadealofoke3", "#casaalofoke"] as const;

const BANNED = /^(fyp|viral|shorts|clips|tiktokshorts)$/i;

/** Quita tags prohibidos, normaliza la almohadilla y no repite (sin distinci├│n de may├║sculas). */
export function safeTags(tags: unknown, max = 8): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of Array.isArray(tags) ? tags : []) {
    const t = String(value ?? "").trim();
    if (!t || t.length > 30) continue;
    const key = t.replace(/^#+/, "").toLowerCase();
    if (!key || BANNED.test(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(t.startsWith("#") ? t : `#${t}`);
  }
  return out.slice(0, max);
}

/** Siempre marca primero; el resto se recorta al tope de la red. */
export function tagsPara(tags: unknown, max = 8): string[] {
  const extra = safeTags(tags, Math.max(0, max - BRAND_TAGS.length));
  const seen = new Set(BRAND_TAGS.map((t) => t.toLowerCase()));
  return [...BRAND_TAGS, ...extra.filter((t) => !seen.has(t.toLowerCase()))].slice(0, max);
}
