import type { Cell, Param, Params, ParamValue, Scenario, Step } from "./types"

// Framework-free DOM renderer shared by the Obsidian plugin and the site. Colours come from the
// host theme's CSS variables (Quartz or Obsidian), so it fits both, dark and light.

const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag)
  if (cls) el.className = cls
  if (text !== undefined) el.textContent = text
  return el
}

const asCell = (c: Cell | string): Cell => (typeof c === "string" ? { text: c } : c)

export function render(root: HTMLElement, scenario: Scenario, overrides: Params) {
  const params: Params = {}
  for (const p of scenario.params) params[p.id] = coerce(p, overrides[p.id] ?? p.default)

  let steps: Step[] = []
  let index = 0
  let timer: number | null = null

  root.replaceChildren()
  root.classList.add("vk-viz")

  const header = h("div", "vk-head")
  header.append(h("div", "vk-title", scenario.title), h("div", "vk-intro", scenario.intro))
  if (scenario.disclaimer) header.append(h("div", "vk-disclaimer", scenario.disclaimer))

  const controls = h("div", "vk-params")
  for (const p of scenario.params) controls.append(paramControl(p))

  const nav = h("div", "vk-nav")
  const prev = h("button", "vk-btn", "◀")
  const play = h("button", "vk-btn", "▶ авто")
  const next = h("button", "vk-btn", "▶")
  const reset = h("button", "vk-btn", "⟲")
  const counter = h("span", "vk-counter")
  prev.title = "Предыдущий шаг (←)"
  next.title = "Следующий шаг (→)"
  reset.title = "В начало"
  nav.append(prev, next, play, reset, counter)

  const body = h("div", "vk-body")
  const codeBox = h("pre", "vk-code")
  const panelsBox = h("div", "vk-panels")
  const stepBox = h("div", "vk-step")
  if (scenario.code) body.append(codeBox)
  body.append(panelsBox)

  root.append(header, controls, nav, stepBox, body)
  root.tabIndex = 0

  function rebuild() {
    steps = scenario.build({ ...params })
    index = Math.min(index, steps.length - 1)
    draw()
  }

  function draw() {
    const step = steps[index]
    const before = index > 0 ? steps[index - 1] : null
    counter.textContent = `шаг ${index + 1} / ${steps.length}`
    prev.disabled = index === 0
    next.disabled = index === steps.length - 1

    stepBox.replaceChildren(h("div", "vk-step-title", step.title), h("div", "vk-step-text", step.text))

    if (scenario.code) {
      const lines = typeof scenario.code.lines === "function" ? scenario.code.lines({ ...params }) : scenario.code.lines
      codeBox.replaceChildren(
        ...lines.map((line, i) => {
          const row = h("div", "vk-line" + (step.line === i + 1 ? " vk-line-active" : ""))
          row.append(h("span", "vk-ln", String(i + 1)), h("span", "vk-lc", line || " "))
          return row
        }),
      )
    }

    panelsBox.replaceChildren(
      ...scenario.panels.map((panel) => {
        const box = h("div", "vk-panel")
        box.append(h("div", "vk-panel-label", panel.label))
        const cells = (step.panels[panel.id] ?? []).map(asCell)
        const prevTexts = new Set((before?.panels[panel.id] ?? []).map((c) => asCell(c).text))
        if (!cells.length) box.append(h("div", "vk-cell vk-empty", "—"))
        for (const c of cells) {
          const changed = c.changed ?? (before !== null && !prevTexts.has(c.text))
          box.append(h("div", `vk-cell${c.tone ? " vk-" + c.tone : ""}${changed ? " vk-changed" : ""}`, c.text))
        }
        return box
      }),
    )
  }

  function go(i: number) {
    index = Math.max(0, Math.min(steps.length - 1, i))
    draw()
  }

  function stop() {
    if (timer !== null) window.clearInterval(timer)
    timer = null
    play.textContent = "▶ авто"
  }

  prev.onclick = () => (stop(), go(index - 1))
  next.onclick = () => (stop(), go(index + 1))
  reset.onclick = () => (stop(), go(0))
  play.onclick = () => {
    if (timer !== null) return stop()
    if (index === steps.length - 1) go(0)
    play.textContent = "⏸ пауза"
    timer = window.setInterval(() => (index >= steps.length - 1 ? stop() : go(index + 1)), 2200)
  }
  root.onkeydown = (e) => {
    if (e.key === "ArrowRight") (stop(), go(index + 1), e.preventDefault())
    if (e.key === "ArrowLeft") (stop(), go(index - 1), e.preventDefault())
  }

  function paramControl(p: Param) {
    const wrap = h("label", "vk-param")
    if (p.hint) wrap.title = p.hint
    const label = h("span", "vk-param-label", p.label)
    if (p.type === "toggle") {
      const input = h("input")
      input.type = "checkbox"
      input.checked = params[p.id] as boolean
      input.onchange = () => ((params[p.id] = input.checked), stop(), (index = 0), rebuild())
      wrap.append(input, label)
    } else if (p.type === "select") {
      const sel = h("select")
      for (const o of p.options) {
        const opt = h("option", undefined, o.label)
        opt.value = o.value
        sel.append(opt)
      }
      sel.value = String(params[p.id])
      sel.onchange = () => ((params[p.id] = sel.value), stop(), (index = 0), rebuild())
      wrap.append(label, sel)
    } else {
      const input = h("input")
      input.type = "range"
      input.min = String(p.min)
      input.max = String(p.max)
      input.step = String(p.step)
      input.value = String(params[p.id])
      const out = h("span", "vk-param-value", `${params[p.id]}${p.unit ?? ""}`)
      input.oninput = () => {
        params[p.id] = Number(input.value)
        out.textContent = `${input.value}${p.unit ?? ""}`
        stop()
        rebuild()
      }
      wrap.append(label, input, out)
    }
    return wrap
  }

  rebuild()
}

function coerce(p: Param, v: ParamValue): ParamValue {
  if (p.type === "toggle") return v === true || v === "true"
  if (p.type === "range") {
    const n = Number(v)
    return Number.isFinite(n) ? Math.max(p.min, Math.min(p.max, n)) : p.default
  }
  return p.options.some((o) => o.value === String(v)) ? String(v) : p.default
}

// Parse a ```viz block: `scenario: <id>` plus `<param>: <value>` lines that override defaults.
export function parseSpec(source: string): { scenario: string; params: Params } {
  const params: Params = {}
  let scenario = ""
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim()
    const m = line.match(/^([\w-]+)\s*:\s*(.+)$/)
    if (!m) continue
    const value = m[2].trim().replace(/^["']|["']$/g, "")
    if (m[1] === "scenario") scenario = value
    else params[m[1]] = value === "true" ? true : value === "false" ? false : isNaN(Number(value)) ? value : Number(value)
  }
  return { scenario, params }
}
