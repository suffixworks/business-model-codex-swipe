// Builds the sound track from the cues record.mjs saved (sfx.json) and muxes it into reel.mp4.
// All sounds are synthesised here, so there are no audio files to license.
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { retime } from "./timeline.mjs";

const SR = 44100;
const frames = JSON.parse(readFileSync("frames.json")), cues = JSON.parse(readFileSync("sfx.json"));
const t0 = frames[0][1], dur = retime(frames.at(-1)[1]) - t0 + 0.6;
const L = new Float32Array(Math.ceil(dur * SR)), R = new Float32Array(L.length);
let seed = 7; const noise = () => (seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1;

// Soft wooden tick for each line of type that rises; pitch steps up a little per line
function tick(i){
  const n = Math.round(.07 * SR), out = new Float32Array(n), f = 880 * Math.pow(2, Math.min(i, 5) * 2 / 12);
  let lp = 0;
  for (let k = 0; k < n; k++) { const t = k / SR, env = Math.min(1, t / .002) * Math.exp(-t / .016);
    lp += .35 * (noise() - lp);
    out[k] = (Math.sin(2 * Math.PI * f * t) * .8 + Math.sin(2 * Math.PI * f * 2.01 * t) * .15 + lp * .25) * env * .22; }
  return out;
}
// Swipe sounds. Pick one with SWIPE=flick|swish|blip|thump (default blip)
const SWIPES = {
  // Card flicked off a finger: a bright, very short paper snap
  flick(){ const n = Math.round(.09 * SR), out = new Float32Array(n); let hp = 0, prev = 0, lp = 0;
    for (let k = 0; k < n; k++) { const t = k / SR, x = noise(); hp = .9 * (hp + x - prev); prev = x; lp += .5 * (hp - lp);
      out[k] = lp * Math.min(1, t / .001) * Math.exp(-t / .018); } return out; },
  // Soft, low swish: much shorter and darker than a whoosh
  swish(){ const n = Math.round(.2 * SR), out = new Float32Array(n); let lp = 0, lp2 = 0;
    for (let k = 0; k < n; k++) { const p = k / n, x = noise(); lp += .12 * (x - lp); lp2 += .12 * (lp - lp2);
      out[k] = lp2 * Math.sin(Math.PI * Math.pow(p, .7)); } return out; },
  // Two-note wooden blip that drops a step, in the same family as the line ticks
  blip(){ const n = Math.round(.16 * SR), out = new Float32Array(n);
    for (let k = 0; k < n; k++) { const t = k / SR, f = t < .055 ? 784 : 587, t2 = t < .055 ? t : t - .055;
      out[k] = (Math.sin(2 * Math.PI * f * t) + .2 * Math.sin(4 * Math.PI * f * t)) * Math.min(1, t2 / .002) * Math.exp(-t2 / .03); } return out; },
  // Soft low thump, like a card landing on a table
  thump(){ const n = Math.round(.14 * SR), out = new Float32Array(n); let ph = 0;
    for (let k = 0; k < n; k++) { const t = k / SR, f = 70 + 90 * Math.exp(-t / .02); ph += 2 * Math.PI * f / SR;
      out[k] = Math.sin(ph) * Math.min(1, t / .002) * Math.exp(-t / .04); } return out; },
};
const SWIPE = process.env.SWIPE || "blip";
// Bubbly pop for things that spring into place
function pop(){
  const n = Math.round(.16 * SR), out = new Float32Array(n); let ph = 0;
  for (let k = 0; k < n; k++) { const t = k / SR, f = 260 + 900 * (1 - Math.exp(-t / .03)); ph += 2 * Math.PI * f / SR;
    out[k] = Math.sin(ph) * Math.min(1, t / .003) * Math.exp(-t / .045) * .45; }
  return out;
}
// Each sound is levelled to its own peak so the mix balance is set here, not by the synth details
const level = (buf, p) => { let m = 0; for (const x of buf) m = Math.max(m, Math.abs(x)); return buf.map(x => x * p / m); };
function place(buf, at, pan = 0){ const s = Math.round(at * SR), gl = Math.cos((pan + 1) * Math.PI / 4), gr = Math.sin((pan + 1) * Math.PI / 4);
  for (let k = 0; k < buf.length; k++) { const j = s + k; if (j < 0 || j >= L.length) continue; L[j] += buf[k] * gl * 1.41; R[j] += buf[k] * gr * 1.41; } }

for (const [t, type, v] of cues) {
  const at = retime(t) - t0;
  if (type === "line") place(level(tick(v), .32), at);
  if (type === "swipe") place(level(SWIPES[SWIPE](), .4), at + .28, v * .4); // cue leads the fling by 280ms
  if (type === "pop") place(level(pop(), .45), at);
}
let peak = 0; for (let k = 0; k < L.length; k++) peak = Math.max(peak, Math.abs(L[k]), Math.abs(R[k]));
const g = peak > 0 ? .89 / peak : 1, data = Buffer.alloc(L.length * 4);
for (let k = 0; k < L.length; k++) { data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[k] * g)) * 32767), k * 4); data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[k] * g)) * 32767), k * 4 + 2); }
const h = Buffer.alloc(44); h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
writeFileSync("sfx.wav", Buffer.concat([h, data]));
execFileSync("ffmpeg", ["-y", "-v", "error", "-i", "reel.mp4", "-i", "sfx.wav", "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", process.env.OUT || "reel-sfx.mp4"]);
console.log("sfx:", cues.length, "cues");
