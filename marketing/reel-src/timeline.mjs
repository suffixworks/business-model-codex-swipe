// Frame timing for the edit. cuts.json (written by record.mjs) lists [start, end] wall-clock spans to drop,
// such as waiting for the Spotify embed to load. Run directly to write the ffconcat list for encode.sh.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const cuts = existsSync("cuts.json") ? JSON.parse(readFileSync("cuts.json")) : [];
// Wall-clock time -> time on the edited timeline; anything inside a cut lands on the cut point
export function retime(t){
  let gone = 0;
  for (const [a, b] of cuts) { if (t >= b) gone += b - a; else if (t > a) return a - gone; }
  return t - gone;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const f = JSON.parse(readFileSync("frames.json")).filter(([, t]) => !cuts.some(([a, b]) => t > a && t < b)).map(([n, t]) => [n, retime(t)]);
  let out = "ffconcat version 1.0\n";
  for (let i = 0; i < f.length; i++) out += `file ${f[i][0]}\nduration ${(i < f.length - 1 ? f[i + 1][1] - f[i][1] : .5).toFixed(4)}\n`;
  writeFileSync("list.txt", out + `file ${f.at(-1)[0]}\n`);
}
