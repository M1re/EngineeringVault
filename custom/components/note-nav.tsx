import type {
  QuartzComponent,
  QuartzComponentConstructor,
  QuartzComponentProps,
} from "../../quartz/components/types"
import type { QuartzPluginData } from "../../quartz/plugins/vfile"
import { resolveRelative } from "../../quartz/util/path"
import style from "./styles/note-nav.scss"

// Curriculum navigation for concept notes:
//  - "Сначала прочитай" (beforeBody): the `prereqs` frontmatter list of [[wikilinks]];
//  - previous / next note (afterBody): neighbours by `order` among the published concept notes of
//    the same folder (folder-notes excluded) — the same order as the explorer and dashboards.
// The vault-kit Obsidian plugin renders the same two blocks inside Obsidian.

type Data = QuartzPluginData

const isFolderNote = (f: Data) => f.slug === "index" || (f.slug ?? "").endsWith("/index")
const folderOf = (slug: string) => slug.slice(0, slug.lastIndexOf("/") + 1)
const orderOf = (f: Data) => {
  const n = Number(f.frontmatter?.order)
  return Number.isFinite(n) ? n : 1e9
}
const titleOf = (f: Data) => String(f.frontmatter?.title ?? f.slug?.split("/").pop() ?? "")

// `[[Folder/Note|alias]]` or `Note` → the published file it names (by path suffix or file name).
function resolveLink(raw: unknown, allFiles: Data[]): { label: string; file?: Data } {
  const inner = String(raw).replace(/^\[\[|\]\]$/g, "")
  const [target, alias] = inner.split("|")
  const key = target.split("#")[0].trim().toLowerCase()
  const file = allFiles.find((f) => {
    const rel = (f.relativePath ?? f.filePath ?? "").replace(/\\/g, "/").replace(/\.md$/i, "").toLowerCase()
    return rel === key || rel.endsWith("/" + key)
  })
  return { label: (alias ?? (file ? titleOf(file) : target)).trim(), file }
}

export const Prereqs = (() => {
  const C: QuartzComponent = ({ fileData, allFiles }: QuartzComponentProps) => {
    const list = fileData.frontmatter?.prereqs
    const items = (Array.isArray(list) ? list : list ? [list] : []).map((r) => resolveLink(r, allFiles))
    if (!items.length || isFolderNote(fileData)) return null
    return (
      <div class="note-prereqs">
        <span class="note-prereqs-label">Сначала прочитай:</span>
        {items.map(({ label, file }, i) => (
          <>
            {i > 0 && <span class="note-prereqs-sep"> · </span>}
            {file ? (
              <a class="internal" href={resolveRelative(fileData.slug!, file.slug!)} data-slug={file.slug}>
                {label}
              </a>
            ) : (
              <span class="internal broken" title="Заметка ещё не опубликована">
                {label}
              </span>
            )}
          </>
        ))}
      </div>
    )
  }
  C.css = style
  return C
}) satisfies QuartzComponentConstructor

export const NoteNav = (() => {
  const C: QuartzComponent = ({ fileData, allFiles }: QuartzComponentProps) => {
    const slug = fileData.slug ?? ""
    if (!slug || isFolderNote(fileData)) return null
    const siblings = allFiles
      .filter((f) => f.slug && !isFolderNote(f) && folderOf(f.slug) === folderOf(slug) && f.frontmatter?.order !== undefined)
      .sort((a, b) => orderOf(a) - orderOf(b) || titleOf(a).localeCompare(titleOf(b)))
    const i = siblings.findIndex((f) => f.slug === slug)
    if (i === -1 || siblings.length < 2) return null
    const prev = siblings[i - 1]
    const next = siblings[i + 1]
    const link = (f: Data, dir: "prev" | "next") => (
      <a class={`internal note-nav-${dir}`} href={resolveRelative(slug as any, f.slug!)} data-slug={f.slug}>
        <span class="note-nav-hint">{dir === "prev" ? "← Назад" : "Дальше →"}</span>
        <span class="note-nav-title">{titleOf(f)}</span>
      </a>
    )
    return (
      <nav class="note-nav" aria-label="Соседние заметки">
        {prev ? link(prev, "prev") : <span />}
        {next ? link(next, "next") : <span />}
      </nav>
    )
  }
  C.css = style
  return C
}) satisfies QuartzComponentConstructor
