import type { Cell, Params, Scenario, Step } from "../types"

// A 40-turn travel-agent conversation run through the harness rules from
// Vault/AI and ML/LLM/Context Engineering.md: the window is a budget; tool results stay in history;
// context editing clears the oldest results (stub, last few kept, resets the prompt cache);
// sliding window drops old turns whole; summarization keeps decisions and constraints but not raw
// tool results, costs an LLM call and resets the cache; memory keeps facts outside the window.
// Token sizes are illustrative; the simulation is plain arithmetic over them.

const K = 1000
const SYSTEM = 2 * K
const TOOLS = 3 * K
const RESERVE = 4 * K // room for the answer
const USER = 100
const CALL = 50
const ASSISTANT = 300
const RESULT = { full: 8 * K, compact: 600 }
const STUB = 20
const SUMMARY = 1200
const MEMORY = 200
const KEEP_RESULTS = 3 // context editing keeps the last few call/result pairs
const KEEP_TURNS = 4 // summarization keeps the last N turns verbatim
const TRIGGER = 0.8 // compaction / clearing threshold, share of the window
const SNAPSHOTS = [1, 5, 12, 20, 30, 40]

type Fact = "budget" | "choice" | "details3"
const FACT_LABEL: Record<Fact, string> = {
  budget: "ограничения с 1-го хода: до $1500, двое, февраль",
  choice: "выбранный на 12-м ходу тур T-417",
  details3: "результат find_tours из 3-го хода (его можно перезапросить по id)",
}

interface Msg {
  turn: number
  kind: "user" | "call" | "result" | "assistant"
  tokens: number
  facts: Fact[]
  cleared?: boolean
}

type Event =
  | { kind: "edit"; n: number }
  | { kind: "slide"; n: number }
  | { kind: "summary"; n: number }
  | { kind: "overflow"; turn: number }

function describe(events: Event[]): string {
  if (!events.length) return "Ничего не сжималось: история просто растёт."
  const sum = (k: Event["kind"]) => events.filter((e) => e.kind === k).reduce((n, e) => n + ("n" in e ? e.n : 0), 0)
  const times = (k: Event["kind"]) => events.filter((e) => e.kind === k).length
  const parts: string[] = []
  if (times("edit"))
    parts.push(
      `Context editing сработал ${times("edit")}× и заменил заглушками ещё ${sum("edit")} старых результатов (вызовы остались, последние ${KEEP_RESULTS} результата целы).`,
    )
  if (times("slide")) parts.push(`Sliding window сработал ${times("slide")}×: выброшено самых старых ходов целиком — ${sum("slide")}.`)
  if (times("summary"))
    parts.push(
      `Compaction ${times("summary")}×: старые ходы заменены пересказом. Решения и ограничения в нём есть (их требует промпт пересказа), сырых результатов tools — нет. Каждый раз это лишний вызов LLM и сброс prompt cache.`,
    )
  const o = events.find((e) => e.kind === "overflow")
  if (o && o.kind === "overflow") parts.push(`На ходу ${o.turn} запрос перерос окно.`)
  return parts.join(" ")
}

interface Snapshot {
  turn: number
  msgs: Msg[]
  summary: Fact[] | null
  memory: Fact[]
  overflow: boolean
  events: Event[]
  llmCalls: number
  cacheResets: number
}

export const harnessScenario: Scenario = {
  id: "harness",
  title: "Harness: что остаётся в окне за 40 ходов",
  intro:
    "Агент подбирает тур 40 ходов подряд: на каждом ходу вызывает tool. Меняйте окно, формат результатов tools, стратегию сжатия, context editing и память — и смотрите, что модель ещё «помнит».",
  disclaimer:
    "Учебная модель: размеры в токенах условные, механика — как в заметке Context Engineering. Пороги (сжатие при 80% окна, sliding window — до 60%) тоже условные; keep = 3 — значение по умолчанию у Anthropic context editing. Каждая стратегия упрощена до своего главного эффекта.",
  params: [
    {
      id: "window",
      label: "Окно модели",
      type: "select",
      default: "128",
      options: [
        { value: "32", label: "32K" },
        { value: "128", label: "128K" },
        { value: "200", label: "200K" },
      ],
    },
    {
      id: "results",
      label: "Результат tool",
      type: "select",
      default: "full",
      options: [
        { value: "full", label: "полный JSON, ~8K" },
        { value: "compact", label: "только сигнал, ~0.6K" },
      ],
    },
    {
      id: "history",
      label: "Сжатие истории",
      type: "select",
      default: "sliding",
      options: [
        { value: "none", label: "нет" },
        { value: "sliding", label: "sliding window" },
        { value: "summary", label: "summarization (compaction)" },
      ],
    },
    { id: "editing", label: "Context editing (чистить старые результаты)", type: "toggle", default: false },
    { id: "memory", label: "Память вне окна (memory)", type: "toggle", default: false },
  ],
  panels: [
    { id: "window", label: "Окно, токены" },
    { id: "kept", label: "Модель видит" },
    { id: "lost", label: "Потеряно" },
    { id: "cost", label: "Цена" },
  ],
  build(p: Params): Step[] {
    const windowSize = Number(p.window) * K
    const snaps = simulate({
      windowSize,
      result: p.results === "compact" ? RESULT.compact : RESULT.full,
      history: String(p.history) as "none" | "sliding" | "summary",
      editing: Boolean(p.editing),
      memory: Boolean(p.memory),
    })

    return snaps.map((s, i): Step => {
      const parts = tally(s)
      const used = SYSTEM + TOOLS + parts.memory + parts.summary + parts.messages + parts.results + parts.stubs
      const share = used / windowSize
      const pct = (n: number) => `${(n / K).toFixed(1)}K`
      const windowCells: (Cell | string)[] = [
        `system ${pct(SYSTEM)} · tools ${pct(TOOLS)}`,
        ...(parts.memory ? [{ text: `memory ${pct(parts.memory)}`, tone: "accent" as const }] : []),
        ...(parts.summary ? [{ text: `summary ${pct(parts.summary)}`, tone: "accent" as const }] : []),
        `диалог ${pct(parts.messages)} (${parts.turns} ход.)`,
        { text: `результаты tools ${pct(parts.results)}`, tone: parts.results > windowSize * 0.4 ? "warn" : undefined },
        ...(parts.stubs ? [{ text: `заглушки вместо результатов ${pct(parts.stubs)}`, tone: "muted" as const }] : []),
        s.overflow
          ? { text: `не влезает: ${pct(used + RESERVE)} > ${pct(windowSize)}`, tone: "bad" }
          : { text: `занято ${Math.round(share * 100)}% + резерв на ответ ${pct(RESERVE)}`, tone: share > TRIGGER ? "warn" : "ok" },
      ]

      const seen = visible(s)
      const kept: Cell[] = (Object.keys(FACT_LABEL) as Fact[])
        .filter((f) => seen.has(f))
        .map((f) => ({ text: FACT_LABEL[f], tone: "ok" }))
      const lost: Cell[] = (Object.keys(FACT_LABEL) as Fact[])
        .filter((f) => !seen.has(f) && introduced(f) <= s.turn)
        .map((f) => ({ text: FACT_LABEL[f], tone: f === "details3" ? "muted" : "bad" }))
      if (s.overflow) lost.unshift({ text: "запрос отклонён: агент не отвечает", tone: "bad" })

      const cost: (Cell | string)[] = [
        `вход этого хода ≈ ${pct(used)} токенов`,
        ...(s.llmCalls ? [{ text: `доп. вызовов LLM на пересказ: ${s.llmCalls}`, tone: "warn" as const }] : []),
        ...(s.cacheResets ? [{ text: `сбросов prompt cache: ${s.cacheResets}`, tone: "warn" as const }] : []),
        ...(used >= 50 * K && !s.overflow
          ? [{ text: "длинный вход: чем он длиннее, тем хуже модель использует факты из середины (context rot, lost in the middle)", tone: "warn" as const }]
          : []),
      ]

      const prev = i > 0 ? snaps[i - 1].turn : 0
      const events = s.overflow && !s.events.length ? "Агент стоит: каждый следующий запрос отклоняется." : describe(s.events)
      return {
        title: `Ход ${s.turn}`,
        text: (s.turn === 1 ? intro1(Boolean(p.memory)) + " " : `Ходы ${prev + 1}–${s.turn}: `) + events + (s.overflow && !s.events.length ? "" : verdict(s, seen, p.history !== "none" || Boolean(p.editing))),
        panels: { window: windowCells, kept: kept.length ? kept : [{ text: "ничего из ключевого", tone: "muted" }], lost, cost },
      }
    })
  },
}

function intro1(memory: boolean) {
  return (
    "Пользователь задаёт ограничения: до $1500, двое взрослых, февраль. Агент вызывает find_tours." +
    (memory ? " Память включена: агент сохраняет ограничения отдельной записью вне истории." : "")
  )
}

function introduced(f: Fact) {
  return f === "choice" ? 12 : f === "details3" ? 3 : 1
}

function verdict(s: Snapshot, seen: Set<Fact>, compresses: boolean) {
  if (s.overflow)
    return compresses
      ? " Последние ходы с полными результатами tools не влезают в окно даже со сжатием — следующий запрос отклонён. Нужны компактные результаты tools."
      : " Без сжатия история перерастает окно — следующий запрос просто не влезает."
  if (s.turn >= 12 && !seen.has("budget"))
    return " Ограничения с 1-го хода выпали из окна — агент может предложить тур дороже бюджета."
  if (s.turn >= 12 && !seen.has("choice")) return " Выбранный тур потерян — агенту придётся переспрашивать."
  return ""
}

function simulate(o: {
  windowSize: number
  result: number
  history: "none" | "sliding" | "summary"
  editing: boolean
  memory: boolean
}): Snapshot[] {
  const msgs: Msg[] = []
  let summary: Fact[] | null = null
  const memory: Fact[] = o.memory ? ["budget"] : []
  let overflow = false
  let llmCalls = 0
  let cacheResets = 0
  let events: Event[] = []
  const out: Snapshot[] = []
  const fixed = () => SYSTEM + TOOLS + (memory.length ? MEMORY : 0) + (summary ? SUMMARY : 0)
  const total = () => fixed() + msgs.reduce((n, m) => n + (m.cleared ? STUB : m.tokens), 0)
  const limit = o.windowSize * TRIGGER

  for (let turn = 1; turn <= 40; turn++) {
    if (!overflow) {
      msgs.push({ turn, kind: "user", tokens: USER, facts: turn === 1 ? ["budget"] : [] })
      msgs.push({ turn, kind: "call", tokens: CALL, facts: [] })
      msgs.push({ turn, kind: "result", tokens: o.result, facts: turn === 3 ? ["details3"] : [] })
      // The agent names the chosen id in its reply, so it survives a summary (note's advice).
      msgs.push({ turn, kind: "assistant", tokens: ASSISTANT, facts: turn === 12 ? ["choice"] : [] })

      if (o.editing && total() > limit) {
        const results = msgs.filter((m) => m.kind === "result" && !m.cleared)
        const old = results.slice(0, Math.max(0, results.length - KEEP_RESULTS))
        if (old.length) {
          old.forEach((m) => (m.cleared = true))
          cacheResets++
          events.push({ kind: "edit", n: old.length })
        }
      }
      if (total() > limit) {
        if (o.history === "sliding") {
          let dropped = 0
          while (total() > o.windowSize * 0.6 && msgs.length > 4) {
            const t = msgs[0].turn
            while (msgs.length && msgs[0].turn === t) msgs.shift()
            dropped++
          }
          cacheResets++ // the history prefix changed
          events.push({ kind: "slide", n: dropped })
        } else if (o.history === "summary") {
          const cut = msgs.findIndex((m) => m.turn > turn - KEEP_TURNS)
          if (cut > 0) {
            const old = msgs.splice(0, cut)
            const keepFacts: Set<Fact> = new Set<Fact>(summary ?? [])
            for (const m of old) if (m.kind !== "result") m.facts.forEach((f) => keepFacts.add(f))
            summary = Array.from(keepFacts)
            llmCalls++
            cacheResets++
            events.push({ kind: "summary", n: new Set(old.map((m) => m.turn)).size })
          }
        }
      }
      if (total() + RESERVE > o.windowSize) {
        overflow = true
        events.push({ kind: "overflow", turn })
      }
    }
    if (SNAPSHOTS.includes(turn)) {
      out.push({ turn, msgs: msgs.map((m) => ({ ...m })), summary: summary && [...summary], memory: [...memory], overflow, events, llmCalls, cacheResets })
      events = []
    }
  }
  return out
}

function tally(s: Snapshot) {
  let messages = 0
  let results = 0
  let stubs = 0
  for (const m of s.msgs) {
    if (m.kind !== "result") messages += m.tokens
    else if (m.cleared) stubs += STUB
    else results += m.tokens
  }
  return {
    memory: s.memory.length ? MEMORY : 0,
    summary: s.summary ? SUMMARY : 0,
    messages,
    results,
    stubs,
    turns: new Set(s.msgs.map((m) => m.turn)).size,
  }
}

function visible(s: Snapshot): Set<Fact> {
  const seen = new Set<Fact>([...s.memory, ...(s.summary ?? [])])
  if (s.overflow) return new Set()
  for (const m of s.msgs) if (!m.cleared) m.facts.forEach((f) => seen.add(f))
  return seen
}
