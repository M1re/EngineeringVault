#!/usr/bin/env node
// Validate the Obsidian vault against the conventions in CLAUDE.md and Templates/Concept Note.md.
// Runs in CI (.github/workflows/validate.yml) and locally:  npm run validate
//
// Concept notes (every .md except folder-notes and Templates/):
//   - frontmatter: title, tags (list), status (new | in-progress | done), publish (bool), created (YYYY-MM-DD)
//   - summary: required on `done` notes (one plain line; feeds the site's description/link previews)
//   - body: no top-level `# Title` (Quartz renders the title), every code fence names a language,
//     self-test questions are `> [!qard]-` cards (Qard spaced repetition), not `[!question]`
//   - `done` notes: required sections present, in order; References hold no images
//   - length: at most MAX_TEACHING_LINES lines before `## Related` (error on `done`, warning on `in-progress`);
//     fenced blocks (code, ```mermaid, ```viz) and the paragraph that introduces each are not counted
//   - no `banner` (covers belong to folder-notes)
// Folder-notes (index.md): tags include FolderNote, title, publish: true, banner. Vault/index.md (home) is exempt.
//
// Exit code 1 on any error. Warnings never fail the run.

import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import matter from "gray-matter"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const VAULT = path.join(ROOT, "Vault")
const SKIP_DIRS = new Set([".obsidian", ".trash", "attachments", "Templates"])
const STATUSES = new Set(["new", "in-progress", "done"])
// Length budget (note-writer skill): a note must be learnable for an interview in one sitting.
const MAX_TEACHING_LINES = 350
// Required `done` sections, in order (matched case-insensitively).
const DONE_SECTIONS = [
  { label: "> [!summary]", re: /^>\s*\[!summary\]/i },
  { label: "## Pitfalls & Trade-offs", re: /^##\s+pitfalls\s*&\s*trade-offs\s*$/i },
  { label: "## In Production", re: /^##\s+in production\s*$/i },
  { label: "## Questions", re: /^##\s+questions\s*$/i },
  { label: "## Related", re: /^##\s+related\s*$/i },
  { label: "## References", re: /^##\s+references\s*$/i },
]

// Labels that talk about the note instead of the topic (author feedback 2026-12-07).
const META_LABEL = /senior[- ]детал|на собеседовании|senior (объясняет|должен|знает|выбирает|провер|предлагает)|предлагает senior|для senior|интервьюер|не код проекта/i

// Note names for wikilink checks. Obsidian resolves `[[name]]` case-insensitively, Quartz does not:
// a link whose case differs from the file name works in Obsidian and 404s on the site.
const NOTE_NAMES = new Map() // lower-case name or vault-relative path -> exact spelling
const WIKILINK = /!?\[\[([^\]|]*?)(?:\|[^\]]*)?\]\]/g

const problems = []
const report = (level, file, line, msg) =>
  problems.push({ level, where: `${path.relative(ROOT, file)}${line ? `:${line}` : ""}`, msg })

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(path.join(dir, entry.name))
    } else if (entry.name.endsWith(".md")) yield path.join(dir, entry.name)
  }
}

// Scenario ids a ```viz block may name (vault-kit/src/viz/scenarios/*.ts, `id: "..."` at the top).
const SCENARIO_DIR = path.join(ROOT, "vault-kit/src/viz/scenarios")
const VIZ_SCENARIOS = new Set(
  readdirSync(SCENARIO_DIR)
    .filter((f) => f.endsWith(".ts"))
    .flatMap((f) => [...readFileSync(path.join(SCENARIO_DIR, f), "utf8").matchAll(/^  id: "([\w-]+)",$/gm)].map((m) => m[1])),
)

const isDate = (v) =>
  (v instanceof Date && !isNaN(v)) || (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v))

// Body lines outside fenced code, with 1-based line numbers in the original file.
function scanBody(text, bodyStart, file) {
  const lines = text.split(/\r?\n/)
  const out = []
  let fence = null
  let viz = null // line number of an open ```viz block that has not named its scenario yet
  for (let i = bodyStart; i < lines.length; i++) {
    const line = lines[i]
    const m = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/)
    if (fence && viz !== null) {
      const s = line.match(/^\s*scenario\s*:\s*([\w-]+)/)
      if (s) {
        if (!VIZ_SCENARIOS.has(s[1]))
          report("error", file, i + 1, `viz: unknown scenario "${s[1]}" (have: ${[...VIZ_SCENARIOS].join(", ")})`)
        viz = -1
      }
    }
    if (m) {
      if (!fence) {
        fence = m[1]
        if (!m[2].trim())
          report("error", file, i + 1, "code fence without a language (use `text` if nothing fits)")
        viz = m[2].trim() === "viz" ? i + 1 : null
        continue
      }
      if (m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim()) {
        if (viz > 0) report("error", file, viz, "viz block without a `scenario:` line")
        fence = null
        viz = null
        continue
      }
    }
    if (!fence) out.push({ n: i + 1, line })
  }
  if (fence) report("error", file, null, "unclosed code fence")
  return out
}

// `prereqs` ("Сначала прочитай"): a list of up to 3 wikilinks to existing notes, spelled exactly.
function checkPrereqs(file, fm) {
  if (fm.prereqs === undefined) return
  if (!Array.isArray(fm.prereqs)) return report("error", file, null, "`prereqs` must be a list of [[wikilinks]]")
  if (fm.prereqs.length > 3) report("warn", file, null, `${fm.prereqs.length} prereqs: keep at most 3`)
  for (const raw of fm.prereqs) {
    const m = /^\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]$/.exec(String(raw).trim())
    if (!m) {
      report("error", file, null, `prereqs entry "${raw}" is not a [[wikilink]]`)
      continue
    }
    const name = m[1].trim()
    const exact = NOTE_NAMES.get(name.toLowerCase())
    if (!exact) report("error", file, null, `prereqs: no note named "${name}"`)
    else if (exact !== name && !exact.endsWith("/" + name))
      report("error", file, null, `prereqs: "${name}" differs in case from "${exact}"`)
  }
}

// Lines that do not count toward the length budget: every fenced block (code, ```mermaid, ```viz),
// plus the one paragraph right before each that introduces it. `endLine` is 1-based, exclusive.
function visualLineCount(text, bodyStart, endLine) {
  const lines = text.split(/\r?\n/)
  let count = 0
  let fence = null
  let visualStart = -1
  for (let i = bodyStart; i < endLine - 1 && i < lines.length; i++) {
    const m = lines[i].match(/^\s{0,3}(`{3,}|~{3,})(.*)$/)
    if (!fence && m) {
      fence = m[1]
      {
        visualStart = i
        // the lead-in paragraph: contiguous non-blank, non-heading lines just above the fence
        let j = i - 1
        while (j >= bodyStart && !lines[j].trim()) j--
        while (j >= bodyStart && lines[j].trim() && !/^#{1,6}\s/.test(lines[j])) count++, j--
      }
      continue
    }
    if (fence && m && m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim()) {
      if (visualStart >= 0) count += i - visualStart + 1
      fence = null
      visualStart = -1
    }
  }
  return count
}

function checkConcept(file, fm, body, bodyStart, text) {
  checkPrereqs(file, fm)
  if (typeof fm.title !== "string" || !fm.title.trim())
    report("error", file, null, "frontmatter `title` missing")
  if (!Array.isArray(fm.tags)) report("error", file, null, "frontmatter `tags` must be a list")
  if (!STATUSES.has(fm.status))
    report(
      "error",
      file,
      null,
      `status must be new | in-progress | done (got ${JSON.stringify(fm.status)})`,
    )
  if (typeof fm.publish !== "boolean")
    report("error", file, null, "frontmatter `publish` must be true or false")
  if (!isDate(fm.created)) report("error", file, null, "frontmatter `created` must be YYYY-MM-DD")
  if (fm.banner) report("error", file, null, "`banner` belongs to folder-notes only")
  if (fm.summary !== undefined && (typeof fm.summary !== "string" || !fm.summary.trim()))
    report("error", file, null, "`summary` must be a non-empty string")

  for (const { n, line } of body) {
    if (/^#\s/.test(line))
      report("error", file, n, "no top-level `# Title` in the body (Quartz renders `title`)")
    if (/^>\s*\[!question\]/i.test(line))
      report("error", file, n, "self-test questions are Qard cards: use `> [!qard]-`")
    if (META_LABEL.test(line))
      report("error", file, n, "meta label («Senior-деталь», «На собеседовании…»): state the fact plainly")
    const dollars = line.replace(/`[^`]*`/g, "").match(/(?<!\\)\$/g)
    if (dollars && dollars.length >= 2)
      report("error", file, n, "two unescaped `$` on one line render as LaTeX on the site: write `\\$`")
    checkWikilinks(file, n, line)
  }

  const related = body.find((b) => /^##\s+related\s*$/i.test(b.line))
  if (related && fm.status !== "new") {
    const teaching = related.n - 1 - bodyStart - visualLineCount(text, bodyStart, related.n)
    if (teaching > MAX_TEACHING_LINES)
      report(
        fm.status === "done" ? "error" : "warn",
        file,
        null,
        `${teaching} lines before "## Related" (budget ${MAX_TEACHING_LINES}): cut topics into sub-notes`,
      )
  }

  if (fm.status !== "done") return
  if (typeof fm.summary !== "string" || !fm.summary.trim())
    report("error", file, null, "`done` notes need a one-line `summary` in frontmatter")

  let from = 0
  let refsAt = -1
  for (const section of DONE_SECTIONS) {
    const idx = body.findIndex((b, i) => i >= from && section.re.test(b.line))
    if (idx === -1) {
      const anywhere = body.some((b) => section.re.test(b.line))
      report(
        "error",
        file,
        null,
        anywhere
          ? `section "${section.label}" is out of order`
          : `missing section "${section.label}"`,
      )
      continue
    }
    from = idx + 1
    if (section.label === "## References") refsAt = idx
  }
  if (refsAt >= 0) {
    for (const { n, line } of body.slice(refsAt + 1)) {
      if (/^##\s/.test(line)) break
      if (/!\[|\.(png|jpe?g|gif|svg|webp)(\)|\s|$)/i.test(line))
        report("error", file, n, "References must not contain images")
    }
  }
}

function checkWikilinks(file, n, line) {
  for (const m of line.replace(/`[^`]*`/g, "").matchAll(WIKILINK)) {
    const raw = m[1]
    const hash = raw.indexOf("#")
    const name = (hash === -1 ? raw : raw.slice(0, hash)).trim().replace(/\.md$/i, "")
    // `[[C# Type System]]` parses as note "C" + heading " Type System": `#` cannot be in a link name.
    if (hash > 0 && /^#\s/.test(raw.slice(hash)))
      report("error", file, n, `"#" inside a link name: [[${raw}]] (link the file name, alias the title)`)
    if (!name || /\.(png|jpe?g|gif|svg|webp|pdf|canvas|base)$/i.test(name)) continue
    const exact = NOTE_NAMES.get(name.toLowerCase())
    if (exact && exact !== name && !exact.endsWith("/" + name))
      report("error", file, n, `[[${name}]] differs in case from "${exact}": breaks on the site`)
  }
}

function checkFolderNote(file, fm) {
  const tags = Array.isArray(fm.tags) ? fm.tags.map(String) : []
  if (!tags.includes("FolderNote"))
    report("error", file, null, "folder-note needs `tags: [FolderNote]`")
  if (typeof fm.title !== "string" || !fm.title.trim())
    report("error", file, null, "folder-note needs a `title`")
  if (fm.publish !== true) report("error", file, null, "folder-note needs `publish: true`")
  if (!fm.banner) report("warn", file, null, "folder-note has no `banner` cover")
}

const files = [...walk(VAULT)]
for (const file of files) {
  const rel = path.relative(VAULT, file).replace(/\\/g, "/").replace(/\.md$/, "")
  NOTE_NAMES.set(rel.toLowerCase(), rel)
  NOTE_NAMES.set(path.basename(rel).toLowerCase(), path.basename(rel))
}

let count = 0
for (const file of files) {
  count++
  const text = readFileSync(file, "utf8")
  if (!text.startsWith("---")) {
    report("error", file, 1, "missing YAML frontmatter")
    continue
  }
  let parsed
  try {
    parsed = matter(text)
  } catch (e) {
    report("error", file, null, `frontmatter does not parse: ${e.message.split("\n")[0]}`)
    continue
  }
  const fm = parsed.data ?? {}
  const bodyStart = text.slice(0, text.length - parsed.content.length).split(/\r?\n/).length - 1
  const body = scanBody(text, bodyStart, file)
  if (file === path.join(VAULT, "index.md")) continue // home page: dashboard, own contract
  if (path.basename(file) === "index.md") checkFolderNote(file, fm)
  else checkConcept(file, fm, body, bodyStart, text)
}

const errors = problems.filter((p) => p.level === "error")
for (const p of problems)
  console.log(`${p.level === "error" ? "ERROR" : "warn "} ${p.where}  ${p.msg}`)
console.log(
  `\nvalidate-vault: ${count} notes, ${errors.length} error(s), ${problems.length - errors.length} warning(s).`,
)
process.exit(errors.length ? 1 : 0)
