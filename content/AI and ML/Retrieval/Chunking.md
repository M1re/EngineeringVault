---
publish: true
title: Chunking
created: 2026-12-07
modified: 2026-12-14T16:30:47.395Z
published: 2026-12-14T16:30:47.395Z
tags:
  - chunking
  - rag
  - embeddings
  - ai-engineering
summary: Как сплиттеры выбирают границу chunk, когда окупается semantic chunking, как искать по маленьким кускам и отдавать большие, как вернуть chunk контекст документа и как честно сравнить две стратегии chunking.
status: done
order: 4
prereqs:
  - "[[Vector Search]]"
  - "[[RAG]]"
---

> [!summary]
> Зачем резать документ, overlap и группировка по лучшему chunk — в хабе [[Vector Search]].
> Здесь глубже: как сплиттер выбирает границу, что даёт semantic chunking, parent-child retrieval, как вернуть chunk контекст документа и как сравнить две стратегии без самообмана.
> Chunking решает, что поиск вообще может найти и что увидит модель. Ошибку здесь промптом не исправить.

Сквозной пример: RAG для help center туроператора. Документ «Условия бронирования и отмены» в Markdown: `# Отмена`, под ним `## Групповые туры` с таблицей штрафов «за 30+ дней — 10%, за 15–29 — 50%, 14 и меньше — 100%» (цифры условные). Запрос: «Сколько я потеряю, если отменю групповой тур за 10 дней?»

## Splitting Methods

Условия — 40 страниц Markdown с заголовками и таблицами. Резать каждые 512 токенов или по заголовкам?

Сначала различают две единицы. `Retrieval unit` — то, что кодируется в вектор и по чему идёт поиск. `Generation unit` — то, что уходит в промпт. Они не обязаны совпадать.

Три способа выбрать границу:

1. **Fixed-size.** Режет ровно каждые N токенов. Граница проходит где угодно: посреди предложения, посреди строки таблицы. Токены считают tokenizer-ом той же модели ([[Tokenization]]).
2. **Recursive.** Пробует разделители от крупного к мелкому: абзац, строка, пробел. Кусок больше лимита дорезается следующим разделителем. Потом соседние мелкие куски склеивают обратно, пока влезают в лимит. Так абзацы как можно дольше держатся вместе.
3. **Structural.** Режет по заголовкам Markdown или HTML, по разметке PDF. Таблица и блок кода не режутся. Каждый chunk знает свой путь заголовков: `Отмена > Групповые туры`.

```csharp
// Recursive split в токенах. tokenizer — тот же, что у embedding-модели.
// Упрощено: реальный сплиттер ещё склеивает соседние мелкие куски до maxTokens.
public sealed class PolicyChunker(Tokenizer tokenizer)
{
    private static readonly string[] Separators = ["\n\n", "\n", ". ", " "];
    public IEnumerable<string> Split(string text, int maxTokens, int level = 0)
    {
        // Влезает целиком или резать больше нечем — отдаём как есть.
        if (tokenizer.CountTokens(text) <= maxTokens || level == Separators.Length)
            return [text];
        // Режем текущим разделителем; слишком большие куски — следующим, более мелким.
        return text.Split(Separators[level], StringSplitOptions.RemoveEmptyEntries)
                   .SelectMany(piece => Split(piece, maxTokens, level + 1));
    }
}
```

В .NET есть `TextChunker` в Semantic Kernel (experimental) и Microsoft.Extensions.DataIngestion (preview) с header-based и semantic стратегиями.

Порядок выбора: есть структура — structural; нет — recursive; fixed-size — когда важен только предсказуемый размер.

## Semantic Chunking

У расшифровок звонков нет заголовков. Можно ли найти границы тем по самим embeddings?

Можно. Semantic chunking режет там, где соседние предложения сильно расходятся по смыслу:

1. Разбить текст на предложения и закодировать каждое.
2. Посчитать cosine distance между соседними.
3. Резать там, где расстояние выше порога (в LangChain по умолчанию — 95-й перцентиль).

Цена: embedding-вызов на каждое предложение, размер chunks не контролируется, порог нужно подбирать.

Выигрыш не гарантирован. Qu, Tu и Bao (2024) пришли к выводу, что дополнительная стоимость semantic chunking не оправдана стабильным выигрышем. Он подходит для длинного текста без структуры: транскрипты, чаты. С заголовками structural дешевле и точнее.

## Parent-Child Retrieval

Маленькие chunks находятся точнее, а большие дают модели контекст. Почему нельзя и то, и другое?

Можно, если развести retrieval unit и generation unit. Это `small-to-big`, или parent-child retrieval. В индекс кладут маленькие child chunks (например, по абзацу). Каждый хранит `section_id` своего parent — раздела целиком. Поиск идёт по children, в промпт уходят parents:

1. Найти top-K children; K больше, чем нужно родителей.
2. Сгруппировать по `section_id`.
3. Score родителя = расстояние лучшего child.
4. Взять top-N родителей в промпт.

```sql
-- ищем по абзацам, возвращаем разделы
SELECT s.id, s.heading_path, s.body, min(h.distance) AS best
FROM (
    SELECT section_id, embedding <=> $1 AS distance
    FROM policy_chunks ORDER BY embedding <=> $1 LIMIT 20
) AS h
JOIN policy_sections s ON s.id = h.section_id
GROUP BY s.id, s.heading_path, s.body
ORDER BY best LIMIT 3;
```

K должно хватить на N разных родителей: если все 20 абзацев из одного раздела, родитель будет один. Готовые варианты: LangChain `ParentDocumentRetriever`, LlamaIndex sentence window и auto-merging.

Trade-off: точное попадание и полный контекст ценой токенов в промпте, второй таблицы и join. Parent должен влезать в бюджет контекста.

## Context for a Chunk

Найден chunk «Штраф — 50% стоимости». Какого тура, за сколько дней? В самом chunk этого нет.

Chunk из середины документа теряет подлежащее. Его вектор не знает, о чём он, и запрос «отмена группового тура» его не находит. Три уровня решения:

**Heading prefix.** Путь заголовков дописывают в текст, который кодируется.

```csharp
// ❌ BAD: вектор «Штраф — 50%» без «чего» и «когда»
ReadOnlyMemory<float> bare = await generator.GenerateVectorAsync(chunk.Text, cancellationToken: ct);

// ✅ GOOD: кодируем путь заголовков + текст; в промпт потом идёт chunk.Text без префикса
string input = $"{doc.Title} > {string.Join(" > ", chunk.HeadingPath)}\n\n{chunk.Text}";
ReadOnlyMemory<float> vector = await generator.GenerateVectorAsync(input, cancellationToken: ct);
```

**Contextual retrieval** (Anthropic, 2024). LLM читает весь документ и chunk и пишет 50–100 токенов контекста. Его ставят перед chunk и для embedding, и для BM25. На бенчмарке Anthropic промахи в top-20 упали на 35% с contextual embeddings и на 67% вместе с contextual BM25 и [[Reranking]]. Цена — LLM-вызов на каждый chunk; prompt caching документа её снижает ([[LLM Operations]]).

**Late chunking** (Günther et al., 2024). Long-context модель прогоняет весь документ и выдаёт вектор на каждый токен. Документ режут уже после этого, и вектор chunk — среднее по его токенам. Каждый chunk «видел» весь документ, LLM-вызовов нет. Нужна модель, которая это поддерживает, и документ должен влезть в её окно.

## Evaluating Chunking

Новая стратегия «на глаз лучше». Как это доказать, и почему старый golden set может соврать?

Ловушка: метки relevance стоят на chunk ids. После перерезки ids другие, и eval сравнивает несравнимое. Правило: метки ставят на документ или раздел.

```csharp
public sealed record PolicyQuery(string Text, IReadOnlySet<string> RelevantSectionIds);
public sealed record RetrievedChunk(string ChunkId, string SectionId, double Distance);

// Recall@k по разделам: метки на section id переживают любую перерезку.
static double SectionRecall(PolicyQuery query, IEnumerable<RetrievedChunk> ranked, int k) =>
    ranked.Select(c => c.SectionId).Distinct().Take(k).Count(query.RelevantSectionIds.Contains)
    / (double)query.RelevantSectionIds.Count;
```

Меряют recall@k по разделам ([[Retrieval Metrics]]), токены контекста на запрос, время индексации и для RAG — качество ответа ([[LLM-as-a-Judge]]). Меняют один параметр за раз на одном golden set. Точечные и размытые запросы смотрят отдельно: в учебном проекте chunks проиграли одному вектору на тур именно на размытых.

Стратегия chunking — версия индекса. Храните `chunking_version` рядом с вектором и переключайте после eval.

## Pitfalls & Trade-offs

1. **Таблица разрезана пополам.** Заголовок в одном chunk, проценты в другом, и модель берёт число без условия. Structural-сплиттер, таблицы атомарны.
2. **Golden set размечен по chunk ids.** После перерезки eval показывает провал или ложный успех.
3. **Большой overlap.** Соседние chunks с общим текстом занимают несколько мест в top-k и дублируют текст в промпте. Выигрываете целую мысль на границе, платите меньшим числом разных разделов и лишними токенами.
4. **Contextual retrieval без плана переиндексации.** Правка абзаца — новые LLM-вызовы для всех chunks документа, смена LLM меняет все векторы.
5. **Chunking коротких документов «для порядка».** Один вектор на документ бывает лучше: учебный проект измерил это и выключил chunks.

## In Production

Типичная ошибка. Help-center RAG режет условия на fixed-size chunks по 512 токенов. Симптом: на «отмена группового тура за 10 дней» ассистент отвечает «10%» или «информации нет», а в логах ошибок нет.

Причина: граница прошла по таблице штрафов. Строка «14 дней и меньше — 100%» ушла в chunk без заголовка «Групповые туры», а chunk с заголовком не содержит процентов. Диагностика: открыть найденные chunks и прочитать глазами; сначала проверяют контекст, потом промпт ([[RAG]]).

```csharp
public enum SplitStrategy { FixedTokens, MarkdownHeadings }
public sealed record ChunkingConfig(SplitStrategy Strategy, int MaxTokens, int OverlapTokens = 0,
    bool KeepTablesWhole = false, bool PrefixHeadingPath = false);

// ❌ BAD: граница каждые 512 токенов — режет таблицу штрафов посередине
var bad = new ChunkingConfig(SplitStrategy.FixedTokens, MaxTokens: 512, OverlapTokens: 64);
// ✅ GOOD: режем по заголовкам, таблица целиком, путь заголовков префиксом
var good = new ChunkingConfig(SplitStrategy.MarkdownHeadings, MaxTokens: 512,
    KeepTablesWhole: true, PrefixHeadingPath: true);
```

Проверка: тот же golden set с метками на разделы, до и после.

## Questions

> [!qard]- Как выбрать стратегию chunking для Markdown-документов, PDF и транскриптов звонков?
> Markdown — по заголовкам, PDF — по разметке разделов, транскрипты — recursive или semantic.
> Structural даёт chunk, равный смысловому разделу, и не режет таблицы. Fixed-size — только когда важен предсказуемый размер.
> Выбор подтверждают eval-ом с метками на разделы.

> [!qard]- Что такое semantic chunking и стоит ли он своих денег?
> Текст режут на предложения, кодируют каждое и режут там, где cosine distance между соседними выше порога.
> Цена: embedding-вызов на предложение, нестабильный размер chunks, подбор порога.
> Qu et al. (2024) не нашли стабильного выигрыша. Смысл есть для текста без структуры.

> [!qard]- Что такое parent-child retrieval и какая у него цена?
> Ищут по маленьким child chunks, а в промпт отдают parent — раздел целиком. Маленький chunk точно попадает, большой даёт контекст.
> Шаги: top-K children, группировка по parent, score родителя = лучший child, top-N родителей.
> Цена: токены в промпте, вторая таблица и join. K должно хватить на N разных родителей.

> [!qard]- Chunk вырван из контекста. Чем отличаются heading prefix, contextual retrieval и late chunking?
> Heading prefix дописывает путь заголовков в текст для embedding: почти бесплатно, но нужна структура.
> Contextual retrieval: LLM пишет контекст перед chunk для embedding и BM25. У Anthropic промахи упали на 35–67%, ценой LLM-вызова на chunk.
> Late chunking кодирует весь документ и усредняет векторы токенов каждого chunk. LLM не нужен, но нужна модель с поддержкой и документ в её окне.

> [!qard]- Вы поменяли chunking. Как доказать, что стало лучше?
> Главная ошибка — golden set с метками на chunk ids: после перерезки eval врёт. Метки ставят на документ или раздел.
> Меняют один параметр за раз, мерят recall@k по разделам, токены контекста, время индексации, качество ответа.
> Новую версию индекса строят рядом со старой и переключают после eval.

## Related

- [[Vector Search]] — хаб: зачем резать, overlap, группировка по лучшему chunk, замер учебного проекта.
- [[RAG]] — сборка контекста, lost in the middle, цитаты.
- [[Hybrid Search]] — contextual BM25, дедупликация chunks перед RRF.
- [[Reranking]] — третий шаг contextual retrieval.
- [[Tokenization]] — подсчёт токенов, почему символы ≠ токены.
- [[Embedding Models]] — long-context модели для late chunking.
- [[Vector Indexes]] — индекс под много маленьких chunks.
- [[Retrieval Metrics]] — recall@k, nDCG.
- [[LLM Evaluation]] — golden sets.
- [[LLM-as-a-Judge]] — оценка качества ответа.
- [[LLM Operations]] — prompt caching.

## References

- LangChain — Recursive text splitter: https://docs.langchain.com/oss/python/integrations/splitters/recursive\_text\_splitter
- LangChain Experimental — `SemanticChunker` source: https://github.com/langchain-ai/langchain-experimental/blob/main/libs/experimental/langchain\_experimental/text\_splitter.py
- LangChain — ParentDocumentRetriever reference: https://reference.langchain.com/python/langchain-classic/retrievers/parent\_document\_retriever/ParentDocumentRetriever
- LlamaIndex — Node parser modules: https://developers.llamaindex.ai/python/framework/module\_guides/loading/node\_parsers/modules/
- Microsoft Learn — TextChunker: https://learn.microsoft.com/en-us/dotnet/api/microsoft.semantickernel.text.textchunker
- Microsoft Learn — Data ingestion in .NET: https://learn.microsoft.com/en-us/dotnet/ai/conceptual/data-ingestion
- Microsoft Learn — Tokenizer.CountTokens: https://learn.microsoft.com/en-us/dotnet/api/microsoft.ml.tokenizers.tokenizer.counttokens
- Qu, Tu, Bao, 2024 — Is Semantic Chunking Worth the Computational Cost?: https://arxiv.org/abs/2410.13070
- Anthropic, 2024 — Introducing Contextual Retrieval: https://www.anthropic.com/news/contextual-retrieval
- Günther et al., 2024 — Late Chunking: Contextual Chunk Embeddings Using Long-Context Embedding Models: https://arxiv.org/abs/2409.04701
