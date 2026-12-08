#!/usr/bin/env node
// Check every internal link and asset in the built site (public/) resolves to a file, the way
// GitHub Pages serves it under the sub-path. Catches links that work in Obsidian but 404 on the site.
//   npm run check:links   (after `npx quartz build`)

import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { BASE, PUBLIC, resolveFile } from "./site-server.mjs"

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) yield* walk(p)
    else if (e.name.endsWith(".html")) yield p
  }
}

// URL path a page is served at (public/a/b.html → /EngineeringVault/a/b).
function pageUrl(file) {
  const rel = path.relative(PUBLIC, file).replace(/\\/g, "/").replace(/(index)?\.html$/, "")
  return `${BASE}/${rel}`
}

const ATTR = /<(a|link|script|img|source|iframe)\b[^>]*?\s(href|src)="([^"]*)"/gi
const broken = new Map()
let pages = 0
let checked = 0
for (const file of walk(PUBLIC)) {
  pages++
  const html = readFileSync(file, "utf8")
  const from = new URL(pageUrl(file), "http://site")
  for (const m of html.matchAll(ATTR)) {
    const raw = m[3].replace(/&amp;/g, "&")
    if (!raw || raw.startsWith("#") || /^(https?:|mailto:|data:|javascript:|tel:|\/\/)/i.test(raw)) continue
    const url = new URL(raw, from)
    if (url.origin !== "http://site") continue
    checked++
    if (!resolveFile(url.pathname)) {
      const key = `${url.pathname}`
      if (!broken.has(key)) broken.set(key, new Set())
      broken.get(key).add(path.relative(PUBLIC, file).replace(/\\/g, "/"))
    }
  }
}

for (const [target, from] of broken) {
  const list = [...from]
  console.log(`BROKEN ${target}  ← ${list.slice(0, 3).join(", ")}${list.length > 3 ? ` (+${list.length - 3})` : ""}`)
}
console.log(`\ncheck-site-links: ${pages} pages, ${checked} links, ${broken.size} broken target(s).`)
process.exit(broken.size ? 1 : 0)
