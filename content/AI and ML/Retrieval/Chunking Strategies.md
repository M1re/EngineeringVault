---
publish: true
title: Chunking Strategies
created: 2026-12-07
modified: 2026-12-07T14:44:31.458Z
published: 2026-12-07T14:44:31.458Z
tags:
  - chunking
  - rag
  - embeddings
  - ai-engineering
summary: Как сплиттеры выбирают границу chunk, когда окупается semantic chunking, как искать по маленьким кускам и отдавать большие, как вернуть chunk контекст документа и как честно сравнить две стратегии chunking.
status: done
---

> [!summary]
> Хаб [[Embeddings and Vector Search]] уже объясняет, зачем резать документ, fixed-size и structural chunking, стартовые значения overlap и группировку по лучшему chunk.
> Эта заметка идёт глубже: как каждый сплиттер выбирает границу, что даёт semantic chunking, parent-child retrieval, контекст для chunk (heading prefix, contextual retrieval, late chunking) и eval chunking без самообмана.
> Chunking решает, что поиск вообще может найти и что увидит модель. Ошибку здесь промптом не исправить.

Сквозной пример (пример, не код проекта): RAG для help center туроператора. Документ «Условия бронирования и отмены» в Markdown: `# Отмена`, под ним `## Индивидуальные туры` и `## Групповые туры` с таблицей штрафов «за 30+ дней — 10%, за 15–29 — 50%, меньше 14 — 100%» (цифры условные). Запрос: «Сколько я потеряю, если отменю групповой тур за 10 дней?»

## Splitting Methods

Условия бронирования и отмены — 40 страниц Markdown с заголовками и таблицами. Резать каждые 512 токенов или по заголовкам?

Зачем вообще резать и с каких размеров начинать — в хабе [[Embeddings and Vector Search]]. Здесь важно различать две единицы. `Retrieval unit` — то, что кодируется в вектор и по чему идёт поиск. `Generation unit` — то, что уходит в промпт. Они не обязаны совпадать, на этом построен parent-child retrieval ниже.

Три способа выбрать границу:

1. **Fixed-size.** Режет ровно каждые N токенов. Граница проходит где угодно: посреди предложения, посреди строки таблицы. Токены считают tokenizer-ом той модели, которая кодирует (см. [[Tokenization]]).
2. **Recursive.** Пробует разделители по порядку, от крупного к мелкому. У LangChain `RecursiveCharacterTextSplitter` список по умолчанию `["\n\n", "\n", " ", ""]`: абзац, строка, пробел, символ. Кусок, который всё ещё больше лимита, дорезается следующими разделителями, а мелкие соседние куски склеиваются обратно до `chunk_size` (с `chunk_overlap`), поэтому chunk обычно близок к лимиту. Смысл порядка — как можно дольше держать вместе абзацы, потом предложения, потом слова. Размер по умолчанию считается в символах, не в токенах.
3. **Structural** (document-aware). Режет по заголовкам Markdown или HTML, по разметке PDF. Таблица и блок кода не режутся. Каждый chunk знает свой путь заголовков: `Отмена > Групповые туры`.

Recursive split в токенах, без склейки мелких кусков до лимита. `Tokenizer.CountTokens(string)` возвращает число token ids текста:

```csharp
// Пример, не код проекта. tokenizer (Microsoft.ML.Tokenizers) — тот же, что у embedding-модели.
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

Что есть в .NET на 2026-12-07:

- Semantic Kernel: статический `TextChunker` с методами `SplitPlainTextLines`, `SplitPlainTextParagraphs`, `SplitMarkDownLines`, `SplitMarkdownParagraphs`. Класс помечен experimental (`SKEXP0050`), не obsolete.
- Microsoft.Extensions.DataIngestion — preview, последняя версия 11.0.1-preview.1.26570.2 от 2026-11-21. Стратегии header-based, section-based и semantic-aware, все поверх Microsoft.ML.Tokenizers. `HeaderChunker` режет по заголовкам и их уровням.

Порядок выбора: есть структура — structural; нет структуры — recursive; fixed-size — когда важен только предсказуемый размер.

## Semantic Chunking

У расшифровок звонков в поддержку нет заголовков. Можно ли найти границы тем по самим embeddings?

Можно. Semantic chunking ставит границу там, где соседние предложения сильно расходятся по смыслу:

1. Разбить текст на предложения.
2. Закодировать каждое. LangChain `SemanticChunker` кодирует предложение вместе с соседями: `buffer_size = 1` по умолчанию.
3. Посчитать cosine distance между соседними предложениями.
4. Резать там, где расстояние выше порога. По умолчанию порог — 95-й перцентиль всех расстояний; другие типы: `standard_deviation`, `interquartile`, `gradient`.
5. Группы предложений между разрезами и есть chunks.

В LlamaIndex то же делает `SemanticSplitterNodeParser`. В .NET — `SemanticSimilarityChunker` из Microsoft.Extensions.DataIngestion (preview): режет по cosine distance между embeddings элементов документа, порог по умолчанию по исходникам тоже 95-й перцентиль.

Цена: при индексации embedding-вызов на каждое предложение, а не на каждый chunk. Размер chunks не контролируется: бывают огромные куски и куски из одного предложения. Порог — ещё один параметр для подбора.

Выигрыш не гарантирован. Qu, Tu и Bao (2024) сравнили semantic и fixed-size chunking на поиске документов, поиске доказательств и генерации ответов. Вывод: дополнительная стоимость semantic chunking не оправдана стабильным выигрышем.

Подходит для длинного текста без структуры со сменой тем: транскрипты, чаты. Если у документа есть заголовки, structural chunking дешевле и точнее. Trade-off: границы по смыслу без разметки ценой индексации и тюнинга порога.

## Parent-Child Retrieval

Маленькие chunks находятся точнее, а большие дают модели контекст. Почему нельзя получить и то, и другое?

Можно, если развести retrieval unit и generation unit. Это `small-to-big`, или parent-child retrieval. В индекс кладут маленькие child chunks, например по абзацу (размер условный). Каждый child хранит `section_id` своего parent — раздела целиком. Поиск идёт по children, в промпт уходят parents.

Готовые варианты: LangChain `ParentDocumentRetriever` (ищет маленькие chunks, возвращает их родителей); LlamaIndex `SentenceWindowNodeParser` (ищут по предложению, модели отдают окно соседних из metadata) и `AutoMergingRetriever` поверх `HierarchicalNodeParser` (если найдено большинство детей родителя, отдают родителя).

Механизм по шагам:

1. Найти top-K children. K берут больше, чем нужно родителей.
2. Сгруппировать children по `section_id`.
3. Score родителя = расстояние лучшего child.
4. Взять top-N родителей и положить их тексты в промпт.

```sql
-- Пример, не код проекта: ищем по абзацам, возвращаем разделы.
SELECT s.id, s.heading_path, s.body, min(h.distance) AS best
FROM (
    -- ORDER BY по оператору + LIMIT — форма, под которую работает индекс; план проверяйте EXPLAIN
    SELECT section_id, embedding <=> $1 AS distance
    FROM policy_chunks ORDER BY embedding <=> $1 LIMIT 20
) AS h
JOIN policy_sections s ON s.id = h.section_id
GROUP BY s.id, s.heading_path, s.body
ORDER BY best LIMIT 3;
```

K детей должно хватить на N разных родителей. Если все 20 найденных абзацев из одного раздела, родитель будет один, а не три. Если добавить WHERE (например, по продукту), HNSW фильтрует уже после поиска и может вернуть меньше 20 children (см. [[Embeddings and Vector Search]]).

Trade-off: вы получаете точное попадание и полный контекст, а платите токенами в промпте на каждый запрос, второй таблицей с join и схлопыванием дублей. Parent должен влезать в бюджет контекста; огромный раздел сам режут structural-сплиттером.

## Context for a Chunk

Найден chunk «Штраф — 50% стоимости». Какого тура, при отмене за сколько дней? В самом chunk этого нет.

Chunk из середины документа теряет подлежащее: название документа, раздела, продукта. Его вектор не знает, о чём он, и запрос «отмена группового тура за 10 дней» его не находит.

**Уровень 1 — heading prefix.** Путь заголовков дописывают в текст, который кодируется. Для этого есть параметр `chunkHeader` в `TextChunker`.

```csharp
// ❌ BAD: вектор «Штраф — 50%» без «чего» и «когда»
ReadOnlyMemory<float> bare = await generator.GenerateVectorAsync(chunk.Text, cancellationToken: ct);

// ✅ GOOD: кодируем путь заголовков + текст; в промпт потом идёт chunk.Text без префикса
string input = $"{doc.Title} > {string.Join(" > ", chunk.HeadingPath)}\n\n{chunk.Text}";
ReadOnlyMemory<float> vector = await generator.GenerateVectorAsync(input, cancellationToken: ct);
```

**Уровень 2 — contextual retrieval** (Anthropic, 19 сентября 2024). LLM получает весь документ и chunk и пишет короткий контекст, обычно 50–100 токенов. Контекст ставят перед chunk до кодирования в embedding и до построения BM25 index.

```csharp
// Пример, не код проекта: один LLM-вызов на chunk. Документ первым — одинаковый префикс
// для всех chunks документа; его может кэшировать провайдер (prompt caching, см. [[LLM in Production]]).
string prompt = $"<document>\n{doc.Text}\n</document>\n<chunk>\n{chunk.Text}\n</chunk>\n" +
    "Коротко опиши, к какой части документа относится chunk, чтобы его было проще найти. Ответь только контекстом.";
ChatResponse response = await chatClient.GetResponseAsync(prompt, new ChatOptions { MaxOutputTokens = 150 }, ct);
string contextualized = response.Text + "\n\n" + chunk.Text; // → и в embeddings, и в BM25 index
```

Результаты Anthropic на их бенчмарке — доля промахов в top-20 chunks, все три цифры против одного baseline 5.7%, а не друг против друга. Contextual embeddings: −35% (3.7%). Плюс contextual BM25 ([[Hybrid Search]]): −49% (2.9%). Плюс [[Reranking]]: −67% (1.9%). Цена с prompt caching — \$1.02 за миллион токенов документов, разово. Это Claude 3 Haiku на сентябрь 2024 при chunks по 800 токенов, документах по 8k и 100 токенах контекста на chunk.

**Уровень 3 — late chunking** (Günther et al., 2024). Обычно документ сначала режут, потом каждый chunk кодируют отдельно. Late chunking делает наоборот:

1. Long-context embedding-модель прогоняет transformer по всему документу и выдаёт вектор на каждый токен.
2. Документ делят на chunks уже после transformer.
3. Вектор chunk — mean pooling по векторам его токенов.

Каждый вектор chunk «видел» весь документ. LLM-вызовов нет, дообучение не нужно. Границы chunks всё равно нужны, а выигрыш растёт с длиной документа.

Ограничение: нужна модель или API, которые отдают token embeddings или поддерживают late chunking. У Jina это параметр `late_chunking`, например у jina-embeddings-v3 (только через API) и v4. У v3 с `late_chunking` все тексты одного запроса вместе ограничены 8192 токенами. Документ должен влезть в окно модели.

## Evaluating Chunking

Новая стратегия chunking «на глаз лучше». Как это доказать — и почему старый golden set может соврать?

Ловушка: метки relevance в golden set стоят на chunk ids. После перерезки ids другие. Eval либо показывает «ничего не найдено», либо сравнивает несравнимое. Правило: метки ставят на документ или раздел, а не на chunk.

```csharp
public sealed record PolicyQuery(string Text, IReadOnlySet<string> RelevantSectionIds);
public sealed record RetrievedChunk(string ChunkId, string SectionId, double Distance);

// Recall@k по разделам: метки на section id переживают любую перерезку.
static double SectionRecall(PolicyQuery query, IEnumerable<RetrievedChunk> ranked, int k) =>
    ranked.Select(c => c.SectionId).Distinct().Take(k).Count(query.RelevantSectionIds.Contains)
    / (double)query.RelevantSectionIds.Count;
```

Для каждой конфигурации мерят: recall@k по документам или разделам ([[Retrieval Metrics]], [[LLM Evaluation]]); токены контекста на запрос — это цена и риск lost in the middle ([[RAG and Grounding]]); число chunks и время индексации; для RAG — качество ответа ([[LLM-as-a-Judge]]).

Метод: меняйте один параметр за раз (размер, overlap, сплиттер, prefix) на одном golden set и одной embedding-модели. Точечные и размытые запросы смотрите отдельно. В учебном проекте chunks проиграли одному вектору на тур именно на размытых запросах (цифры — в [[Embeddings and Vector Search]]).

Стратегия chunking — версия индекса, как и embedding-модель. Храните `chunking_version` рядом с вектором, новую версию стройте рядом со старой и переключайте после eval, как при миграции модели в хабе.

## Pitfalls & Trade-offs

1. **Таблица разрезана пополам.** Заголовок таблицы в одном chunk, проценты в другом, и модель берёт число без условия. Решение: structural-сплиттер, таблицы атомарны.
2. **Golden set размечен по chunk ids.** После перерезки eval показывает провал или ложный успех. Ставьте метки на документ или раздел.
3. **Большой overlap и top-k.** Соседние chunks с общим текстом занимают несколько мест в top-k и дублируют текст в промпте. Вы получаете целую мысль на границе, а платите меньшим числом разных разделов в выдаче и лишними токенами. У Chroma overlap поднимал recall (TokenTextSplitter, 250 токенов: 0.824 с overlap 125 против 0.771 без него), но ухудшал token-wise IoU — метрику Chroma по токенам, которая штрафует повторённые токены. Схлопывайте соседей или переходите на parent-child.
4. **Contextual retrieval без плана переиндексации.** Контекст зависит от всего документа, поэтому правка одного абзаца — новые LLM-вызовы для всех chunks документа. Смена LLM меняет все векторы. Вы получаете заметно меньше промахов, а платите стоимостью и временем индексации и индексом, который нельзя воспроизвести байт в байт.
5. **Semantic chunking «потому что умнее».** Embedding-вызов на каждое предложение и ещё один порог, а стабильного выигрыша исследование не нашло. Сначала докажите выигрыш на своих данных.
6. **Chunking коротких документов «для порядка».** Один вектор на документ бывает лучше: учебный проект измерил это и выключил chunks (см. [[Embeddings and Vector Search]]).

## In Production

Типичная ошибка, не код проекта. Help-center RAG режет условия на fixed-size chunks по 512 токенов. Симптом: на «отмена группового тура за 10 дней» ассистент отвечает «10%» или «в условиях нет информации», а в логах ошибок нет.

Причина: граница 512 токенов прошла по таблице штрафов. Строка «меньше 14 дней — 100%» ушла в chunk без заголовка «Групповые туры», а chunk с заголовком не содержит процентов. Поиск находит один из двух, и ни один не отвечает на вопрос. Диагностика: открыть найденные chunks и прочитать их глазами; сначала проверяют контекст, потом промпт ([[RAG and Grounding]]).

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

Fix целиком: structural split по заголовкам, таблица атомарна, путь заголовков префиксом, поиск по абзацам с возвратом раздела. Проверка: тот же golden set с метками на разделы, до и после.

## Questions

> [!qard]- Как выбрать стратегию chunking для базы знаний с Markdown-документами, PDF и транскриптами звонков?
> Для каждого типа своя: Markdown режут по заголовкам, PDF — по разметке разделов, транскрипты — recursive или semantic chunking.
> Structural chunking даёт chunk, равный смысловому разделу, и не режет таблицы. Recursive пробует разделители от абзаца к символу и держит абзацы вместе. Fixed-size — только когда важен предсказуемый размер; текст без структуры сначала режут recursive.
> Выбор подтверждают eval-ом с метками на разделы, и каждая стратегия — своя версия индекса.

> [!qard]- Что такое semantic chunking, как он находит границы и стоит ли он своих денег?
> Текст режут на предложения, кодируют каждое, считают cosine distance между соседними и режут там, где расстояние выше порога. В LangChain `SemanticChunker` порог по умолчанию — 95-й перцентиль.
> Цена: embedding-вызов на каждое предложение, нестабильный размер chunks, порог надо тюнить.
> Qu et al. (2024) не нашли стабильного выигрыша, который оправдал бы эту цену. Смысл есть для длинного текста без структуры; с заголовками structural дешевле и точнее.

> [!qard]- Что такое parent-child (small-to-big) retrieval и какую проблему размера chunk он решает? Какая у него цена?
> Ищут по маленьким child chunks, а в промпт отдают их parent — раздел целиком. Маленький chunk точно попадает в деталь, большой даёт модели контекст.
> Шаги: top-K children, группировка по parent, score родителя = лучший child, top-N родителей в промпт. Варианты: `ParentDocumentRetriever`, sentence window, auto-merging.
> Цена: больше токенов в промпте, вторая таблица и join. K должно хватить на N разных родителей, а parent — влезать в бюджет контекста.

> [!qard]- Chunk вырван из контекста документа. Чем отличаются heading prefix, contextual retrieval и late chunking?
> Heading prefix дописывает путь заголовков в текст для embedding: почти бесплатно, но нужна структура документа.
> Contextual retrieval: LLM читает весь документ и пишет 50–100 токенов контекста перед chunk, для embeddings и для BM25. У Anthropic промахи в top-20 упали на 35% (только embeddings) и на 67% (с BM25 и reranking) против baseline 5.7%, ценой LLM-вызова на chunk.
> Late chunking кодирует весь документ long-context моделью и делает mean pooling по токенам каждого chunk. LLM не нужен, но нужна модель с поддержкой late chunking, и документ должен влезть в её окно.

> [!qard]- Вы поменяли chunking. Как доказать, что стало лучше, и какую ошибку в eval легко допустить?
> Главная ошибка — golden set с метками на chunk ids: после перерезки ids другие, и eval врёт. Метки ставят на документ или раздел.
> Меняют один параметр за раз на одном golden set и одной embedding-модели. Мерят recall@k по разделам, токены контекста на запрос, размер индекса, время индексации, для RAG — качество ответа, отдельно по типам запросов.
> Новую версию индекса (`chunking_version`) строят рядом со старой и переключают после eval.

## Related

- [[Embeddings and Vector Search]] — хаб: зачем резать, overlap, группировка по лучшему chunk, замер учебного проекта.
- [[RAG and Grounding]] — сборка контекста, lost in the middle, цитаты.
- [[Hybrid Search]] — contextual BM25, дедупликация chunks перед RRF.
- [[Reranking]] — третий шаг contextual retrieval.
- [[Tokenization]] — подсчёт токенов, почему символы ≠ токены.
- [[Embedding Models]] — long-context модели для late chunking.
- [[pgvector Indexes]] — индекс под много маленьких chunks.
- [[Retrieval Metrics]] — recall@k, nDCG.
- [[LLM Evaluation]] — golden sets.
- [[LLM-as-a-Judge]] — оценка качества ответа.
- [[LLM in Production]] — prompt caching.

## References

- LangChain — Recursive text splitter: https://docs.langchain.com/oss/python/integrations/splitters/recursive\_text\_splitter
- LangChain — `character.py` source: https://github.com/langchain-ai/langchain/blob/master/libs/text-splitters/langchain\_text\_splitters/character.py
- LangChain Experimental — `SemanticChunker` source: https://github.com/langchain-ai/langchain-experimental/blob/main/libs/experimental/langchain\_experimental/text\_splitter.py
- LangChain — ParentDocumentRetriever reference: https://reference.langchain.com/python/langchain-classic/retrievers/parent\_document\_retriever/ParentDocumentRetriever
- LlamaIndex — Node parser modules: https://developers.llamaindex.ai/python/framework/module\_guides/loading/node\_parsers/modules/
- Microsoft Learn — TextChunker: https://learn.microsoft.com/en-us/dotnet/api/microsoft.semantickernel.text.textchunker
- Semantic Kernel — `TextChunker.cs` source: https://github.com/microsoft/semantic-kernel/blob/main/dotnet/src/SemanticKernel.Core/Text/TextChunker.cs
- Microsoft Learn — Data ingestion in .NET: https://learn.microsoft.com/en-us/dotnet/ai/conceptual/data-ingestion
- Microsoft Learn — SemanticSimilarityChunker: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.dataingestion.chunkers.semanticsimilaritychunker
- .NET Blog — Introducing data ingestion building blocks (preview): https://devblogs.microsoft.com/dotnet/introducing-data-ingestion-building-blocks-preview/
- NuGet — Microsoft.Extensions.DataIngestion: https://www.nuget.org/packages/Microsoft.Extensions.DataIngestion
- Microsoft Learn — Tokenizer.CountTokens: https://learn.microsoft.com/en-us/dotnet/api/microsoft.ml.tokenizers.tokenizer.counttokens
- Qu, Tu, Bao, 2024 — Is Semantic Chunking Worth the Computational Cost?: https://arxiv.org/abs/2410.13070
- Anthropic, 2024 — Introducing Contextual Retrieval: https://www.anthropic.com/news/contextual-retrieval
- Günther et al., 2024 — Late Chunking: Contextual Chunk Embeddings Using Long-Context Embedding Models: https://arxiv.org/abs/2409.04701
- Jina AI — Late chunking in long-context embedding models: https://jina.ai/news/late-chunking-in-long-context-embedding-models/
- Jina AI — Embeddings API: https://jina.ai/embeddings/
- Jina AI — Migration from jina-embeddings-v2 to v3: https://jina.ai/news/migration-from-jina-embeddings-v2-to-v3/
- Jina AI — jina-embeddings-v4: https://jina.ai/models/jina-embeddings-v4/
- Smith, Troynikov (Chroma), 2024 — Evaluating Chunking Strategies for Retrieval: https://www.trychroma.com/research/evaluating-chunking
- Microsoft Learn — Chunk large documents for vector search (Azure AI Search): https://learn.microsoft.com/en-us/azure/search/vector-search-how-to-chunk-documents
