import type { Cell, Params, Scenario, Step } from "../types"

// RAG over a five-tour catalogue. Scores are hand-set to show the mechanics described in the notes
// (Chunking: context for a chunk; Hybrid Search / Rank Fusion: RRF with k = 60; Reranking:
// cross-encoder re-scores candidates; RAG: answer only from context; LLM Fundamentals: lost in the
// middle). Only RRF is computed; everything else is a fixed, illustrative table.

type ChunkId = string
interface Ranked { id: ChunkId; score: number }
interface Case {
  vector: Ranked[]
  bm25: Ranked[]
  rerank: Record<ChunkId, number>
  complete: ChunkId[] // chunks that alone answer the question
  partial: ChunkId[] // chunks with part of the answer
  decoy: ChunkId[] // relevant-looking chunks that answer a different question
  partialWhy?: string // what is missing when only partial chunks reach the context
}

const CHUNKS: Record<"small" | "tour", Record<ChunkId, string>> = {
  small: {
    A1: "Исландия зимой — 7 ночей, Рейкьявик",
    A2: "Февраль: треккинг по леднику с гидом",
    A3: "Ночные выезды на северное сияние",
    B1: "Исландия летом — кольцевая дорога",
    B2: "Июль: водопады и киты",
    B3: "Треккинг в долине Ландманналаугар",
    C1: "Лапландия в феврале — Финляндия",
    C2: "Хаски, снегоходы, северное сияние",
    D1: "Канары зимой — Тенерифе",
    D2: "+22 °C с декабря по март, пляжи",
    E1: "Шотландия — хайкинг по Хайлендс, май–сентябрь",
  },
  tour: {
    A: "Исландия зимой: февраль, треккинг по леднику с гидом, северное сияние, 7 ночей",
    B: "Исландия летом: июль, кольцевая дорога, водопады, треккинг в Ландманналаугаре",
    C: "Лапландия в феврале: Финляндия, хаски, снегоходы, северное сияние",
    D: "Канары зимой: Тенерифе, +22 °C с декабря по март, пляжи",
    E: "Шотландия: хайкинг по Хайлендс, май–сентябрь",
  },
}

const QUERIES = {
  trek: "треккинг в Исландии в феврале",
  warm: "куда поехать погреться зимой",
}

const r = (pairs: [ChunkId, number][]): Ranked[] => pairs.map(([id, score]) => ({ id, score }))

const CASES: Record<string, Case> = {
  "trek/small": {
    vector: r([["B3", 0.82], ["A2", 0.8], ["A1", 0.74], ["B1", 0.72], ["C1", 0.66], ["C2", 0.52], ["E1", 0.5]]),
    bm25: r([["A2", 7.1], ["C1", 4.2], ["B3", 4.0], ["A1", 3.6], ["B1", 3.6]]),
    rerank: { A2: 0.71, A1: 0.62, B3: 0.55, B1: 0.35, C1: 0.3, C2: 0.12, E1: 0.08 },
    complete: [],
    partial: ["A2"],
    decoy: ["B3", "B1"],
    partialWhy:
      "Февральский треккинг найден, но в куске нет страны. Честный ответ — «есть тур с треккингом в феврале, но страну по найденному не подтвердить». Лечится нарезкой: добавьте заголовок тура в каждый chunk (Context for a Chunk).",
  },
  "trek/tour": {
    vector: r([["A", 0.86], ["B", 0.81], ["C", 0.7], ["E", 0.55], ["D", 0.41]]),
    bm25: r([["A", 8.3], ["B", 4.4], ["C", 3.9]]),
    rerank: { A: 0.93, B: 0.41, C: 0.22, E: 0.1, D: 0.05 },
    complete: ["A"],
    partial: [],
    decoy: ["B"],
  },
  "warm/small": {
    vector: r([["D2", 0.79], ["D1", 0.77], ["C1", 0.55], ["A1", 0.54], ["E1", 0.4], ["B2", 0.38]]),
    bm25: r([["A1", 3.2], ["D1", 3.2]]),
    rerank: { D2: 0.88, D1: 0.84, A1: 0.12, C1: 0.1, E1: 0.06, B2: 0.05 },
    complete: ["D1"],
    partial: ["D2"],
    decoy: ["A1"],
    partialWhy:
      "Нашлось «+22 °C с декабря по март», но куда ехать — в соседнем куске «Канары зимой». Без заголовка тура модель не назовёт место. Лечится нарезкой: заголовок тура в каждый chunk (Context for a Chunk).",
  },
  "warm/tour": {
    vector: r([["D", 0.83], ["C", 0.52], ["A", 0.51], ["E", 0.38], ["B", 0.3]]),
    bm25: r([["A", 3.0], ["D", 3.0]]),
    rerank: { D: 0.91, A: 0.08, C: 0.07, E: 0.05, B: 0.04 },
    complete: ["D"],
    partial: [],
    decoy: ["A"],
  },
}

const RRF_K = 60
function rrf(lists: Ranked[][]): Ranked[] {
  const score = new Map<ChunkId, number>()
  const firstSeen: ChunkId[] = []
  for (const list of lists)
    list.forEach((x, i) => {
      if (!score.has(x.id)) firstSeen.push(x.id)
      score.set(x.id, (score.get(x.id) ?? 0) + 1 / (RRF_K + i + 1))
    })
  return firstSeen
    .map((id) => ({ id, score: score.get(id)! }))
    .sort((a, b) => b.score - a.score || firstSeen.indexOf(a.id) - firstSeen.indexOf(b.id))
}

const CANDIDATES = 5 // how many fused candidates the reranker re-scores

export const ragScenario: Scenario = {
  id: "rag",
  title: "RAG по шагам: от запроса до ответа",
  intro:
    "Каталог из пяти туров. Меняйте запрос, нарезку, hybrid, reranker и top-K — и смотрите, какие chunks попадут в контекст и что сможет ответить модель.",
  disclaimer: "Учебная модель: тексты туров и оценки выдуманы, чтобы показать механику. Вычисляется только RRF (k = 60).",
  code: {
    lang: "csharp",
    lines: [
      "var queryVector = await embedder.GenerateVectorAsync(query);",
      "var dense  = await store.VectorSearchAsync(queryVector, top: 20); // упрощённые обёртки",
      "var sparse = await store.FullTextSearchAsync(query, top: 20);  // hybrid",
      "var fused  = Rrf.Fuse(dense, sparse, k: 60);                   // hybrid",
      "var ranked = await reranker.RerankAsync(query, fused.Take(5)); // reranker",
      "var context = ranked.Take(topK);",
      "var answer = await llm.AnswerFromContextAsync(query, context);",
    ],
  },
  params: [
    {
      id: "query",
      label: "Запрос",
      type: "select",
      default: "trek",
      options: [
        { value: "trek", label: QUERIES.trek },
        { value: "warm", label: QUERIES.warm },
      ],
    },
    {
      id: "chunking",
      label: "Нарезка",
      type: "select",
      default: "small",
      options: [
        { value: "small", label: "по абзацу, без заголовка" },
        { value: "tour", label: "тур целиком, с заголовком" },
      ],
      hint: "Chunking: мелкие куски точнее, но теряют контекст (о какой стране речь)",
    },
    { id: "hybrid", label: "Hybrid (vector + BM25, RRF)", type: "toggle", default: false },
    { id: "rerank", label: "Reranker (cross-encoder)", type: "toggle", default: false },
    { id: "topK", label: "top-K в контекст", type: "range", default: 2, min: 1, max: 6, step: 1 },
  ],
  panels: [
    { id: "query", label: "Запрос" },
    { id: "vector", label: "Vector search (cosine)" },
    { id: "bm25", label: "Full-text (BM25)" },
    { id: "final", label: "Итоговый порядок" },
    { id: "context", label: "Контекст LLM (top-K)" },
    { id: "answer", label: "Ответ" },
  ],
  build(p: Params): Step[] {
    const query = String(p.query) as keyof typeof QUERIES
    const chunking = String(p.chunking) as "small" | "tour"
    const hybrid = Boolean(p.hybrid)
    const rerank = Boolean(p.rerank)
    const topK = Number(p.topK)
    const c = CASES[`${query}/${chunking}`]
    const text = CHUNKS[chunking]
    const label = (x: Ranked, fmt: (n: number) => string) => `${x.id} ${fmt(x.score)} · ${text[x.id]}`
    const tone = (id: ChunkId): Cell["tone"] =>
      c.complete.includes(id) ? "ok" : c.partial.includes(id) ? "warn" : c.decoy.includes(id) ? "bad" : undefined

    const steps: Step[] = []
    const panels: Record<string, (Cell | string)[]> = { query: [{ text: QUERIES[query], tone: "accent" }] }
    const snap = () => JSON.parse(JSON.stringify(panels)) as typeof panels

    panels.query.push(
      `${Object.keys(text).length} chunks в индексе`,
      chunking === "small" ? "куски по абзацу: страна только в первом" : "один кусок на тур, заголовок внутри",
    )
    steps.push({
      title: "Запрос превращается в вектор",
      text:
        "Embedding-модель (bi-encoder) кодирует запрос отдельно от документов; векторы chunks посчитаны заранее при индексации. " +
        (chunking === "small"
          ? "Нарезка по абзацу: «Февраль: треккинг…» не знает, что речь об Исландии — этот контекст остался в соседнем куске."
          : "Нарезка по туру: в каждом куске есть заголовок, страна и даты вместе."),
      line: 1,
      panels: snap(),
    })

    panels.vector = c.vector.slice(0, 5).map((x) => ({ text: label(x, (n) => n.toFixed(2)), tone: tone(x.id) }))
    steps.push({
      title: "Vector search: ближайшие по смыслу",
      text:
        query === "trek"
          ? "Семантика путает близкое: летний треккинг в Исландии почти так же похож на запрос, как февральский. Слово «февраль» вектор различает слабо."
          : "Вектор понимает смысл: «погреться зимой» ≈ «+22 °C с декабря по март», хотя общих слов почти нет.",
      line: 2,
      panels: snap(),
    })

    let order: Ranked[] = c.vector
    if (hybrid) {
      panels.bm25 = c.bm25.map((x) => ({ text: label(x, (n) => n.toFixed(1)), tone: tone(x.id) }))
      steps.push({
        title: "Full-text (BM25): точные слова",
        text:
          query === "trek"
            ? "BM25 ищет слова запроса: «треккинг» и «феврал…» совпали в одном куске — он первый. Летний тур уходит ниже."
            : "Общее слово с запросом одно — «зимой». Поэтому BM25 ставит холодную «Исландию зимой» наравне с Канарами: точные слова ≠ смысл.",
        line: 3,
        panels: snap(),
      })
      order = rrf([c.vector, c.bm25])
      panels.final = order.slice(0, 5).map((x) => ({ text: `${x.id} ${x.score.toFixed(4)} · ${text[x.id]}`, tone: tone(x.id) }))
      steps.push({
        title: "Rank fusion (RRF, k = 60)",
        text:
          "Списки сливают по рангам, а не по оценкам: каждый документ получает сумму 1/(60 + место) по спискам. Оценки cosine и BM25 в разных шкалах, ранги — сравнимы. Выше тот, кто высоко в обоих списках." +
          (query === "warm" && chunking === "small" ? " Заметьте: BM25 поднял холодную «Исландию зимой» на 2-е место, выше «+22 °C» — точные слова ≠ смысл." : ""),
        line: 4,
        panels: snap(),
      })
    } else {
      panels.final = order.slice(0, 5).map((x) => ({ text: label(x, (n) => n.toFixed(2)), tone: tone(x.id) }))
    }

    if (rerank) {
      const candidates = order.slice(0, CANDIDATES)
      order = candidates
        .map((x) => ({ id: x.id, score: c.rerank[x.id] ?? 0 }))
        .sort((a, b) => b.score - a.score)
        .concat(order.slice(CANDIDATES))
      panels.final = order.slice(0, 5).map((x, i) => ({
        text: i < CANDIDATES ? `${x.id} ${x.score.toFixed(2)} · ${text[x.id]}` : `${x.id} · ${text[x.id]}`,
        tone: tone(x.id),
      }))
      steps.push({
        title: `Reranker пересчитывает top-${CANDIDATES}`,
        text:
          "Cross-encoder читает запрос и кусок вместе, поэтому точнее bi-encoder — но он медленный, и ему дают только несколько кандидатов. " +
          (query === "trek" && chunking === "small"
            ? "Он поднимает февральский треккинг, но страны в этом куске всё равно нет: reranker не восстановит то, что нарезка выбросила."
            : "Кандидаты пересчитаны: нерелевантные уходят вниз или резко отстают по оценке."),
        line: 5,
        panels: snap(),
      })
    } else if (!hybrid) {
      steps.push({
        title: "Итоговый порядок = порядок vector search",
        text: "Без hybrid и reranker список идёт в контекст как есть.",
        line: 2,
        panels: snap(),
      })
    }

    const ctx = order.slice(0, topK)
    panels.context = ctx.map((x, i) => ({ text: `${i + 1}. ${text[x.id]}`, tone: tone(x.id) }))
    const goldPos = ctx.findIndex((x) => c.complete.includes(x.id) || c.partial.includes(x.id))
    const middle = topK >= 5 && goldPos > 0 && goldPos < topK - 1
    steps.push({
      title: `В контекст уходят top-${ctx.length}`,
      text:
        (topK === 1 ? "Один кусок: дёшево, но промах первой позиции = промах ответа. " : "") +
        (topK >= 4 ? "Больше кусков — выше шанс зацепить нужный, но и больше шума, токенов и денег. " : "") +
        (middle ? "Нужный кусок не первый. В длинном контексте (десятки документов) факты из середины модель использует хуже — lost in the middle; здесь кусков мало, но эффект растёт с top-K." : ""),
      line: 6,
      panels: snap(),
    })

    const hasComplete = ctx.some((x) => c.complete.includes(x.id))
    const hasPartial = ctx.some((x) => c.partial.includes(x.id))
    const decoyFirst = ctx.length > 0 && c.decoy.includes(ctx[0].id)
    let verdict: Cell
    let why: string
    if (hasComplete) {
      verdict = { text: "✓ Ответ подтверждён контекстом", tone: "ok" }
      why = "В контексте есть кусок, который целиком отвечает на вопрос, — модели не нужно ничего додумывать."
    } else if (hasPartial) {
      verdict = { text: "≈ Частично: факты разорваны по chunks", tone: "warn" }
      why = c.partialWhy ?? "В контексте только часть ответа."
    } else if (decoyFirst) {
      verdict = { text: "✗ Риск неверного ответа", tone: "bad" }
      why =
        "Первым стоит похожий, но другой тур. Модель с инструкцией «только по контексту» должна бы сказать «не нашла», а без неё — предложит неподходящий тур или додумает даты. RAG не чинит промах поиска."
    } else {
      verdict = { text: "∅ Ответа в контексте нет", tone: "muted" }
      why = "Ни один кусок не отвечает на вопрос. Правильное поведение — сказать «не нашла», а не отвечать из памяти модели."
    }
    panels.answer = [verdict]
    steps.push({ title: "Модель отвечает только по контексту", text: why, line: 7, panels: snap() })
    return steps
  },
}
