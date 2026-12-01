// Prueba de exportaci├│n SRT/VTT. Compila primero lib/captions.ts a CAPTIONS_JS:
// npx tsc lib/captions.ts --target ES2020 --module ES2020 --outDir <tmp> --skipLibCheck
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const compiled = process.env.CAPTIONS_JS || path.join(os.tmpdir(), "cf-captions-test", "captions.mjs");
const { parseWords, makeCues, toSrt, toVtt } = await import(pathToFileURL(compiled).href);

const words = [
  { w: "Hola", start: 1.2, end: 1.6, spk: 0 },
  { w: "mundo", start: 1.7, end: 2.2, spk: 0 },
  { w: "┬íS├¡!", start: 3.5, end: 4.0, spk: 0 },
  { w: "Casa", start: 4.1, end: 4.5, spk: 1 },
  { w: "", start: 9, end: 9.5, spk: 0 },
];

assert.equal(parseWords(words).length, 4, "parseWords descarta palabras vac├¡as");
assert.equal(parseWords(JSON.stringify(words)).length, 4, "parseWords acepta JSON en texto");
assert.equal(parseWords("no-es-json").length, 0, "parseWords tolera texto roto");

const cues = makeCues(words);
assert.equal(cues.length, 3, "agrupa por pausa y por hablante");
assert.equal(cues[0].text, "Hola mundo");

const srt = toSrt(words);
assert.match(srt, /^1\n00:00:01,200 --> 00:00:02,200\nHola mundo\n/);
assert.match(srt, /2\n00:00:03,500 --> 00:00:04,000\n┬íS├¡!/);
assert.match(srt, /3\n00:00:04,100 --> 00:00:04,500\nCasa/);

const vtt = toVtt(words);
assert.match(vtt, /^WEBVTT\n/);
assert.match(vtt, /00:00:01\.200 --> 00:00:02\.200\nHola mundo/);
assert.equal(toSrt([]), "", "sin transcripci├│n no genera archivo");

console.log("RESULTADO captions: 10 checks, fail=0");
