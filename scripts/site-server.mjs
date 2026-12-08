#!/usr/bin/env node
// Serve the built site (public/) under the same sub-path as GitHub Pages, so path bugs that only show
// on a sub-path deploy (assets fetched from the domain root) show up locally and in CI too.
// Extensionless URLs fall back to `.html` and folders to `index.html`, as GitHub Pages does.
//   node scripts/site-server.mjs [port]      → http://localhost:<port>/EngineeringVault/

import { createServer } from "node:http"
import { existsSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
export const PUBLIC = path.join(ROOT, "public")
export const BASE = "/" + (readFileSync(path.join(ROOT, "quartz.config.yaml"), "utf8")
  .match(/^\s*baseUrl:\s*(\S+)/m)?.[1] ?? "").split("/").slice(1).join("/")

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".ico": "image/x-icon",
  ".xml": "application/xml", ".txt": "text/plain; charset=utf-8", ".woff2": "font/woff2",
}

// Map a URL path to a file in public/, the way GitHub Pages resolves it; null when it would 404.
export function resolveFile(urlPath) {
  let p = decodeURIComponent(urlPath.split(/[?#]/)[0])
  if (BASE !== "/" && !(p === BASE || p.startsWith(BASE + "/"))) return null
  p = p.slice(BASE.length) || "/"
  const file = path.join(PUBLIC, p)
  if (!file.startsWith(PUBLIC)) return null
  const candidates = p.endsWith("/")
    ? [path.join(file, "index.html")]
    : [file, file + ".html", path.join(file, "index.html")]
  return candidates.find((c) => existsSync(c) && statSync(c).isFile()) ?? null
}

export function serve(port = 8090) {
  const server = createServer((req, res) => {
    const file = resolveFile(req.url ?? "/")
    if (!file) {
      res.writeHead(404, { "content-type": "text/plain" })
      return res.end("404")
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" })
    res.end(readFileSync(file))
  })
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] ?? 8090)
  await serve(port)
  console.log(`site-server: http://localhost:${port}${BASE}/`)
}
