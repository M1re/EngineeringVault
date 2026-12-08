#!/usr/bin/env node
// Check that the primary sources in every published note's `## References` still resolve.
// Only hard failures count (404/410, DNS, refused, timeout after retry): many sites answer bots with
// 403/429, which says nothing about the link. Writes a Markdown report for the weekly issue.
//   npm run check:refs [-- --report path.md]

import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const VAULT = path.join(ROOT, "Vault")
const SKIP = new Set([".obsidian", ".trash", "attachments", "Templates"])
const HARD = new Set([404, 410])

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) yield* walk(p)
    } else if (e.name.endsWith(".md") && e.name !== "index.md") yield p
  }
}

const refs = new Map() // url -> notes citing it
for (const file of walk(VAULT)) {
  const text = readFileSync(file, "utf8")
  if (!/^publish:\s*true/m.test(text)) continue
  const section = text.split(/^## References\s*$/m)[1]?.split(/^## /m)[0] ?? ""
  for (const m of section.matchAll(/https?:\/\/[^\s<>\]"'`]+/g)) {
    // Keep `)` that belong to the URL (Wikipedia titles), drop one closing a Markdown link.
    let url = m[0].replace(/[.,;:]+$/, "")
    while (url.endsWith(")") && url.split(")").length > url.split("(").length) url = url.slice(0, -1)
    url = url.replace(/[.,;:]+$/, "")
    if (!refs.has(url)) refs.set(url, new Set())
    refs.get(url).add(path.relative(VAULT, file).replace(/\\/g, "/"))
  }
}

async function probe(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        method: "GET",
        redirect: "follow",
        signal: AbortSignal.timeout(20000),
        headers: { "user-agent": "Mozilla/5.0 (link check)", accept: "text/html,*/*" },
      })
      res.body?.cancel()
      return HARD.has(res.status) ? `HTTP ${res.status}` : null
    } catch (e) {
      if (attempt === 1) return e.cause?.code ?? e.name ?? "error"
    }
  }
}

const urls = [...refs.keys()]
const broken = []
const POOL = 8
for (let i = 0; i < urls.length; i += POOL) {
  const batch = urls.slice(i, i + POOL)
  const results = await Promise.all(batch.map(probe))
  batch.forEach((u, j) => results[j] && broken.push({ url: u, why: results[j], notes: [...refs.get(u)] }))
}

const lines = broken.map((b) => `- ${b.url} — ${b.why} — ${b.notes.join(", ")}`)
console.log(lines.join("\n"))
console.log(`\ncheck-references: ${urls.length} URLs, ${broken.length} broken.`)
const reportArg = process.argv.indexOf("--report")
if (reportArg !== -1) {
  writeFileSync(
    process.argv[reportArg + 1],
    broken.length
      ? `Weekly check of \`## References\` found ${broken.length} broken source link(s) (404/410 or unreachable):\n\n${lines.join("\n")}\n\nReplace each with the current primary source, or drop it if the claim no longer needs it.\n`
      : "",
  )
}
process.exit(broken.length ? 1 : 0)
