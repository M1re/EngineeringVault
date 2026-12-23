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
//   - old notes only (not `format: focused`):
//     length: at most MAX_TEACHING_LINES lines before `## Related` (error on `done`, warning on `in-progress`);
//     fenced blocks (code, ```mermaid, ```viz) and the paragraph that introduces each are not counted
//     prose: at most MAX_PROSE_WORDS words in the topic sections (first `##` up to `## Pitfalls`), without
//     fenced blocks and their lead-in paragraphs, tables and headings (warning)
//   - no `banner` (covers belong to folder-notes)
//   - `format: focused` shape (warnings): code blocks ≤ 10 lines, mermaid labels ≤ 4 words / 30 chars,
//     headings ≤ 5 words; at most 9 topic sections (error); no size limits on paragraphs or sections
// Folder-notes (index.md): tags include FolderNote, title, publish: true, banner; a `> [!abstract] Overview`
//   callout (the topic overview) holds at most MAX_OVERVIEW_WORDS words. Vault/index.md (home) is exempt.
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
// Length budget: a note must be learnable for an interview in one sitting.
const MAX_TEACHING_LINES = 350
// The 5–7 minute talk: prose of the topic sections (warning only while existing notes are shortened).
const MAX_PROSE_WORDS = 1000
// A topic's overview in its index.md (no hub notes): what it is, how the notes connect, the reading order.
const MAX_OVERVIEW_WORDS = 100
// `format: focused` notes (.claude/note-standard.md): required `done` sections, in order.
const FOCUSED_SECTIONS = [
  { label: "> [!summary]", re: /^>\s*\[!summary\]/i },
  { label: "## Key Takeaways", re: /^##\s+key takeaways\s*$/i },
  { label: "## Questions", re: /^##\s+questions\s*$/i },
  { label: "## References", re: /^##\s+references\s*$/i },
]
// Older notes: required `done` sections, in order (matched case-insensitively).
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

// Literal translations of English terms that .NET developers do not say aloud ("кадр стека").
// One home for the list: .claude/terms.md, section
// "Checked by the validator": rows `| \`<regex>\` | <write instead> |`, `\|` = a literal `|`.
const TERMS_FILE = path.join(ROOT, ".claude/terms.md")
const CALQUES = (() => {
  const md = readFileSync(TERMS_FILE, "utf8").split(/\r?\n/)
  const start = md.findIndex((l) => /^##\s+Checked by the validator/.test(l))
  const out = []
  for (let i = start + 1; start >= 0 && i < md.length && !/^##\s/.test(md[i]); i++) {
    const cells = md[i].split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"))
    const m = cells[1]?.match(/^`(.+)`$/)
    if (m) out.push({ re: new RegExp(m[1], "i"), instead: cells[2] })
  }
  return out
})()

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

// Words of prose in the topic sections: from the first `##` heading to `## Pitfalls` (or `## Related`),
// skipping fenced blocks with the paragraph that introduces each, tables and headings.
function proseWordCount(text, bodyStart) {
  const lines = text.split(/\r?\n/)
  let from = -1
  let to = lines.length
  for (let i = bodyStart; i < lines.length; i++) {
    if (from < 0 && /^##\s/.test(lines[i])) from = i
    if (/^##\s+(pitfalls|related)\b/i.test(lines[i])) { to = i; break }
  }
  if (from < 0) return 0
  const skip = new Set()
  let fence = null
  for (let i = from; i < to; i++) {
    const m = lines[i].match(/^\s{0,3}(`{3,}|~{3,})(.*)$/)
    if (!fence && m) {
      fence = m[1]
      skip.add(i)
      let j = i - 1
      while (j >= from && !lines[j].trim()) j--
      while (j >= from && lines[j].trim() && !/^#{1,6}\s/.test(lines[j])) skip.add(j--)
      continue
    }
    if (fence) {
      skip.add(i)
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim()) fence = null
    }
  }
  let words = 0
  for (let i = from; i < to; i++) {
    const l = lines[i]
    if (skip.has(i) || /^#{1,6}\s/.test(l) || /^\s*\|/.test(l)) continue
    const clean = l
      .replace(/^[>\s]*(\[![\w-]+\][-+]?)?/, "")
      .replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, "$2")
      .replace(/[`*_]/g, " ")
    words += (clean.match(/[\p{L}\p{N}][\p{L}\p{N}'’.\-]*/gu) || []).length
  }
  return words
}

// Shape of a `format: focused` note (.claude/note-standard.md), warnings only: code blocks of at most
// MAX_CODE_LINES lines, short mermaid labels, headings that name a concept (≤ MAX_HEADING_WORDS words);
// at most MAX_TOPIC_SECTIONS topic sections (error). No size limits on paragraphs or sections.
// Topic sections only (up to `## Key Takeaways`).
const MAX_CODE_LINES = 10
const MAX_LABEL_WORDS = 4
const MAX_LABEL_CHARS = 30
const MAX_HEADING_WORDS = 5
const MAX_TOPIC_SECTIONS = 9
function checkFocusedShape(file, text, bodyStart) {
  const lines = text.split(/\r?\n/)
  let fence = null, lang = "", fenceStart = 0, codeLines = 0, sections = 0
  const countSections = (at) => {
    if (sections > MAX_TOPIC_SECTIONS)
      report("error", file, at, `${sections} topic sections (max ${MAX_TOPIC_SECTIONS}): move what does not fit to another note through docs/topic-map.md`)
  }
  for (let i = bodyStart; i < lines.length; i++) {
    const line = lines[i]
    const f = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/)
    if (fence) {
      if (f && f[1][0] === fence[0] && !f[2].trim()) {
        if (!["mermaid", "text", "viz"].includes(lang) && codeLines > MAX_CODE_LINES)
          report("warn", file, fenceStart, `${lang} block of ${codeLines} lines (max ${MAX_CODE_LINES}): use a table or diagram, or keep only the lines that show the point`)
        fence = null
        continue
      }
      if (line.trim()) codeLines++
      if (lang === "mermaid")
        for (const m of line.matchAll(/[\[({|]"([^"]+)"[\])}|]/g)) {
          const label = m[1].replace(/<br\s*\/?>/g, " ")
          const labelWords = label.split(/\s+/).filter((t) => /\p{L}/u.test(t)).length
          if (labelWords > MAX_LABEL_WORDS || label.length > MAX_LABEL_CHARS)
            report("warn", file, i + 1, `mermaid label "${label}" is long (max ${MAX_LABEL_WORDS} words / ${MAX_LABEL_CHARS} chars): explain in the text`)
        }
      continue
    }
    if (f) { fence = f[1]; lang = f[2].trim(); fenceStart = i + 1; codeLines = 0; continue }
    const h = line.match(/^##\s+(.*)$/)
    if (h) {
      if (/^key takeaways\s*$/i.test(h[1])) { countSections(i + 1); return }
      sections++
      const section = h[1].trim()
      const headingWords = section.replace(/`[^`]*`/g, "x").split(/\s+/).filter(Boolean).length
      if (headingWords > MAX_HEADING_WORDS)
        report("warn", file, i + 1, `heading "${section}" has ${headingWords} words (max ${MAX_HEADING_WORDS}): name the concept, not a claim`)
    }
  }
  countSections(lines.length)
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
  if (fm.summary !== undefined && typeof fm.summary !== "string")
    report("error", file, null, "`summary` must be a string")

  for (const { n, line } of body) {
    if (/^#\s/.test(line))
      report("error", file, n, "no top-level `# Title` in the body (Quartz renders `title`)")
    if (/^>\s*\[!question\]/i.test(line))
      report("error", file, n, "self-test questions are Qard cards: use `> [!qard]-`")
    const prose = line.replace(/`[^`]*`/g, "").replace(/\[\[[^\]]*\]\]|\]\([^)]*\)|https?:\S+/g, "")
    for (const c of CALQUES) {
      const hit = prose.match(c.re)
      if (hit) report("error", file, n, `literal translation «${hit[0]}…»: write ${c.instead} (see .claude/terms.md)`)
    }
    if (META_LABEL.test(line))
      report("error", file, n, "meta label («Senior-деталь», «На собеседовании…»): state the fact plainly")
    const dollars = line.replace(/`[^`]*`/g, "").match(/(?<!\\)\$/g)
    if (dollars && dollars.length >= 2)
      report("error", file, n, "two unescaped `$` on one line render as LaTeX on the site: write `\\$`")
    checkWikilinks(file, n, line)
  }

  const focused = fm.format === "focused"
  if (focused) {
    if (fm.prereqs?.length) report("error", file, null, "focused notes have no `prereqs`: explain inline")
    for (const { n, line } of body)
      if (/\[\[/.test(line.replace(/`[^`]*`/g, "")))
        report("error", file, n, "focused notes are self-contained: no links to other notes")
  }

  if (focused && fm.status !== "new") checkFocusedShape(file, text, bodyStart)

  const related = body.find((b) => /^##\s+related\s*$/i.test(b.line))
  if (!focused && related && fm.status !== "new") {
    const teaching = related.n - 1 - bodyStart - visualLineCount(text, bodyStart, related.n)
    if (teaching > MAX_TEACHING_LINES)
      report(
        fm.status === "done" ? "error" : "warn",
        file,
        null,
        `${teaching} lines before "## Related" (budget ${MAX_TEACHING_LINES}): cut topics into deeper notes`,
      )
  }

  if (!focused && fm.status !== "new") {
    const words = proseWordCount(text, bodyStart)
    if (words > MAX_PROSE_WORDS)
      report("warn", file, null, `${words} words of prose in the topic sections (budget ${MAX_PROSE_WORDS}): move topics to a deeper note`)
  }

  if (fm.status !== "done") return
  if (typeof fm.summary !== "string" || !fm.summary.trim())
    report("error", file, null, "`done` notes need a one-line `summary` in frontmatter")

  let from = 0
  let refsAt = -1
  for (const section of focused ? FOCUSED_SECTIONS : DONE_SECTIONS) {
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

function checkFolderNote(file, fm, content) {
  const tags = Array.isArray(fm.tags) ? fm.tags.map(String) : []
  if (!tags.includes("FolderNote"))
    report("error", file, null, "folder-note needs `tags: [FolderNote]`")
  if (typeof fm.title !== "string" || !fm.title.trim())
    report("error", file, null, "folder-note needs a `title`")
  if (fm.publish !== true) report("error", file, null, "folder-note needs `publish: true`")
  if (!fm.banner) report("warn", file, null, "folder-note has no `banner` cover")
  const lines = content.split(/\r?\n/)
  const start = lines.findIndex((l) => /^>\s*\[!abstract\][-+]?\s+Overview\s*$/i.test(l))
  if (start >= 0) {
    let words = 0
    for (let i = start + 1; i < lines.length && /^>/.test(lines[i]); i++)
      words += (lines[i].replace(/^>\s*/, "").replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, "$2")
        .match(/[\p{L}\p{N}][\p{L}\p{N}'’.\-]*/gu) || []).length
    if (words > MAX_OVERVIEW_WORDS)
      report("error", file, null, `topic overview is ${words} words (budget ${MAX_OVERVIEW_WORDS})`)
  }
}

const files = [...walk(VAULT)]
// `node scripts/validate-vault.mjs <file.md>` checks that one file as a concept note (a draft outside Vault/).
const only = process.argv[2] ? path.resolve(process.argv[2]) : null
for (const file of files) {
  const rel = path.relative(VAULT, file).replace(/\\/g, "/").replace(/\.md$/, "")
  NOTE_NAMES.set(rel.toLowerCase(), rel)
  NOTE_NAMES.set(path.basename(rel).toLowerCase(), path.basename(rel))
}

let count = 0
for (const file of only ? [only] : files) {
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
  if (path.basename(file) === "index.md") checkFolderNote(file, fm, parsed.content)
  else checkConcept(file, fm, body, bodyStart, text)
}

const errors = problems.filter((p) => p.level === "error")
for (const p of problems)
  console.log(`${p.level === "error" ? "ERROR" : "warn "} ${p.where}  ${p.msg}`)
console.log(
  `\nvalidate-vault: ${count} notes, ${errors.length} error(s), ${problems.length - errors.length} warning(s).`,
)
process.exit(errors.length ? 1 : 0)
