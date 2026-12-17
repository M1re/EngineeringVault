#!/usr/bin/env node
// Smoke-test the built site in a real browser, the way readers see it: under the GitHub Pages
// sub-path, with the graph, explorer, search and client-side navigation all running.
// It exists because those broke silently for months (plugins fetched data from the domain root).
//   npm run smoke                       → builds nothing; serves public/ locally and tests it
//   npm run smoke -- --url https://m1re.github.io/EngineeringVault   → tests the live site
// Needs Playwright's Chromium: `npx playwright install chromium`.

import { chromium } from "playwright"
import { BASE, serve } from "./site-server.mjs"

const urlArg = process.argv.indexOf("--url")
let server = null
let root
if (urlArg !== -1) {
  root = process.argv[urlArg + 1].replace(/\/$/, "")
} else {
  server = await serve(8091)
  root = `http://127.0.0.1:8091${BASE}`
}
const basePath = new URL(root + "/").pathname.replace(/\/$/, "")
const origin = new URL(root).origin

// Pages to open: home, a section folder-note, a deep concept note. A slug that moved fails loudly.
// Folder-notes have no graph in the layout, so only concept notes are checked for one.
const PAGES = [
  { slug: "", graph: false },
  { slug: "AI-and-ML/", graph: false },
  { slug: "AI-and-ML/Retrieval/Vector-Search", graph: true },
  { slug: "Programming/Runtime/Garbage-Collection", graph: true, mermaid: true, nav: true },
  // The ```viz widget check (viz: true) is off: no note has a viz block right now. Put it back on a
  // page that has one when a rewritten note gets a widget.
]
const NAV_FROM = "AI-and-ML/Retrieval/Vector-Search"
const SEARCH_TERM = "pgvector"

const failures = []
const fail = (page, msg) => failures.push(`${page || "/"}: ${msg}`)

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1500, height: 950 } })

async function open(slug) {
  const page = await context.newPage()
  const errors = []
  const bad = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()))
  page.on("response", (r) => {
    if (r.url().startsWith(origin) && r.status() >= 400) bad.push(`${r.status()} ${r.url()}`)
  })
  const res = await page.goto(`${root}/${slug}`, { waitUntil: "networkidle" })
  if (!res || res.status() >= 400) fail(slug, `HTTP ${res?.status()}`)
  return { page, errors, bad }
}

async function checkPage({ slug, graph, mermaid, viz, nav }) {
  const { page, errors, bad } = await open(slug)

  const bp = await page.evaluate(() => document.body.dataset.basepath)
  if (bp !== basePath) fail(slug, `body[data-basepath] is ${JSON.stringify(bp)}, want "${basePath}"`)

  // Explorer: built from contentIndex.json in the browser; empty when that fetch fails.
  await page.waitForSelector(".explorer a", { timeout: 10000 }).catch(() => {})
  const links = await page.$$eval(".explorer a", (as) => as.map((a) => a.getAttribute("href") ?? ""))
  if (links.length < 20) fail(slug, `explorer shows ${links.length} links (data not loaded?)`)
  const off = links.filter((h) => h.startsWith("/") && !h.startsWith(basePath + "/"))
  if (off.length) fail(slug, `explorer links miss the base path, e.g. ${off[0]}`)

  // Graph: a canvas appears only when the graph loaded its data.
  if (graph) {
    const canvas = await page.waitForSelector(".graph canvas", { timeout: 10000 }).catch(() => null)
    if (!canvas) fail(slug, "graph did not render a canvas")
  }

  // Mermaid: the client script replaces each code block with an <svg> diagram.
  if (mermaid) {
    const svg = await page.waitForSelector(".mermaid svg, pre.mermaid svg, code.mermaid svg", { timeout: 15000 }).catch(() => null)
    if (!svg) fail(slug, "mermaid diagram did not render an <svg>")
  }

  // vault-kit widget: mounted from a ```viz block, and stepping forward changes the step.
  if (viz) {
    const ok = await page.waitForSelector(".vk-viz .vk-panel", { timeout: 10000 }).catch(() => null)
    if (!ok) fail(slug, "viz widget did not mount")
    else {
      const before = await page.$eval(".vk-viz .vk-counter", (e) => e.textContent)
      await page.click(".vk-viz .vk-nav button:nth-child(2)")
      const after = await page.$eval(".vk-viz .vk-counter", (e) => e.textContent)
      if (before === after) fail(slug, `viz "next" did not advance (${before})`)
    }
  }

  // Previous / next note and "Сначала прочитай": links must stay under the base path.
  if (nav) {
    const navLinks = await page.$$eval(".note-nav a", (as) => as.map((a) => a.href))
    if (!navLinks.length) fail(slug, "no previous/next note links")
  }
  const curriculum = await page.$$eval(".note-nav a, .note-prereqs a", (as) => as.map((a) => a.href))
  const offBase = curriculum.filter((h) => !h.startsWith(root + "/"))
  if (offBase.length) fail(slug, `prev/next or prereq link leaves the site: ${offBase[0]}`)

  if (bad.length) fail(slug, `failed requests: ${bad.slice(0, 3).join("; ")}`)
  if (errors.length) fail(slug, `console errors: ${errors.slice(0, 2).join(" | ").slice(0, 300)}`)
  await page.close()
}

async function checkSearch() {
  const { page, errors } = await open(NAV_FROM)
  const INPUT = "input.search-bar, #search-bar, input[placeholder*='Search']"
  const BUTTON = ".search-button, button.search, [aria-label='Search']"
  // The button's handler is attached by a page script; on a slow runner the first click can land
  // before that. Retry, then fall back to the Ctrl+K shortcut, before calling it broken.
  let input = null
  let clickError = ""
  for (let attempt = 0; attempt < 3 && !input; attempt++) {
    await page.locator(BUTTON).first().click({ timeout: 5000 }).catch((e) => (clickError = e.message.split("\n")[0]))
    input = await page.waitForSelector(INPUT, { state: "visible", timeout: 3000 }).catch(() => null)
  }
  if (!input) {
    await page.keyboard.press("Control+k")
    input = await page.waitForSelector(INPUT, { state: "visible", timeout: 3000 }).catch(() => null)
  }
  if (!input) {
    const buttons = await page.$$eval(BUTTON, (els) => els.map((e) => `${e.tagName}.${e.className}`).join(", "))
    return fail("search", `search input did not open (buttons: ${buttons || "none"}; click: ${clickError || "ok"})`)
  }
  await input.type(SEARCH_TERM, { delay: 20 })
  await page.waitForTimeout(800)
  const hrefs = await page.$$eval("#results-container a, .result-card", (as) =>
    as.map((a) => a.getAttribute("href") ?? a.dataset.slug ?? ""),
  )
  if (!hrefs.length) fail("search", `no results for "${SEARCH_TERM}"`)
  else if (hrefs.some((h) => h.startsWith("/") && !h.startsWith(basePath + "/")))
    fail("search", `result links miss the base path, e.g. ${hrefs[0]}`)
  if (errors.length) fail("search", `console errors: ${errors[0].slice(0, 200)}`)
  await page.close()
}

async function checkNavigation() {
  const { page, errors } = await open(NAV_FROM)
  const target = await page.$(".explorer a[href*='Chunking']")
  if (!target) return fail("navigation", "explorer has no link to Chunking")
  await target.click()
  await page.waitForURL(/Chunking/, { timeout: 10000 }).catch(() => {})
  if (!/Chunking/.test(page.url())) return fail("navigation", `click did not navigate (at ${page.url()})`)
  await page.waitForTimeout(500)
  const title = await page.title()
  if (!/Chunking/i.test(title ?? "")) fail("navigation", `page title after navigation is "${title}"`)
  const bp = await page.evaluate(() => document.body.dataset.basepath)
  if (bp !== basePath) fail("navigation", "data-basepath lost after client-side navigation")
  const links = await page.$$eval(".explorer a", (as) => as.length)
  if (links < 20) fail("navigation", "explorer empty after client-side navigation")
  if (errors.length) fail("navigation", `console errors: ${errors[0].slice(0, 200)}`)
  await page.close()
}

try {
  for (const p of PAGES) await checkPage(p)
  await checkSearch()
  await checkNavigation()
} finally {
  await browser.close()
  server?.close()
}

for (const f of failures) console.log(`FAIL ${f}`)
console.log(`\nsmoke-test: ${root} — ${failures.length ? `${failures.length} failure(s)` : "all checks passed"}.`)
process.exit(failures.length ? 1 : 0)
