// Mirror Vault/attachments -> content/attachments.
//
// Cover images / GIFs are referenced only in the `banner` frontmatter field,
// which Quartz Syncer does NOT treat as an embed — so it never copies them to
// content/. This script mirrors the attachments folder so covers reach the site
// build. It also rewrites the drawings of notes: `](../../attachments/drawings/x.svg)` works in
// Obsidian and any Markdown viewer, but Quartz resolves it above the site root, so the exported
// copy gets the path from the root. Run it before publishing:
//
//   node scripts/sync-banners.mjs
//
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

const REPO = process.cwd()
const src = path.join(REPO, "Vault", "attachments")
const dst = path.join(REPO, "content", "attachments")

if (!existsSync(src)) {
  console.log("Nothing to do: Vault/attachments does not exist.")
  process.exit(0)
}

mkdirSync(dst, { recursive: true })
cpSync(src, dst, { recursive: true })
console.log("Mirrored Vault/attachments -> content/attachments")

const RELATIVE_DRAWING = /\]\((?:\.{1,2}\/)+attachments\/drawings\//g
let fixed = 0
for (const entry of readdirSync(path.join(REPO, "content"), { recursive: true })) {
  if (!entry.endsWith(".md")) continue
  const file = path.join(REPO, "content", entry)
  const text = readFileSync(file, "utf8")
  const next = text.replace(RELATIVE_DRAWING, "](attachments/drawings/")
  if (next !== text) { writeFileSync(file, next); fixed++ }
}
if (fixed) console.log(`Fixed drawing paths in ${fixed} note(s)`)
