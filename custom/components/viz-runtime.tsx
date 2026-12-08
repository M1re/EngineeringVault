import { buildSync } from "esbuild"
import { readFileSync } from "node:fs"
import path from "node:path"
import type { QuartzComponent, QuartzComponentConstructor } from "../../quartz/components/types"

// Ships the vault-kit widget runtime (vault-kit/src/site/main.ts, bundled here at build time) and
// its CSS on every page. Renders nothing itself; see custom/transformers/viz.ts.
const root = process.cwd()
const bundle = buildSync({
  entryPoints: [path.join(root, "vault-kit/src/site/main.ts")],
  bundle: true,
  write: false,
  format: "iife",
  target: "es2020",
  minify: true,
  legalComments: "none",
}).outputFiles[0].text

export default (() => {
  const VizRuntime: QuartzComponent = () => null
  VizRuntime.afterDOMLoaded = bundle
  VizRuntime.css = readFileSync(path.join(root, "vault-kit/src/viz/viz.css"), "utf8")
  return VizRuntime
}) satisfies QuartzComponentConstructor
