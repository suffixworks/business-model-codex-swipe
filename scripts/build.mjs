// Builds everything in public/ that comes from episodes.json and site.config.json:
//   episodes.js, config.js, ep/<n>/index.html (question pages with per-question OG meta), sitemap.xml, robots.txt,
//   og/<n>.png + og/default.png (rendered with local Google Chrome), sw.js, index.html OG URLs.
// Usage: node scripts/build.mjs [--og-all]   (--og-all re-renders every OG image)
import { readFile, writeFile, mkdir, rm, access, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const run = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUB = join(ROOT, "public");
const OG_CACHE = join(ROOT, "scripts/og-cache.json");
const OG_VERSION = 6; // bump when the OG template changes
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const config = JSON.parse(await readFile(join(ROOT, "site.config.json"), "utf8"));
const site = config.siteUrl.replace(/\/+$/, "");
const all = JSON.parse(await readFile(join(ROOT, "episodes.json"), "utf8"));
const eps = all.filter(e => e.id && Array.isArray(e.q) && e.q.length).sort((a, b) => a.n - b.n);
const skipped = all.filter(e => !eps.includes(e));
const articles = {}; // n -> articles/<n>.json, for episodes that have one
for (const e of eps) { const f = join(ROOT, "articles", e.n + ".json"); if (await access(f).then(() => true, () => false)) articles[e.n] = JSON.parse(await readFile(f, "utf8")); }

// types/<slug>.json = one industry page; pages/business-model.json = the main explainer. Both optional.
const types = [];
for (const f of (await readdir(join(ROOT, "types")).catch(() => [])).filter(f => f.endsWith(".json")).sort())
  types.push({ slug: f.slice(0, -5), ...JSON.parse(await readFile(join(ROOT, "types", f), "utf8")) });
const ORDER = ["restaurant", "retail", "healthcare", "food-beverage", "finance", "platform", "manufacturing"];
types.sort((a, b) => ORDER.indexOf(a.slug) - ORDER.indexOf(b.slug));
const typeOf = n => types.find(t => t.compare.some(c => c.n === n));
const pillar = await readFile(join(ROOT, "pages/business-model.json"), "utf8").then(JSON.parse, () => null);

const peersOf = n => {
  const t = typeOf(n); if (!t) return [];
  const ns = t.compare.map(c => c.n), i = ns.indexOf(n);
  return [1, 2, 3].map(k => ns[(i + k) % ns.length]).filter((x, j, a) => x !== n && a.indexOf(x) === j);
};
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const hash = s => createHash("sha1").update(s).digest("hex").slice(0, 10);
const exists = p => access(p).then(() => true, () => false);
const questionText = e => e.q.map(p => p.join(" ")).join(" ");
// JSON-LD block; "<" is escaped so question text can never close the script tag
const ldJson = data => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;
const showUrl = "https://open.spotify.com/show/" + config.showId;
const series = { "@type": "PodcastSeries", name: "Business Model Codex", url: `${site}/` };

// ---------- data + config for the app ----------
await writeFile(join(PUB, "episodes.js"), "window.EP=" + JSON.stringify(eps.map(({ n, id, q, hook, co }) => ({ n, id, q, hook, co, ...(articles[n] && { sum: 1 }), ...(typeOf(n) && { t: typeOf(n).slug }) }))) + ";\n");
await writeFile(join(PUB, "config.js"), "window.CONFIG=" + JSON.stringify({
  ga4: config.ga4 || "",
  showUrl: "https://open.spotify.com/show/" + config.showId,
  types: Object.fromEntries(types.map(t => [t.slug, t.name])),
}) + ";\n");

// ---------- index.html: OG tags need absolute URLs ----------
let index = await readFile(join(PUB, "index.html"), "utf8");
index = index
  .replace(/(<meta property="og:image" content=")[^"]*(")/, `$1${site}/og/default.png$2`)
  .replace(/\n<meta property="og:url"[^\n]*/, "")
  .replace(/(<meta property="og:image" content="[^"]*">)/, `$1\n<meta property="og:url" content="${site}/">`)
  .replace(/\n<link rel="canonical"[^\n]*/, "")
  .replace(/\n<script type="application\/ld\+json">[^\n]*/, "")
  .replace("</head>", () => `<link rel="canonical" href="${site}/">\n${ldJson({
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebSite", name: "Business Model Codex", url: `${site}/`, inLanguage: "th" },
      { ...series, description: index.match(/<meta name="description" content="([^"]*)"/)[1], inLanguage: "th",
        image: `${site}/og/default.png`, sameAs: [showUrl], author: { "@type": "Organization", name: "SUFFIX", url: "https://suffix.works" } },
    ],
  })}\n</head>`);
await writeFile(join(PUB, "index.html"), index);

// ---------- question pages: /ep/<n>/ is a real page (question, hook, company, Spotify player) that search engines can index ----------
await rm(join(PUB, "ep"), { recursive: true, force: true });
const firstLine = e => e.q[0].join(" ");
// Company name without the legal ending, the way people type it into a search box
const shortCo = s => { let p; do { p = s; s = s.replace(/[\s,.]+(inc|corp|corporation|co|ltd|limited)\.?$/i, ""); } while (s !== p); return s; };
// Better-known names for search titles; the card keeps the legal name
const KNOWN_AS = { 3: "DMart (Avenue Supermarts)", 5: "Celsius", 15: "IFF (International Flavors & Fragrances)", 25: "Sanrio", 26: "Black Rifle Coffee (BRC)",
  27: "Sushiro (Food & Life Companies)", 34: "US Foods", 37: "Pro Medicus", 47: "SF Express (SF Holding)", 56: "CATL" };
const searchName = e => KNOWN_AS[e.n] || shortCo(e.co);
// Article from articles/<n>.json. Written to stay true for years: shares instead of yearly figures, the year only in the source note, dates only in JSON-LD. A future ad unit belongs between two sections, never next to the player or the links.
const paras = a => (a || []).map(t => `<p>${esc(t)}</p>`).join("\n");
const cells = (r, tag) => `<tr>${r.map(c => `<${tag}>${esc(c)}</${tag}>`).join("")}</tr>`;
const sectionsHtml = sections => sections.map(s => [`<h2>${esc(s.h)}</h2>`, paras(s.p),
  s.table && `<div class="tbl"><table><thead>${cells(s.table.head, "th")}</thead><tbody>${s.table.rows.map(r => cells(r, "td")).join("")}</tbody></table></div>`,
  s.list && `<ul>${s.list.map(t => `<li>${esc(t)}</li>`).join("")}</ul>`, paras(s.after)].filter(Boolean).join("\n")).join("\n");
const articleHtml = (e, a) => `<article class="story">
<h1>${esc(a.title)}</h1>
<p class="by">โดย <a href="https://suffix.works" target="_blank" rel="noopener">SUFFIX</a></p>
<p class="lead">${esc(a.lead)}</p>
${sectionsHtml(a.sections)}
${a.sources?.length ? `<p class="src">ที่มา: ${a.sources.map(s => `<a href="${esc(s.u)}" target="_blank" rel="noopener">${esc(s.t)}</a>`).join(", ")}${a.noEpisodeSource ? "" : ` และ Business Model Codex EP.${e.n}`}${a.sourceNote ? `<br>${esc(a.sourceNote)}` : ""}</p>` : ""}
</article>
${a.related?.length ? `<nav class="rel" aria-label="โมเดลธุรกิจที่เกี่ยวข้อง"><h2>โมเดลธุรกิจที่เกี่ยวข้อง</h2>${a.related.map(n => eps.find(x => x.n === n)).filter(Boolean).map(x => `<a href="../${x.n}/"><b>${esc(searchName(x))}</b><span>${esc(x.hook)}</span></a>`).join("")}</nav>` : ""}`;
for (const [i, e] of eps.entries()) {
  const url = `${site}/ep/${e.n}/`, title = questionText(e), desc = `EP.${e.n} ${e.co} · ${e.hook}`;
  const prev = eps[i - 1], next = eps[i + 1], art = articles[e.n];
  // Search results get the company and its business model; the question stays as the share title
  const seoTitle = art?.title || `โมเดลธุรกิจ ${searchName(e)}: ${e.hook}`;
  const seoDesc = art?.description || `${e.hook} ฟังการวิเคราะห์โมเดลธุรกิจของ ${searchName(e)} ใน Business Model Codex EP.${e.n}`;
  const swipe = '<a class="btn main" href="../../">ปัดคำถามอื่น</a>';
  const html = `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="max-image-preview:large">
<title>${esc(seoTitle)}</title>
<meta name="description" content="${esc(seoDesc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Business Model Codex">
<meta property="og:locale" content="th_TH">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${site}/og/${e.n}.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(title)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#1c100b">
<link rel="icon" href="../../favicon.ico" sizes="any">
<link rel="apple-touch-icon" href="../../icons/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Anuphan:wght@400;500;600&display=swap">
<link rel="stylesheet" href="../../ep.css">
${ldJson({
  "@context": "https://schema.org", "@type": "PodcastEpisode", url, name: title, episodeNumber: e.n,
  description: e.hook, inLanguage: "th", image: `${site}/og/${e.n}.png`, sameAs: [`https://open.spotify.com/episode/${e.id}`],
  about: { "@type": "Organization", name: e.co }, partOfSeries: series,
})}${art ? "\n" + ldJson({ "@context": "https://schema.org", "@graph": [
  { "@type": "Article", headline: art.title, description: art.description, url, mainEntityOfPage: url, inLanguage: "th",
    image: `${site}/og/${e.n}.png`, datePublished: art.published, dateModified: art.updated,
    author: { "@type": "Organization", name: "SUFFIX", url: "https://suffix.works" }, publisher: { "@type": "Organization", name: "SUFFIX", url: "https://suffix.works" },
    about: { "@type": "Organization", name: e.co } },
  { "@type": "BreadcrumbList", itemListElement: [
    { "@type": "ListItem", position: 1, name: "Business Model Codex", item: `${site}/` },
    { "@type": "ListItem", position: 2, name: "สารบัญ", item: `${site}/ep/` },
    { "@type": "ListItem", position: 3, name: `EP.${e.n} ${searchName(e)}`, item: url } ] },
] }) : ""}
</head>
<body>
<div class="page">
<header class="top"><a href="../../" aria-label="Business Model Codex"><img class="logo" src="../../img/wordmark.svg" alt="business model codex" width="1109" height="76"></a></header>
<nav class="crumb" aria-label="เส้นทาง"><a href="../../">หน้าแรก</a><span aria-hidden="true">›</span><a href="../">สารบัญ</a><span aria-hidden="true">›</span><span>EP.${e.n} ${esc(searchName(e))}</span></nav>
<main>
${art ? "" : `<h1 class="name">โมเดลธุรกิจ ${esc(searchName(e))}</h1>\n`}
<${art ? "section" : "article"} class="card">
<div class="ep">EP.${e.n}</div>
<p class="q">${e.q.map(p => `<span class="p">${p.map(l => `<span class="ln">${esc(l)}</span>`).join("")}</span>`).join("")}</p>
<div class="foot"><p>${esc(e.hook)}</p><b>${esc(e.co)}</b></div>
</${art ? "section" : "article"}>
<iframe class="player" title="ฟัง EP.${e.n} บน Spotify" src="https://open.spotify.com/embed/episode/${e.id}?theme=0" height="152" loading="lazy" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"></iframe>
<div class="btns${art ? " pair" : ""}">
${art ? "" : swipe + "\n"}<a class="btn ghost" href="https://open.spotify.com/episode/${e.id}" target="_blank" rel="noopener">เปิดในแอป Spotify</a>
<button class="btn ghost" id="share" type="button">แชร์คำถามนี้</button>
</div>
${typeOf(e.n) ? `<a class="more" href="../../type/${typeOf(e.n).slug}/">ดูโมเดลธุรกิจ${esc(typeOf(e.n).name)}ทั้งหมด →</a>
` : ""}${art ? `${articleHtml(e, art)}
${swipe}
` : ""}${!art && peersOf(e.n).length ? `<nav class="rel" aria-label="บริษัทในกลุ่มเดียวกัน"><h2>โมเดลธุรกิจ${esc(typeOf(e.n).name)}อื่นๆ</h2>${peersOf(e.n).map(n => eps.find(x => x.n === n)).filter(Boolean).map(x => `<a href="../${x.n}/"><b>${esc(searchName(x))}</b><span>${esc(x.hook)}</span></a>`).join("")}</nav>
` : ""}<nav class="pn" aria-label="คำถามอื่น">${prev ? `<a class="prev" href="../${prev.n}/"><small>← EP.${prev.n}</small><span>${esc(firstLine(prev))}</span></a>` : "<span></span>"}${next ? `<a class="next" href="../${next.n}/"><small>EP.${next.n} →</small><span>${esc(firstLine(next))}</span></a>` : ""}</nav>
</main>
<footer class="credit"><a class="toc" href="../../privacy/">นโยบายความเป็นส่วนตัว</a> · Made by <a href="https://suffix.works" target="_blank" rel="noopener"><img src="../../img/suffix.svg" alt="SUFFIX" width="320" height="63"></a></footer>
</div>
<script>
document.getElementById("share").onclick = async function(){
  var url = location.href.split("#")[0], b = this;
  try {
    if (navigator.share) { await navigator.share({ title: document.title, url: url }); return; }
    await navigator.clipboard.writeText(url); b.textContent = "คัดลอกลิงก์แล้ว"; setTimeout(function(){ b.textContent = "แชร์คำถามนี้"; }, 1800);
  } catch (err) { if (err && err.name !== "AbortError") prompt("คัดลอกลิงก์นี้", url); }
};
</script>
<script src="../../config.js"></script>
<script src="../../consent.js"></script>
</body>
</html>
`;
  await mkdir(join(PUB, "ep", String(e.n)), { recursive: true });
  await writeFile(join(PUB, "ep", String(e.n), "index.html"), html);
}

// ---------- /type/, /type/<slug>/ and /business-model/ ----------
// base is the relative path back to the site root
const pageShell = ({ path, title, desc, base, crumbs, ld, body }) => `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="max-image-preview:large">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${site}/${path}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Business Model Codex">
<meta property="og:locale" content="th_TH">
<meta property="og:url" content="${site}/${path}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${site}/og/default.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#1c100b">
<link rel="icon" href="${base}favicon.ico" sizes="any">
<link rel="apple-touch-icon" href="${base}icons/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Anuphan:wght@400;500;600&display=swap">
<link rel="stylesheet" href="${base}ep.css">
${ldJson({ "@context": "https://schema.org", "@graph": [ld, { "@type": "BreadcrumbList", itemListElement: [["หน้าแรก", ""], ...crumbs].map(([name, p], i) => ({ "@type": "ListItem", position: i + 1, name, item: `${site}/${p}` })) }] })}
</head>
<body>
<div class="page">
<header class="top"><a href="${base}" aria-label="Business Model Codex"><img class="logo" src="${base}img/wordmark.svg" alt="business model codex" width="1109" height="76"></a></header>
<nav class="crumb" aria-label="เส้นทาง"><a href="${base}">หน้าแรก</a>${crumbs.map(([name, p], i) => `<span aria-hidden="true">›</span>${i < crumbs.length - 1 ? `<a href="${base}${p}">${esc(name)}</a>` : `<span>${esc(name)}</span>`}`).join("")}</nav>
<main>
${body}
<a class="btn main" href="${base}">ปัดการ์ดคำถาม</a>
</main>
<footer class="credit"><a class="toc" href="${base}privacy/">นโยบายความเป็นส่วนตัว</a> · Made by <a href="https://suffix.works" target="_blank" rel="noopener"><img src="${base}img/suffix.svg" alt="SUFFIX" width="320" height="63"></a></footer>
</div>
<script src="${base}config.js"></script>
<script src="${base}consent.js"></script>
</body>
</html>
`;
const writePage = async (path, opts) => { await mkdir(join(PUB, path), { recursive: true }); await writeFile(join(PUB, path, "index.html"), pageShell({ path, ...opts })); };
const typeLinks = base => `<nav class="rel all" aria-label="ประเภทธุรกิจ">${types.map(t => `<a href="${base}${t.slug}/"><b>โมเดลธุรกิจ${esc(t.name)}</b><span>${esc(t.description)}</span></a>`).join("\n")}</nav>`;

await rm(join(PUB, "type"), { recursive: true, force: true });
await rm(join(PUB, "business-model"), { recursive: true, force: true });
if (types.length) {
  const title = "โมเดลธุรกิจแยกตามประเภทธุรกิจ", desc = "เลือกประเภทธุรกิจที่สนใจ แล้วดูว่าบริษัทจริงในกลุ่มนั้นหาเงินจากอะไร และได้เปรียบตรงไหน";
  await writePage("type/", { title, desc, base: "../", crumbs: [["ประเภทธุรกิจ", "type/"]],
    ld: { "@type": "CollectionPage", url: `${site}/type/`, name: title, description: desc, inLanguage: "th" },
    body: `<h1 class="name">${esc(title)}</h1>\n<p class="intro">${esc(desc)}</p>\n${pillar ? '<a class="more" href="../business-model/">Business Model คืออะไร →</a>\n' : ""}${typeLinks("")}` });
}
for (const t of types) {
  const rows = t.compare.map(c => ({ ...c, e: eps.find(e => e.n === c.n) })).filter(c => c.e);
  await writePage(`type/${t.slug}/`, { title: t.title, desc: t.description, base: "../../", crumbs: [["ประเภทธุรกิจ", "type/"], [t.name, `type/${t.slug}/`]],
    ld: { "@type": "CollectionPage", url: `${site}/type/${t.slug}/`, name: t.title, description: t.description, inLanguage: "th",
      mainEntity: { "@type": "ItemList", itemListElement: rows.map((c, i) => ({ "@type": "ListItem", position: i + 1, name: searchName(c.e), url: `${site}/ep/${c.n}/` })) } },
    body: `<article class="story">
<h1>${esc(t.title)}</h1>
<p class="lead">${esc(t.lead)}</p>
${sectionsHtml(t.sections)}
<h2>เทียบโมเดลธุรกิจ${esc(t.name)}จากบริษัทจริง</h2>
<div class="cmp">${rows.map(c => `<section><h3><a href="../../ep/${c.n}/">${esc(searchName(c.e))} <small>EP.${c.n}</small></a></h3><dl><dt>ใครจ่าย</dt><dd>${esc(c.payer)}</dd><dt>จ่ายค่าอะไร</dt><dd>${esc(c.pays)}</dd><dt>ได้เปรียบตรงไหน</dt><dd>${esc(c.edge)}</dd></dl></section>`).join("\n")}</div>
<a class="btn ghost" href="../../?type=${t.slug}">ปัดเฉพาะคำถามกลุ่มนี้</a>
<h2>คำถามที่ควรถามธุรกิจของคุณ</h2>
<ul>${t.questions.map(q => `<li>${esc(q)}</li>`).join("")}</ul>
</article>${pillar ? '\n<a class="more" href="../../business-model/">Business Model คืออะไร →</a>' : ""}` });
}
if (pillar) {
  await writePage("business-model/", { title: pillar.title, desc: pillar.description, base: "../", crumbs: [["Business Model คืออะไร", "business-model/"]],
    ld: { "@type": "Article", headline: pillar.title, description: pillar.description, url: `${site}/business-model/`, inLanguage: "th", image: `${site}/og/default.png`,
      author: { "@type": "Organization", name: "SUFFIX", url: "https://suffix.works" } },
    // "EP.12" written in the text becomes a link to that episode
    body: `<article class="story">
<h1>${esc(pillar.title)}</h1>
<p class="lead">${esc(pillar.lead)}</p>
${sectionsHtml(pillar.sections).replace(/EP\.(\d+)/g, (m, n) => eps.some(e => e.n === +n) ? `<a href="../ep/${n}/">${m}</a>` : m)}
</article>${types.length ? `\n<nav class="rel"><h2>ดูตามประเภทธุรกิจ</h2></nav>\n${typeLinks("../type/")}` : ""}` });
}
// ---------- /privacy/ ----------
const privacy = JSON.parse(await readFile(join(ROOT, "pages/privacy.json"), "utf8"));
// URLs written in the text become links
const linkUrls = h => h.replace(/https:\/\/[^\s<]+/g, u => `<a href="${u}" target="_blank" rel="noopener">${u.replace("https://", "")}</a>`);
await writePage("privacy/", { title: privacy.title, desc: privacy.description, base: "../", crumbs: [["นโยบายความเป็นส่วนตัว", "privacy/"]],
  ld: { "@type": "WebPage", url: `${site}/privacy/`, name: privacy.title, description: privacy.description, inLanguage: "th" },
  body: `<article class="story">
<h1>${esc(privacy.h1)}</h1>
<p class="by">อัปเดต ${esc(privacy.updated)}</p>
<p class="lead">${esc(privacy.lead)}</p>
${linkUrls(sectionsHtml(privacy.sections))}
<button class="btn ghost" type="button" data-ck-reset>เปลี่ยนการตั้งค่าคุกกี้</button>
</article>` });

const extraPaths = ["privacy/", ...(pillar ? ["business-model/"] : []), ...(types.length ? ["type/", ...types.map(t => `type/${t.slug}/`)] : [])];

// ---------- /ep/ : every episode as a plain HTML link, so search engines can walk from the home page to each one ----------
const listTitle = "สารบัญโมเดลธุรกิจ: ตัวอย่างจากบริษัทจริงทุกตอน";
const listDesc = "รวมโมเดลธุรกิจของบริษัทในตลาดหลักทรัพย์ต่างประเทศจาก Business Model Codex เลือกบริษัทที่สนใจ แล้วอ่านหรือฟังต่อได้";
await writeFile(join(PUB, "ep", "index.html"), `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="max-image-preview:large">
<title>${esc(listTitle)}</title>
<meta name="description" content="${esc(listDesc)}">
<link rel="canonical" href="${site}/ep/">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Business Model Codex">
<meta property="og:locale" content="th_TH">
<meta property="og:url" content="${site}/ep/">
<meta property="og:title" content="${esc(listTitle)}">
<meta property="og:description" content="${esc(listDesc)}">
<meta property="og:image" content="${site}/og/default.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#1c100b">
<link rel="icon" href="../favicon.ico" sizes="any">
<link rel="apple-touch-icon" href="../icons/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Anuphan:wght@400;500;600&display=swap">
<link rel="stylesheet" href="../ep.css">
${ldJson({ "@context": "https://schema.org", "@type": "CollectionPage", url: `${site}/ep/`, name: listTitle, description: listDesc, inLanguage: "th",
  mainEntity: { "@type": "ItemList", itemListElement: eps.map((e, i) => ({ "@type": "ListItem", position: i + 1, name: `โมเดลธุรกิจ ${searchName(e)}`, url: `${site}/ep/${e.n}/` })) } })}
</head>
<body>
<div class="page">
<header class="top"><a href="../" aria-label="Business Model Codex"><img class="logo" src="../img/wordmark.svg" alt="business model codex" width="1109" height="76"></a></header>
<nav class="crumb" aria-label="เส้นทาง"><a href="../">หน้าแรก</a><span aria-hidden="true">›</span><span>สารบัญ</span></nav>
<main>
<h1 class="name">สารบัญโมเดลธุรกิจ</h1>
<p class="intro">${esc(listDesc)}</p>
${types.length ? `<a class="more" href="../type/">ดูแยกตามประเภทธุรกิจ →</a>\n` : ""}${pillar ? `<a class="more" href="../business-model/">Business Model คืออะไร →</a>\n` : ""}<nav class="rel all" aria-label="ทุกตอน">${eps.map(e => `<a href="${e.n}/"><b>โมเดลธุรกิจ ${esc(searchName(e))}</b><span>EP.${e.n} · ${esc(e.hook)}</span></a>`).join("\n")}</nav>
<a class="btn main" href="../">ปัดการ์ดคำถาม</a>
</main>
<footer class="credit"><a class="toc" href="../privacy/">นโยบายความเป็นส่วนตัว</a> · Made by <a href="https://suffix.works" target="_blank" rel="noopener"><img src="../img/suffix.svg" alt="SUFFIX" width="320" height="63"></a></footer>
</div>
<script src="../config.js"></script>
<script src="../consent.js"></script>
</body>
</html>
`);

// ---------- sitemap.xml + robots.txt ----------
await writeFile(join(PUB, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${site}/</loc></url>
<url><loc>${site}/ep/</loc></url>
${extraPaths.map(p => `<url><loc>${site}/${p}</loc></url>\n`).join("")}${eps.map(e => `<url><loc>${site}/ep/${e.n}/</loc>${articles[e.n] ? `<lastmod>${articles[e.n].updated}</lastmod>` : ""}</url>`).join("\n")}
</urlset>
`);
await writeFile(join(PUB, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${site}/sitemap.xml\n`);

// ---------- OG images ----------
const fontUrl = pathToFileURL(join(ROOT, "scripts/assets/Anuphan.ttf")).href;
const markUrl = pathToFileURL(join(PUB, "img/wordmark.svg")).href;
const suffixUrl = pathToFileURL(join(PUB, "img/suffix.svg")).href;
const ogPage = body => `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:Anuphan;src:url("${fontUrl}");font-weight:100 900}
*{box-sizing:border-box}html,body{margin:0;width:1200px;height:630px;overflow:hidden}
body{background:#dd492f;color:#fff;font-family:Anuphan,sans-serif;padding:52px 72px 48px;display:flex;flex-direction:column}
.top{display:flex;justify-content:space-between;align-items:center}
.top img{height:30px}.top span{font-size:26px;font-weight:600;letter-spacing:.06em;opacity:.9}
.q{flex:1;min-height:0;display:flex;flex-direction:column;justify-content:safe center;gap:22px;text-align:center;padding:36px 0 30px}
.q p{margin:0;font-weight:500;line-height:1.38}.q span{display:block;white-space:nowrap}
.foot{display:flex;justify-content:space-between;align-items:baseline;gap:24px;border-top:2px solid rgba(255,255,255,.35);padding-top:20px;font-size:24px}
.foot b{font-weight:600}.foot .by{display:flex;align-items:center;gap:10px}.foot .by img{height:22px}.foot small{font-size:22px;opacity:.85;white-space:nowrap}
.hero{flex:1;display:flex;flex-direction:column;justify-content:center;gap:40px}.hero img{width:100%}
.hero p{margin:0;font-size:40px;font-weight:500;line-height:1.5;white-space:nowrap;text-align:center}
</style></head><body>${body}<script>
document.fonts.ready.then(()=>{const q=document.querySelector(".q");if(q){let s=52;q.style.fontSize=s+"px";
while((q.scrollHeight>q.clientHeight||q.scrollWidth>q.clientWidth)&&s>26){s--;q.style.fontSize=s+"px"}}document.title="ready"});
</script></body></html>`;

const ogFor = e => ogPage(`<div class="top"><img src="${markUrl}"><span>EP.${e.n}</span></div>
<div class="q">${e.q.map(p => `<p>${p.map(l => `<span>${esc(l)}</span>`).join("")}</p>`).join("")}</div>
<div class="foot"><b>${esc(e.co)}</b><small>ฟังคำตอบใน Business Model Codex</small></div>`);
const ogDefault = ogPage(`<div class="hero"><img src="${markUrl}">
<p>คำถามธุรกิจสำหรับผู้ประกอบการและคนที่กำลังสร้างธุรกิจใหม่<br>พร้อม use case จากบริษัทในตลาดหลักทรัพย์ต่างประเทศ</p></div>
<div class="foot"><b class="by">by <img src="${suffixUrl}" alt="SUFFIX"></b><small>ฟังทุกตอนบน Spotify</small></div>`);

const cache = (await exists(OG_CACHE)) ? JSON.parse(await readFile(OG_CACHE, "utf8")) : {};
const force = process.argv.includes("--og-all");
const jobs = [];
const want = (name, html) => {
  const key = hash(OG_VERSION + html.replace(/file:\/\/[^"]*/g, ""));
  jobs.push({ name, html, key });
};
want("default", ogDefault);
for (const e of eps) want(String(e.n), ogFor(e));

await mkdir(join(PUB, "og"), { recursive: true });
const todo = [];
for (const j of jobs) if (force || cache[j.name] !== j.key || !(await exists(join(PUB, "og", j.name + ".png")))) todo.push(j);

if (todo.length) {
  if (!(await exists(CHROME))) {
    console.warn(`! ${todo.length} OG images need rendering but Google Chrome was not found (set CHROME_PATH). Skipping.`);
  } else {
    const tmp = join(tmpdir(), "bmc-og-" + process.pid);
    await mkdir(tmp, { recursive: true });
    const render = async j => {
      const src = join(tmp, j.name + ".html");
      await writeFile(src, j.html);
      await run(CHROME, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
        "--no-first-run", "--no-default-browser-check", "--allow-file-access-from-files",
        `--user-data-dir=${join(tmp, "profile-" + j.name)}`, "--window-size=1200,630", "--virtual-time-budget=4000",
        `--screenshot=${join(PUB, "og", j.name + ".png")}`, pathToFileURL(src).href], { timeout: 60000 });
      cache[j.name] = j.key;
    };
    const queue = todo.slice();
    await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await render(queue.shift()); }));
    await rm(tmp, { recursive: true, force: true });
    await writeFile(OG_CACHE, JSON.stringify(cache, null, 1) + "\n");
  }
}
// drop images for episodes that are gone
for (const name of Object.keys(cache)) if (!jobs.some(j => j.name === name)) { delete cache[name]; await rm(join(PUB, "og", name + ".png"), { force: true }); }

// ---------- service worker: cache name follows the app files, so a deploy refreshes clients ----------
const shell = ["index.html", "app.js", "app.css", "episodes.js", "config.js", "consent.js", "img/wordmark.svg", "img/suffix.svg", "manifest.webmanifest"];
let sig = "";
for (const f of shell) sig += await readFile(join(PUB, f), "utf8").catch(() => "");
const sw = (await readFile(join(ROOT, "scripts/sw.template.js"), "utf8"))
  .replace("__VERSION__", hash(sig))
  .replace("__SHELL__", JSON.stringify(["./", ...shell.filter(f => f !== "index.html"), "icons/icon-192.png"]));
await writeFile(join(PUB, "sw.js"), sw);

console.log(`built ${eps.length} episodes, ${todo.length} OG image(s) rendered, site ${site}`);
if (skipped.length) console.log(`skipped (no question yet): ${skipped.map(e => "EP." + e.n).join(", ")}`);
