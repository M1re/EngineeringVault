import { loadQuartzConfig, loadQuartzLayout } from "./quartz/plugins/loader/config-loader"
import { PageTypes } from "./quartz/plugins"
import { componentRegistry } from "./quartz/components/registry"
import type { QuartzComponent, QuartzComponentConstructor } from "./quartz/components/types"
import Banner from "./custom/components/banner"
import BasePath from "./custom/components/base-path"
import { colorGraphBySection, sectionColors } from "./custom/graph-colors"
import path from "node:path"
import { sortSections } from "./custom/explorer-order"
import { SummaryDescription } from "./custom/transformers/summary-description"
import { BrokenLinks } from "./custom/transformers/broken-links"
import { Viz } from "./custom/transformers/viz"
import VizRuntime from "./custom/components/viz-runtime"
import { NoteNav, Prereqs } from "./custom/components/note-nav"

// Engineering Vault customizations. This file is Quartz's sanctioned override entrypoint;
// our code lives here and under ./custom so `npx quartz upgrade` never touches it.

const config = await loadQuartzConfig()
export default config

// `summary` frontmatter feeds the page description (search snippets, link previews).
const descIdx = config.plugins.transformers.findIndex((t) => t.name === "Description")
config.plugins.transformers.splice(
  descIdx === -1 ? config.plugins.transformers.length : descIdx,
  0,
  SummaryDescription(),
)

// Links to notes that are not on the site render as dimmed text, not 404 links (after crawl-links).
config.plugins.transformers.push(BrokenLinks())
// ```viz blocks → widget mount points (vault-kit); VizRuntime below mounts them in the browser.
config.plugins.transformers.push(Viz())

const layout = await loadQuartzLayout()

// Explorer: open folders and curriculum order. sortFn is a function, which YAML cannot hold, so
// the plugin is registered without a layout slot in quartz.config.yaml and placed here.
const explorerReg = componentRegistry.get("explorer") ?? componentRegistry.get("Explorer")
if (!explorerReg)
  throw new Error("quartz.ts: the explorer plugin must be enabled in quartz.config.yaml")
const explorer = componentRegistry.instantiate(
  explorerReg.component as QuartzComponentConstructor,
  { folderDefaultState: "open", sortFn: sortSections } as any,
)

// Cover banner sits above the breadcrumbs/title on folder-notes (it renders nothing elsewhere).
const banner = Banner()
// Renders nothing; sets <body data-basepath> so plugin links work under /EngineeringVault.
const basePath = BasePath(config.configuration.baseUrl ?? "")

// Renders nothing; ships the vault-kit widget runtime and CSS.
const vizRuntime = VizRuntime()

const withBanner = (items: QuartzComponent[] | undefined) => [basePath, vizRuntime, banner, ...(items ?? [])]
const withExplorer = (items: QuartzComponent[] | undefined) => [...(items ?? []), explorer]

// "Сначала прочитай" (frontmatter `prereqs`) under the title and tags; previous / next note by
// `order` at the end of the note. Both render nothing on folder-notes and tag pages.
const prereqs = Prereqs()
const noteNav = NoteNav()
const withPrereqs = (items: QuartzComponent[]) => (items.includes(prereqs) ? items : [...items, prereqs])
const withNoteNav = (items: QuartzComponent[] | undefined) =>
  items?.includes(noteNav) ? items : [noteNav, ...(items ?? [])]

layout.defaults.beforeBody = withPrereqs(withBanner(layout.defaults.beforeBody))
layout.defaults.afterBody = withNoteNav(layout.defaults.afterBody)
layout.defaults.left = withExplorer(layout.defaults.left)
for (const [type, page] of Object.entries(layout.byPageType)) {
  if (type === "404") continue
  if (page.beforeBody === undefined || page.beforeBody.length > 0) {
    page.beforeBody = page.beforeBody
      ? withPrereqs(withBanner(page.beforeBody))
      : layout.defaults.beforeBody
  }
  // Page types resolve afterBody to [] when the config sets none; notes need the nav regardless.
  if (type === "content") page.afterBody = withNoteNav(page.afterBody)
  if (page.left === undefined || page.left.length > 0) {
    page.left = withExplorer(page.left ?? layout.defaults.left?.slice(0, -1))
  }
}

// Graph nodes coloured by section (folder-note `color`), as in the Obsidian graph.
const colors = sectionColors(path.join(process.cwd(), "content"))
const patched = new Set<QuartzComponent>()
const allSlots = [layout.defaults, ...Object.values(layout.byPageType)].flatMap((l: any) =>
  ["left", "right", "beforeBody", "afterBody"].flatMap((k) => (l?.[k] ?? []) as QuartzComponent[]),
)
for (const c of allSlots) {
  if (patched.has(c) || typeof c.afterDOMLoaded !== "string") continue
  if (!c.afterDOMLoaded.includes("global-graph")) continue
  colorGraphBySection(c, colors)
  patched.add(c)
}
if (patched.size === 0) throw new Error("quartz.ts: graph component not found in the layout")

// Quartz 5.0.0 bakes the layout into the PageTypeDispatcher emitter while loading the config,
// so swap that emitter for one built from the customized layout.
const dispatcherIdx = config.plugins.emitters.findIndex((e) => e.name === "PageTypeDispatcher")
if (dispatcherIdx === -1) throw new Error("quartz.ts: PageTypeDispatcher emitter not found")
config.plugins.emitters[dispatcherIdx] = PageTypes.PageTypeDispatcher({
  defaults: layout.defaults,
  byPageType: layout.byPageType,
})

export { layout }
