import type { Root } from "mdast"
import { visit } from "unist-util-visit"
import type { QuartzTransformerPlugin } from "../../quartz/plugins/types"

// ```viz blocks (vault-kit widgets) become <div class="vk-mount" data-viz="<source>">; the VizRuntime
// component mounts them in the browser. In Obsidian the vault-kit plugin renders the same block.
export const Viz: QuartzTransformerPlugin = () => ({
  name: "Viz",
  markdownPlugins() {
    return [
      () => (tree: Root) => {
        visit(tree, "code", (node, index, parent) => {
          if (node.lang !== "viz" || !parent || index === undefined) return
          parent.children[index] = {
            type: "vkViz",
            data: {
              hName: "div",
              hProperties: { className: ["vk-mount"], "data-viz": node.value },
              hChildren: [{ type: "text", value: "Интерактивная схема загружается…" }],
            },
          } as any
        })
      },
    ]
  },
})
