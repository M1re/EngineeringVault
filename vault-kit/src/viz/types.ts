// A widget is a scenario: a pure function from parameters to a list of steps. Nothing is simulated
// at runtime — every step's state is written by hand from verified facts (`.notes-work/viz-*`), and
// parameters only pick which branch of the story is shown. That keeps the widget as checkable as prose.

export type ParamValue = boolean | number | string

export type Param =
  | { id: string; label: string; type: "toggle"; default: boolean; hint?: string }
  | { id: string; label: string; type: "select"; default: string; options: { value: string; label: string }[]; hint?: string }
  | { id: string; label: string; type: "range"; default: number; min: number; max: number; step: number; unit?: string; hint?: string }

export type Params = Record<string, ParamValue>

// One cell of a panel: a line of state. `tone` colours it; `changed` marks what this step changed.
export interface Cell {
  text: string
  tone?: "accent" | "ok" | "warn" | "bad" | "muted"
  changed?: boolean
}

export interface Panel {
  id: string
  label: string
}

export interface Step {
  title: string
  text: string // what happens and why, 1–3 sentences (Russian, terms in English)
  line?: number // 1-based line of `code` to highlight
  panels: Record<string, (Cell | string)[]>
}

export interface Scenario {
  id: string
  title: string
  intro: string
  disclaimer?: string // e.g. "illustrative data"
  code?: { lang: string; lines: string[] | ((params: Params) => string[]) } // lines may depend on params
  params: Param[]
  panels: Panel[]
  build(params: Params): Step[]
}
