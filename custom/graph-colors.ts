import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import type { QuartzComponent } from "../quartz/components/types"

// Colour graph nodes by section, using each section folder-note's `color` frontmatter — the same
// colours as the Obsidian graph's colour groups (Vault/.obsidian/graph.json). The graph plugin has
// no option for this: its node colour is fixed (current / visited-or-tag / gray). We rewrite that one
// function in the plugin's browser script at build time. The pattern is structural, not tied to
// minified names; if a plugin update changes it, the build fails here instead of losing colours.

const NODE_COLOR =
  /function (\w+)\((\w+)\)\{var (\w+)=\2\.id===(\w+);return \3\?(\w+):(\w+)\.has\(\2\.id\)\|\|\2\.id\.startsWith\("tags\/"\)\?(\w+):(\w+)\}/

// Section slug (first path segment, as Quartz slugs it) → colour, read from <section>/index.md.
export function sectionColors(contentDir: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!existsSync(contentDir)) return out
  for (const entry of readdirSync(contentDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const index = path.join(contentDir, entry.name, "index.md")
    if (!existsSync(index)) continue
    const color = readFileSync(index, "utf8").match(/^color:\s*["']?(#[0-9a-fA-F]{3,8})["']?\s*$/m)?.[1]
    if (color) out[entry.name.replace(/\s+/g, "-")] = color
  }
  return out
}

export function colorGraphBySection(graph: QuartzComponent, colors: Record<string, string>) {
  const script = graph.afterDOMLoaded
  if (typeof script !== "string") throw new Error("graph-colors: graph script is not a string")
  const m = script.match(NODE_COLOR)
  if (!m)
    throw new Error(
      "graph-colors: the graph plugin's node colour function changed; update NODE_COLOR in custom/graph-colors.ts",
    )
  const [, fn, node, isCurrent, current, currentColor, , tagColor, grayColor] = m
  // Current page keeps the accent colour, tags keep theirs, every note takes its section's colour.
  const replacement =
    `function ${fn}(${node}){var ${isCurrent}=${node}.id===${current};` +
    `if(${isCurrent})return ${currentColor};if(${node}.id.startsWith("tags/"))return ${tagColor};` +
    `return (${JSON.stringify(colors)})[${node}.id.split("/")[0]]||${grayColor}}`
  graph.afterDOMLoaded = script.replace(NODE_COLOR, replacement)
}
