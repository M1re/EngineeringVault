import type {
  QuartzComponent,
  QuartzComponentConstructor,
} from "../../quartz/components/types"

// Community plugins (explorer, graph, search) build links as `document.body.dataset.basepath + slug`.
// Quartz 5.0.0 core does not set `data-basepath` on <body>, so on a sub-path deploy
// (M1re.github.io/EngineeringVault) their links point at the domain root and 404.
// This renders nothing; its head script stamps the attribute onto <body> as soon as the parser
// creates it, before any body script runs.
export default ((baseUrl: string) => {
  const slash = baseUrl.indexOf("/")
  const basePath = slash === -1 ? "" : "/" + baseUrl.slice(slash + 1).replace(/^\/+|\/+$/g, "")

  const BasePath: QuartzComponent = () => null
  BasePath.beforeDOMLoaded = `(() => {
  const basePath = ${JSON.stringify(basePath)}
  const stamp = () => {
    if (!document.body) return false
    if (document.body.dataset.basepath === undefined) document.body.dataset.basepath = basePath
    return true
  }
  // SPA navigation morphs <body> to the new page, whose markup has no data-basepath; re-stamp it.
  // This listener is registered in <head>, so it runs before the plugins' own "nav" handlers.
  document.addEventListener("nav", stamp)
  if (stamp()) return
  const observer = new MutationObserver(() => { if (stamp()) observer.disconnect() })
  observer.observe(document.documentElement, { childList: true })
})()`
  return BasePath
}) satisfies QuartzComponentConstructor<string>
