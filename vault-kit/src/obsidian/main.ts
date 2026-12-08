import { MarkdownView, Plugin, TFile, type CachedMetadata } from "obsidian"
import { mount } from "../viz"

// vault-kit for Obsidian. The same features as the site (custom/components/note-nav.tsx,
// custom/transformers/viz.ts), so a note looks alike in both:
//  - ```viz blocks → interactive widgets (shared renderer);
//  - "Сначала прочитай" bar from the `prereqs` frontmatter list;
//  - previous / next note by `order` among the concept notes of the same folder.
export default class VaultKit extends Plugin {
  async onload() {
    this.registerMarkdownCodeBlockProcessor("viz", (source, el) => mount(el.createDiv(), source))
    const refresh = () => this.app.workspace.getLeavesOfType("markdown").forEach((l) => this.decorate(l.view as MarkdownView))
    this.registerEvent(this.app.workspace.on("file-open", refresh))
    this.registerEvent(this.app.workspace.on("layout-change", refresh))
    this.registerEvent(this.app.metadataCache.on("changed", refresh))
    this.app.workspace.onLayoutReady(refresh)
  }

  onunload() {
    document.querySelectorAll(".vk-note-head, .vk-note-foot").forEach((el) => el.remove())
  }

  private decorate(view: MarkdownView) {
    const host = view.contentEl
    host.querySelectorAll(":scope > .vk-note-head, :scope > .vk-note-foot").forEach((el) => el.remove())
    const file = view.file
    if (!file || !isConceptNote(file)) return
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter

    const prereqs = ([] as unknown[]).concat(fm?.prereqs ?? [])
    if (prereqs.length) {
      const head = createDiv({ cls: "vk-note-head" })
      head.createSpan({ cls: "vk-note-label", text: "Сначала прочитай:" })
      prereqs.forEach((raw, i) => {
        if (i > 0) head.createSpan({ cls: "vk-note-sep", text: " · " })
        const [target, alias] = String(raw).replace(/^\[\[|\]\]$/g, "").split("|")
        const dest = this.app.metadataCache.getFirstLinkpathDest(target.trim(), file.path)
        this.link(head, alias ?? (dest ? titleOf(dest, this.app.metadataCache.getFileCache(dest)) : target), target, file, !dest)
      })
      host.prepend(head)
    }

    const siblings = (file.parent?.children ?? [])
      .filter((f): f is TFile => f instanceof TFile && isConceptNote(f))
      .map((f) => ({ f, meta: this.app.metadataCache.getFileCache(f) }))
      .filter(({ meta }) => meta?.frontmatter?.order !== undefined)
      .sort((a, b) => order(a.meta) - order(b.meta) || titleOf(a.f, a.meta).localeCompare(titleOf(b.f, b.meta)))
    const i = siblings.findIndex(({ f }) => f === file)
    if (i === -1 || siblings.length < 2) return
    const foot = host.createDiv({ cls: "vk-note-foot" })
    for (const [dir, s] of [["prev", siblings[i - 1]], ["next", siblings[i + 1]]] as const) {
      if (!s) {
        foot.createSpan()
        continue
      }
      const a = this.link(foot, "", s.f.path, file, false)
      a.addClass(`vk-note-${dir}`)
      a.createSpan({ cls: "vk-note-hint", text: dir === "prev" ? "← Назад" : "Дальше →" })
      a.createSpan({ cls: "vk-note-title", text: titleOf(s.f, s.meta) })
    }
  }

  private link(parent: HTMLElement, text: string, target: string, from: TFile, missing: boolean) {
    const a = parent.createEl("a", { cls: missing ? "internal-link is-unresolved" : "internal-link", text })
    a.addEventListener("click", (e) => {
      e.preventDefault()
      this.app.workspace.openLinkText(target, from.path, e.ctrlKey || e.metaKey)
    })
    return a
  }
}

const isConceptNote = (f: TFile) => f.extension === "md" && f.basename !== "index" && !f.path.startsWith("Templates/")
const order = (m: CachedMetadata | null) => {
  const n = Number(m?.frontmatter?.order)
  return Number.isFinite(n) ? n : 1e9
}
const titleOf = (f: TFile, m: CachedMetadata | null) => String(m?.frontmatter?.title ?? f.basename)
