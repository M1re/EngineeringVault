import type { Element, Root } from "hast"
import { visit } from "unist-util-visit"
import type { QuartzTransformerPlugin } from "../../quartz/plugins/types"

// Wikilinks to notes that are not on the site — roadmap notes not written yet, or notes kept
// private with `publish: false` — would otherwise render as normal links that 404, and add dead
// edges to the graph. Render them as dimmed, non-clickable text instead (Quartz styles
// `a.internal.broken`). Runs after crawl-links has resolved every link to a full slug, which is
// why the obsidian-flavored-markdown `disableBrokenWikilinks` option (it checks before
// resolution) cannot be used: it marks every short `[[Note]]` link broken.
export const BrokenLinks: QuartzTransformerPlugin = () => ({
  name: "BrokenLinks",
  htmlPlugins(ctx) {
    return [
      () => (tree: Root, file) => {
        const existing = new Set<string>(ctx.allSlugs as string[])
        const dead = new Set<string>()
        visit(tree, "element", (node: Element) => {
          if (node.tagName !== "a") return
          const slug = node.properties?.["data-slug"]
          if (typeof slug !== "string" || existing.has(slug)) return
          dead.add(slug.replace(/\/index$/, "/"))
          delete node.properties.href
          delete node.properties["data-slug"]
          node.properties.className = ["internal", "broken"]
          node.properties.title = "Заметка ещё не опубликована"
        })
        if (dead.size && Array.isArray(file.data.links)) {
          file.data.links = file.data.links.filter((l) => !dead.has(l as string))
        }
      },
    ]
  },
})
