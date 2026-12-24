#!/usr/bin/env node
// Mechanical steps of the /note workflow (.claude/commands/note.md), so no agent does them by hand.
//
//   node scripts/note.mjs prep   "Vault/.../Title.md"   archive old work files, make draft.md and scope.md
//   node scripts/note.mjs check  "<draft.md>"           validator plus the shape of the note standard
//   node scripts/note.mjs draw   .notes-work/<slug>/draft.md       render every drawing*.svg of the note to .png, to look at it
//   node scripts/note.mjs finish "Vault/.../Title.md"   copy the checked draft into the vault, record the receipt
//
// Drafts live in .notes-work/<slug>/ (gitignored), so an unfinished text never reaches the vault or the site.
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const MIN_WORDS = 300, MAX_WORDS = 1000, MAX_WORDS_ARCHITECTURE = 1400, MAX_CODE = 5, MIN_SECTIONS = 3, MAX_SECTIONS = 7
const read = (f) => readFileSync(f, "utf8").replace(/\r\n/g, "\n")
const die = (m) => { console.error(m); process.exit(1) }
const node = (...args) => spawnSync(process.execPath, args, { cwd: ROOT, stdio: "inherit" }).status === 0

const [cmd, arg] = process.argv.slice(2)
if (!["prep", "check", "draw", "finish"].includes(cmd) || !arg) die("Usage: note.mjs prep|check|draw|finish <file.md>")
const file = path.resolve(ROOT, arg)
const title = path.basename(file, ".md")
const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
const work = path.join(ROOT, ".notes-work", slug)
const draft = path.join(work, "draft.md")

function prep() {
  if (!existsSync(file)) die(`No such note: ${arg}. Create an empty stub in the right topic folder first.`)
  mkdirSync(work, { recursive: true })
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12)
  const archive = path.join(work, "_old-unread", stamp)
  mkdirSync(archive, { recursive: true })
  for (const f of readdirSync(work)) if (f !== "_old-unread" && f !== "traps.md") renameSync(path.join(work, f), path.join(archive, f))
  copyFileSync(file, path.join(archive, path.basename(file)))

  // Skeleton: the template with the frontmatter values the old file already had.
  const old = /^---\n([\s\S]*?)\n---\n/.exec(read(file))?.[1] ?? ""
  let text = read(path.join(ROOT, "Vault/Templates/Concept Note.md")).split("\n").slice(1).join("\n")
  text = text.replace("{{title}}", title).replace(/\{\{date:[^}]*\}\}/, new Date().toISOString().slice(0, 10))
  for (const key of ["title", "tags", "publish", "order", "created"]) {
    const line = new RegExp(`^${key}:.*$`, "m")
    const kept = line.exec(old)
    if (kept) text = text.replace(line, () => kept[0])
  }
  const aliases = /^aliases:.*(?:\n[ \t]+-.*)*/m.exec(old)
  if (aliases) text = text.replace(/^(title:.*)$/m, (m) => `${m}\n${aliases[0]}`)
  writeFileSync(draft, text.replace(/^status:.*$/m, "status: in-progress"))

  // Scope: the topic block around this note's line, then the queue lines addressed to it.
  const map = read(path.join(ROOT, "docs/topic-map.md")).split("\n")
  const esc = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const own = map.findIndex((l) => new RegExp(`^\\s*- \\**${esc}\\**(?: \\(| —)`).test(l))
  if (own < 0) die(`"${title}" has no line in docs/topic-map.md`)
  const starts = (l) => /^#{2,3} /.test(l) || /^- \*\*/.test(l)
  let from = own, to = own + 1
  while (from > 0 && !starts(map[from])) from--
  while (to < map.length && !starts(map[to])) to++
  const block = map.slice(from, to).filter((l) => l.trim())
  const at = block.indexOf(map[own])
  block[at] = block[at].replace("- ", "- THIS NOTE: ")
  const queue = map.filter((l) => l.startsWith(`- ${title} ←`))
  // Titles of every other note in the map, so a topic from another block does not get a section here.
  const others = map.map((l) => /^\s*- ([^*←(—]+?) (?:\(.*\) )?— /.exec(l)?.[1]).filter((t) => t && t !== title)
  writeFileSync(path.join(work, "scope.md"), `${block.join("\n")}\n\n## Queue\n\n${queue.join("\n") || "(empty)"}\n\n## Titles of the other notes in the vault\n\n${[...new Set(others)].join(", ")}\n`)
  console.log(JSON.stringify({ slug, title, notePath: path.relative(ROOT, file).replace(/\\/g, "/"), queue: queue.length }))
}

const sourceOf = (name, noteSlug) => path.basename(name).replace(noteSlug, "drawing")

function check(target) {
  let ok = node("scripts/validate-vault.mjs", target)
  const body = read(target).replace(/^---\n[\s\S]*?\n---\n/, "")
  const fail = (m) => { ok = false; console.log(`FIX   ${m}`) }
  for (const s of ["## Key Takeaways", "## Questions", "## References"]) if (!body.includes(`\n${s}\n`)) fail(`missing ${s}`)
  if (/<!--/.test(body)) fail("a template comment is still in the text")
  const teaching = body.split("\n## Key Takeaways")[0]
  const noFences = teaching.replace(/```[\s\S]*?```/g, "")
  const sections = noFences.split(/^## /m).slice(1)
  if (sections.length < MIN_SECTIONS || sections.length > MAX_SECTIONS) fail(`${sections.length} topic sections (${MIN_SECTIONS}-${MAX_SECTIONS})`)
  for (const s of sections) {
    const [heading, ...rest] = s.split("\n")
    if (!rest.find((l) => l.trim())?.startsWith("**Коротко:**")) fail(`section "${heading}" does not open with **Коротко:**`)
  }
  const prose = noFences.split("\n").filter((l) => !/^(\||#)/.test(l)).join("\n")
  const words = (prose.match(/[^\W\d_][\w'-]*|[\p{L}][\p{L}\p{N}'-]*/gu) || []).length
  // A note that compares architecture styles carries pros and cons for each of them.
  const maxWords = /^### .*: Pros and Cons$/m.test(teaching) ? MAX_WORDS_ARCHITECTURE : MAX_WORDS
  if (words < MIN_WORDS || words > maxWords) fail(`${words} words of teaching text (${MIN_WORDS}-${maxWords})`)
  for (const [, lang, code] of teaching.matchAll(/^```(\w*)\n([\s\S]*?)^```/gm)) {
    const lines = code.trim().split("\n").length
    if (lang !== "mermaid" && lang !== "text" && lines > MAX_CODE) fail(`a ${lines}-line code block (max ${MAX_CODE}): ${code.trim().split("\n")[0]}`)
  }
  const diagrams = (body.match(/^```mermaid/gm) || []).length
  if (diagrams) fail(`${diagrams} mermaid diagram(s): make each a drawing`)
  // drawing.svg is published as attachments/drawings/<slug>.svg, drawing-<name>.svg as <slug>-<name>.svg.
  const dir = path.dirname(target)
  if (/!\[\[/.test(noFences)) fail("embed the drawing as ![what it shows](../../attachments/drawings/<slug>.svg): ![[...]] is read only by Obsidian")
  const embeds = [...noFences.matchAll(/!\[([^\]]*)\]\(([^)]+)\)/g)]
  for (const [, alt, name] of embeds) {
    if (!/^(\.\.\/)+attachments\/drawings\/[a-z0-9-]+\.svg$/.test(name)) { fail(`embed the drawing as ![what it shows](../../attachments/drawings/<slug>.svg), not ${name}`); continue }
    if (!alt.trim()) fail("the drawing needs a text in ![...] that says what it shows")
    const svg = target.startsWith(path.join(ROOT, "Vault")) ? path.resolve(dir, name) : path.join(dir, sourceOf(name, path.basename(dir)))
    if (!existsSync(svg)) { fail(`no ${path.relative(ROOT, svg)}`); continue }
    const code = read(svg)
    if (!/<svg[^>]*viewBox=/.test(code)) fail("the drawing has no viewBox")
    if (/<script|<image|<foreignObject|\son\w+=|(?:href|src)\s*=\s*["'](?!#)/i.test(code)) fail("the drawing must be plain shapes and text, no scripts, images or links")
  }
  console.log(`${ok ? "CHECK-OK" : "CHECK-FAILED"}: ${words} words, ${sections.length} sections, ${embeds.length} drawings`)
  return ok
}

function draw() {
  const dir = path.dirname(file)
  const svgs = readdirSync(dir).filter((f) => /^drawing.*\.svg$/.test(f)).map((f) => path.join(dir, f))
  if (!svgs.length) die("No drawing.svg next to the note")
  svgs.forEach(render)
}

function render(svg) {
  const png = svg.replace(/svg$/, "png")
  const [, w, h] = /viewBox="0 0 (\d+) (\d+)"/.exec(read(svg)) ?? die('viewBox must be "0 0 W H"')
  const browser = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((f) => existsSync(f))
  if (!browser) die("No Edge or Chrome to render the drawing")
  spawnSync(browser, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--window-size=${w},${h}`, `--screenshot=${png}`, pathToFileURL(svg).href], { stdio: "ignore", timeout: 60000 })
  if (!existsSync(png)) die("The browser made no picture")
  console.log(`Look at ${path.relative(ROOT, png)}`)
}

if (cmd === "draw") draw()
if (cmd === "prep") prep()
if (cmd === "check") process.exit(check(file) ? 0 : 1)
if (cmd === "finish") {
  if (!existsSync(draft)) die(`No draft for "${title}"`)
  if (!check(draft)) die("The draft fails the check; nothing copied.")
  // The path to the drawing depends on how deep the note's folder is.
  const up = path.relative(path.dirname(file), path.join(ROOT, "Vault/attachments/drawings")).replace(/\\/g, "/")
  const used = []
  const text = read(draft).replace(/\]\((?:\.\.\/)+attachments\/drawings\/([^)]+)\)/g, (_, name) => { used.push(name); return `](${up}/${name})` })
  const out = path.join(ROOT, "Vault/attachments/drawings")
  mkdirSync(out, { recursive: true })
  for (const name of used) copyFileSync(path.join(work, sourceOf(name, slug)), path.join(out, name))
  writeFileSync(file, text)
  process.exit(node(".claude/hooks/review-receipt.js", "--verdict", "FIXES-APPLIED", path.relative(ROOT, file)) ? 0 : 1)
}
