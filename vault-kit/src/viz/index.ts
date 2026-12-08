import { parseSpec, render } from "./render"
import type { Scenario } from "./types"
import { asyncScenario } from "./scenarios/async-await"
import { harnessScenario } from "./scenarios/harness"
import { ragScenario } from "./scenarios/rag"

// Every scenario a note can embed with a ```viz block (`scenario: <id>`).
export const SCENARIOS: Record<string, Scenario> = Object.fromEntries(
  [asyncScenario, ragScenario, harnessScenario].map((s) => [s.id, s]),
)

// Render the widget described by a ```viz block's source into `el`. Shared by both hosts.
export function mount(el: HTMLElement, source: string) {
  const spec = parseSpec(source)
  const scenario = SCENARIOS[spec.scenario]
  if (!scenario) {
    el.classList.add("vk-viz", "vk-error")
    el.textContent = `viz: неизвестный сценарий "${spec.scenario}". Есть: ${Object.keys(SCENARIOS).join(", ")}`
    return
  }
  render(el, scenario, spec.params)
}
