/** Exportaci├│n de subt├¡tulos desde las palabras con timestamps que guarda el worker. 100% client-side. */
export type CaptionWord = { w: string; start: number; end: number; spk: number };
export type Cue = { start: number; end: number; text: string };

export function parseWords(captions: unknown): CaptionWord[] {
  let raw: unknown = captions;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((w) => !!w && typeof w === "object")
    .map((w) => ({
      w: String(w.w ?? ""),
      start: Number(w.start ?? 0),
      end: Number(w.end ?? Number(w.start ?? 0) + 0.5),
      spk: Number(w.spk ?? 0),
    }))
    .filter((w) => w.w.trim() && Number.isFinite(w.start));
}

/** Agrupa palabras en frases cortas: m├íximo `maxChars`, o corte cuando hay pausa. */
export function makeCues(words: CaptionWord[], maxChars = 42, gap = 0.75): Cue[] {
  const out: Cue[] = [];
  let cur: CaptionWord[] = [];
  const flush = () => {
    if (!cur.length) return;
    const text = cur.map((w) => w.w).join(" ").replace(/\s+/g, " ").trim();
    const s = Number(cur[0].start ?? 0);
    const e = Number(cur[cur.length - 1].end ?? s);
    if (text) out.push({ start: s, end: Math.max(e, s + 0.4), text });
    cur = [];
  };
  for (const w of words) {
    const next = cur.concat(w);
    const len = next.map((x) => x.w).join(" ").length;
    const pause = cur.length && w.start - cur[cur.length - 1].end > gap;
    const speaker = cur.length && w.spk !== cur[cur.length - 1].spk;
    if (len > maxChars || pause || speaker) { flush(); }
    cur.push(w);
  }
  flush();
  return out;
}

const ts = (sec: number, sep: "," | ".") => {
  const s = Math.max(0, Number(sec) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000) % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}${sep}${String(ms).padStart(3, "0")}`;
};

export function toSrt(captions: unknown): string {
  return makeCues(parseWords(captions)).map((c, i) =>
    `${i + 1}\n${ts(c.start, ",")} --> ${ts(c.end, ",")}\n${c.text}\n`).join("\n").trim();
}

export function toVtt(captions: unknown): string {
  const body = makeCues(parseWords(captions)).map((c) =>
    `${ts(c.start, ".")} --> ${ts(c.end, ".")}\n${c.text}\n`).join("\n").trim();
  return `WEBVTT\n\n${body}`.trimEnd() + "\n";
}

export function downloadCaptions(captions: unknown, name: string, format: "srt" | "vtt") {
  const text = format === "srt" ? toSrt(captions) : toVtt(captions);
  if (!text) return false;
  const blob = new Blob([text], { type: format === "srt" ? "application/x-subrip" : "text/vtt" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name.replace(/[^\w\-]+/g, "_").slice(0, 60)}.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return true;
}
