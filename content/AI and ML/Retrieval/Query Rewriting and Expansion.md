---
publish: true
title: Query Rewriting and Expansion
created: 2026-12-07
modified: 2026-12-07T14:44:31.617Z
published: 2026-12-07T14:44:31.617Z
tags:
  - query-understanding
  - information-retrieval
  - query-expansion
summary: "Как превратить реплику пользователя в один или несколько хороших поисковых запросов: переписывание follow-up в чате, multi-query и RAG-Fusion, pseudo-relevance feedback, Query2doc, варианты HyDE и step-back — и как выбрать по eval."
status: done
---

> [!summary]
> Определения rewriting, expansion и multi-query, механизм HyDE и эксперимент проекта с HyDE разобраны в [[Query Understanding]].
> Здесь — глубже: переписывание follow-up в диалоге, устройство RAG-Fusion, PRF и RM3, Query2doc и варианты HyDE, step-back и выбор техники по eval.
> Каждая техника — лишний вызов LLM или лишний проход поиска, и каждая может увести запрос от того, что просил пользователь.

## Conversational Query Rewriting

Пользователь сначала спросил «Japan tours in April», потом написал «а подешевле?». Что уходит в поиск?

`Standalone query` — запрос, понятный без истории диалога. Реплика «а подешевле?» не несёт ни страны, ни месяца. Вектор от неё ищет «дешёвое» по всему каталогу, и Япония из выдачи пропадает.

Решение — шаг condense перед поиском:

1. Код берёт последние N ходов истории и новую реплику.
2. LLM переписывает их в один standalone query: «cheaper Japan tours in April».
3. Поиск идёт по переписанному запросу.
4. На первом ходе истории нет: вызов пропускают и экономят задержку на большинстве запросов.
5. Если вызов переписчика упал или не уложился в таймаут, поиск идёт по сырой реплике плюс последний структурированный intent из парсера ([[Query Understanding]]).

Правила в промпте переписчика:

1. Сохранить каждое условие из истории, включая исключения («no cruises»), и не добавлять несказанных.
2. Раскрыть местоимения и эллипсис: «там», «такой же», «подешевле».
3. Если реплика меняет тему, старый контекст отбросить. Вернуть только запрос.

```csharp
public sealed class StandaloneQueryRewriter(IChatClient chat)
{
    private const string Rules = "Rewrite the last user message into one standalone tour search query. " +
        "Keep every place, month, budget and exclusion from the history; add nothing; output only the query.";

    public async Task<string> RewriteAsync(IReadOnlyList<ChatMessage> history, string message, CancellationToken ct)
    {
        if (history.Count == 0)
            return message; // первый ход: переписывать нечего, вызов LLM не нужен
        List<ChatMessage> messages = [new(ChatRole.System, Rules), .. history.TakeLast(6) /* ≈3 хода */, new(ChatRole.User, message)];
        ChatResponse response = await chat.GetResponseAsync(messages, cancellationToken: ct);
        return response.Text.Trim();
    }
}
```

`IChatClient.GetResponseAsync` принимает сообщения, необязательные `ChatOptions` и `CancellationToken` и возвращает `ChatResponse`. `ChatResponse.Text` склеивает текст всех сообщений ответа. `Temperature` в коде нет: для Claude Haiku 5.5 Anthropic велит не передавать `temperature`, `top_p` и `top_k` и управлять поведением промптом.

В TREC CAsT 2019 ручные переписывания дали на 35% (относительно) лучший результат, чем лучшая автоматическая система: качество переписывания — узкое место.

В учебном проекте отдельного переписчика нет. роутер отдаёт любое продолжение диалога агенту, и агент сам пишет аргумент поиска по истории ([[AI Agents and Tool Calling]]). Это дороже одного дешёвого вызова, зато нет отдельной стадии.

## Multi-Query and RAG-Fusion

Один запрос промахнулся мимо нужных документов из-за формулировки. Почему бы не спросить пять раз по-разному?

Порядок такой: LLM пишет N переформулировок, поиск идёт по каждой параллельно, затем списки сливаются в один. Исходный запрос стоит добавить отдельным списком: `MultiQueryRetriever` по умолчанию его не ищет (`include_original = False`). Техники различаются слиянием. `MultiQueryRetriever` в LangChain возвращает уникальное объединение и теряет ранги, RAG-Fusion сливает списки через RRF ([[Query Understanding]]). После RRF наверх поднимается документ, который высоко нашли несколько запросов. Формула и веса — в [[Rank Fusion]].

Автор RAG-Fusion проверял его на одном корпоративном чат-боте и оценивал ответы вручную. Ответы вышли точнее и полнее, чем у обычного RAG. Главной проблемой он называет медленный ответ; кроме того, LLM порой генерирует нерелевантные запросы. Это оценка одной системы, а не бенчмарк.

```csharp
// ITourSearch.FindToursAsync(string, CancellationToken) возвращает Task<IReadOnlyList<int>> — id туров по рангу
public sealed class MultiQuerySearch(ITourSearch search)
{
    public async Task<List<int>> FindToursAsync(string userQuery, IReadOnlyList<string> paraphrases, CancellationToken ct)
    {
        string[] queries = [userQuery, .. paraphrases]; // `..` (C# 12) встраивает переформулировки; исходный запрос — отдельный список
        // Все поиски стартуют сразу: задержка = самый медленный поиск, а не сумма
        IReadOnlyList<int>[] lists = await Task.WhenAll(queries.Select(q => search.FindToursAsync(q, ct)));
        return ReciprocalRankFusion.Fuse(lists); // helper из Hybrid Search
    }
}
```

- Цена: вызов LLM, N поисков и N вызовов embedding. Задержка — вызов LLM плюс самый медленный поиск.
- Переформулировки коррелированы и «голосуют» вместе. Вес дают источнику (вектор, BM25), а не каждой переформулировке ([[Rank Fusion]]).

## Pseudo-Relevance Feedback: Rocchio and RM3

Как расширить запрос новыми словами без LLM и без участия пользователя?

`Relevance feedback` — пользователь отмечает релевантные документы, а система сдвигает запрос к ним. Классическая формула Rocchio из системы SMART: `q' = α·q + β·centroid(relevant) − γ·centroid(non-relevant)`. Многие системы ставят γ = 0 и учитывают только релевантные документы.

`Pseudo-relevance feedback (PRF)` — то же без пользователя: релевантными считают top-k первой выдачи. Поиск идёт в два прохода: первая выдача, расширение запроса по top-k, повторный поиск.

RM3 — классический PRF-метод на основе relevance model: новый запрос строится из исходного запроса и feedback-документов. В Pyserini это готовый вызов `set_rm3`: `fb_docs = 10` документов первой выдачи, `fb_terms = 10` термов из них, `original_query_weight = 0.5` — вес исходного запроса при смешивании. В своём стеке RM3 обычно реализуют в коде.

Главный риск — `query drift`. Если top-k нерелевантен, расширение уводит запрос в чужую тему, и результат хуже исходного. Пусть на «castle tour in Scotland» первая выдача про виски: в запрос попадут «distillery» и «whisky».

PRF работает и на векторах. Li et al. считают новый вектор запроса как `α·E(q) + β·Avg(E(p1), …, E(pk))`, без отрицательной части. Такой PRF улучшил dense retrievers и deep rerankers, когда исходный запрос сохранял больший или равный вес. Для pgvector это арифметика над векторами, без LLM:

```csharp
public static class VectorFeedback
{
    // Dense Rocchio PRF: q' = alpha·q + beta·avg(top-k). Плохой top-k сдвигает вектор не туда — query drift
    public static float[] Rocchio(float[] query, IReadOnlyList<float[]> topK, float alpha, float beta) =>
        query.Select((q, i) => alpha * q + beta * topK.Average(doc => doc[i])).ToArray();
}
```

Отличие от LLM-расширения: PRF берёт новые слова из **вашего корпуса**, LLM — из **своих знаний**. PRF не выдумает город, которого нет в каталоге, но и не знает синонимов, которых нет в top-k.

## LLM Expansion: Query2doc and HyDE Variants

HyDE заменяет запрос выдуманным документом. А если не заменять, а дописать?

Query2doc дописывает псевдодокумент к запросу:

1. LLM получает few-shot промпт: в статье k = 4 примера из MS MARCO, модель text-davinci-003.
2. LLM пишет псевдодокумент — короткий текст, отвечающий на запрос.
3. Для BM25 запрос повторяют n = 5 раз и склеивают с псевдодокументом, чтобы исходные слова не утонули в длинном тексте.
4. Для dense retrieval новый запрос — исходный запрос и псевдодокумент через `[SEP]`.

Без дообучения Query2doc поднял BM25 на 3–15% на MS MARCO и TREC DL; на MS MARCO dev MRR@10 вырос с 18.4 до 21.4. Цена — inference LLM: генерация токен за токеном заметно медленнее.

| Техника | Что уходит в поиск | LLM на каждый запрос | Для BM25 | Главный риск |
|---|---|---|---|---|
| Query2doc | запрос + псевдодокумент | да | да | выдуманные термы совпадают точно |
| HyDE | вектор псевдодокумента | да | нет | дрейф к выдумке, потеря отрицаний |
| RM3 / dense PRF | запрос + термы или вектор из top-k | нет | да (RM3) | query drift при плохом top-k |

У HyDE есть варианты, которых нет в аннотации статьи:

- Формула в статье усредняет векторы N сгенерированных документов (Eq. 6–7).
- Вариант Eq. 8 добавляет вектор запроса как (N+1)-е слагаемое; какие N и вариант в экспериментах, статья не говорит (temperature 0.7).
- Фреймворки различаются: LangChain `HypotheticalDocumentEmbedder` усредняет только документы, LlamaIndex `HyDEQueryTransform` по умолчанию (`include_original = True`) добавляет и запрос.

```csharp
public sealed class HydeEmbedder(IEmbeddingGenerator<string, Embedding<float>> embedder)
{
    // Eq. 8: N псевдодокументов + запрос; GenerateAsync → GeneratedEmbeddings, Vector — ReadOnlyMemory<float>
    public async Task<float[]> EmbedQueryAsync(string userQuery, IReadOnlyList<string> hypotheticals, CancellationToken ct)
    {
        GeneratedEmbeddings<Embedding<float>> vectors =
            await embedder.GenerateAsync([.. hypotheticals, userQuery], cancellationToken: ct);
        var mean = new float[vectors[0].Vector.Length];
        foreach (Embedding<float> e in vectors)
            for (int i = 0; i < mean.Length; i++) mean[i] += e.Vector.Span[i] / vectors.Count;
        return mean; // слова пользователя остаются в векторе
    }
}
```

Сверх рисков из таблицы: свой каталог LLM не знает — для внутренних названий туров она напишет общий текст, и вектор уйдёт к «среднему туру».

## Step-Back Prompting and Choosing a Technique

«Можно ли пройти горный тур в апреле с больным коленом?» Поиск по такой фразе находит отзывы про колени. Что искать на самом деле?

Step-back prompting (Zheng et al., Google DeepMind) — два шага:

1. Abstraction: LLM задаёт общий step-back вопрос о понятии или принципе за исходным вопросом.
2. Reasoning: LLM отвечает на исходный вопрос, опираясь на факты об этом понятии.

В retrieval step-back вопрос используют для поиска, найденное идёт в промпт как дополнительный контекст; статья комбинирует поиск по исходному и по step-back вопросу. На PaLM-2L авторы сообщают +7% на MMLU Physics, +11% на Chemistry, +27% на TimeQA и +7% на MuSiQue.

Пример (иллюстрация, не из статьи): step-back вопрос к «колену» — «Какая нагрузка у горных туров разных уровней?». Исходный вопрос находит туры на апрель, step-back — описания уровней активности, и модель получает оба контекста.

Step-back меняет **уровень абстракции**, multi-query меняет **формулировку**: они чинят разные промахи. Выбор техники — наш синтез, не правило из статей:

| Ситуация | Техника | Что платите |
|---|---|---|
| Follow-up в чате | conversational rewrite | вызов LLM со второго хода |
| Короткие расплывчатые запросы, dense | HyDE или Query2doc | вызов LLM на запрос, дрейф к выдумке |
| Несовпадение словаря, BM25, нет бюджета на LLM | RM3 / PRF | второй проход поиска, query drift |
| Промахи на разных формулировках | RAG-Fusion | вызов LLM + N поисков |
| Вопрос требует общего знания | step-back | вызов LLM + второй поиск |
| Точный запрос с условиями | ничего: разобрать фильтры ([[Query Understanding]]) | — |

Технику включают для конкретного типа запросов и только когда eval показывает выигрыш больше шума ([[Retrieval Metrics]], [[LLM Evaluation]]). Эксперимент проекта с HyDE в [[Query Understanding]] показывает, как улучшение «по статье» ухудшило выдачу.

## Pitfalls & Trade-offs

1. **Переписчик теряет условие.** «no cruises» из первого хода исчезает из standalone query третьего, и круизы возвращаются. Лечат правилом в промпте и переносом исключений в структурированном intent.
2. **Расширение тянет не туда.** Query2doc выдумывает цену или город, и BM25 находит именно их; в PRF первая выдача про виски тянет ещё больше виски вместо замков.
3. **Multi-query без исходного запроса.** Переформулировки ушли в одну сторону, и коррелированные списки перевесили слова пользователя.
4. **Компромисс.** Выигрыш — полнота на коротких, расплывчатых и диалоговых запросах. Цена — вызов LLM на критическом пути (у multi-query ещё N поисков), дрейф смысла и новая точка отказа, которой нужен fallback на сырой запрос.

## In Production

Типичная ошибка, не код проекта. Чат над каталогом туров: первый ход «coastal towns in Portugal, no cruises», второй — «а подешевле?».

Версия 1 отправляла реплику в поиск как есть: дешёвые туры по всему каталогу, Португалия пропала. Версия 2 добавила переписчик без правил. Он вернул «cheap tours in Portugal coastal towns»: страна на месте, исключение потеряно, круизы вернулись.

```csharp
// record TourSearchIntent(string? Country, decimal? PriceCap, string[] Excluded); parsed и previous — этого типа
// Фрагмент обработчика чата: rewriter, search, history, message, previous, parsed, logger, ct уже есть
// ❌ BAD: реплика уходит в поиск как есть, без условий прошлых ходов
var raw = await search.FindToursAsync(message, new TourSearchIntent(null, null, []), ct);
// ✅ GOOD
string query = message;
try { query = await rewriter.RewriteAsync(history, message, ct).WaitAsync(TimeSpan.FromSeconds(1), ct); }
catch (Exception ex) when (!ct.IsCancellationRequested)
{
    logger.LogWarning(ex, "Rewrite failed, searching with the raw message"); // поиск деградирует, а не падает
}
// Исключения переносит структура: даже если переписчик их потерял, фильтр их сохранит
var intent = parsed with
{
    Country = parsed.Country ?? previous.Country,
    Excluded = [.. previous.Excluded.Union(parsed.Excluded)],
};
logger.LogInformation("Rewrite {Original} -> {Standalone}", message, query); // пара для eval, после PII-редакции
var hits = await search.FindToursAsync(query, intent, ct);
```

Симптом виден только в диалогах: на одиночных запросах eval зелёный, а на втором ходе исключения тихо пропадают. Поэтому в eval добавляют короткие диалоги из двух-трёх ходов.

## Questions

> [!qard]- Как обработать follow-up вроде «а подешевле?» в RAG-чате, и что может сломаться при переписывании?
> Перед поиском LLM переписывает историю и реплику в standalone query; на первом ходе вызов пропускают. Альтернатива — отдать продолжения агенту, который сам пишет аргумент поиска: дороже, но без отдельной стадии.
> Ломается так: переписчик теряет условие («no cruises»), добавляет несказанное или тянет старую тему. Лечат правилами в промпте, переносом фильтров в структурированном intent и fallback на сырую реплику.

> [!qard]- Что такое RAG-Fusion, чем он отличается от multi-query с объединением, и сколько он стоит?
> N переформулировок, параллельный поиск по каждой, слияние через RRF. `MultiQueryRetriever` возвращает уникальное объединение и теряет ранги; RRF поднимает документы, найденные высоко несколькими запросами.
> Цена: вызов LLM + N поисков, задержка = LLM + самый медленный поиск. Исходный запрос держат отдельным списком, вес дают источнику: переформулировки коррелированы.

> [!qard]- Что такое pseudo-relevance feedback и RM3, и почему они иногда ухудшают выдачу?
> PRF считает top-k первой выдачи релевантными и расширяет по ним запрос: Rocchio сдвигает вектор к центроиду, RM3 смешивает термы feedback-документов с исходным запросом (Pyserini: 10 документов, 10 термов, вес запроса 0.5).
> При плохой первой выдаче расширение уводит запрос в чужую тему — query drift. Плюс второй проход поиска. Зато без LLM и без выдумок: слова берутся из своего корпуса.

> [!qard]- Query2doc или HyDE: дописать запрос псевдодокументом или заменить им запрос? Что выберете для BM25, что для dense?
> Query2doc дописывает: для BM25 запрос повторяют 5 раз и склеивают с псевдодокументом, для dense — запрос `[SEP]` псевдодокумент. Слова пользователя остаются, поэтому для BM25 — Query2doc.
> HyDE заменяет запрос вектором выдумки (в статье — среднее N документов, можно с запросом как (N+1)-м слагаемым); это только dense. Обе стоят вызова LLM, и в обеих выдумка может притянуть то, что пользователь исключил; включают по eval.

> [!qard]- Что такое step-back prompting и когда он помогает в retrieval?
> Сначала LLM задаёт более общий вопрос о принципе, затем отвечает на исходный с опорой на найденное. В RAG ищут по обоим вопросам и дают модели оба контекста.
> Помогает, когда ответу нужно фоновое знание, которого нет в документах с буквальными словами вопроса. В отличие от multi-query, меняет уровень абстракции, а не формулировку. Цена — вызов LLM и второй поиск.

## Related

- [[Query Understanding]] — hub: определения, механизм HyDE, эксперимент проекта, фильтры и intent.
- [[Rank Fusion]] — RRF, веса, коррелированные списки.
- [[Hybrid Search]] — helper `ReciprocalRankFusion`, вектор + BM25.
- [[BM25]] — формула, на которую опирается RM3.
- [[Embeddings and Vector Search]] — векторы, pgvector.
- [[Semantic Caching]] — кэш по переписанному запросу.
- [[Prompt Techniques]] — few-shot и CoT.
- [[AI Agents and Tool Calling]] — агент как переписчик продолжений.
- [[PostgreSQL Full-Text Search]] — словари и синонимы без LLM.
- [[Reranking]], [[Retrieval Metrics]], [[LLM Evaluation]] — что после поиска и как мерить.

## References

- TREC CAsT 2019: The Conversational Assistance Track Overview: https://arxiv.org/abs/2003.13624
- Rackauckas, 2024 — RAG-Fusion: a New Take on Retrieval-Augmented Generation: https://arxiv.org/abs/2402.03367
- Li et al., 2021 — Pseudo Relevance Feedback with Deep Language Models and Dense Retrievers: Successes and Pitfalls: https://arxiv.org/abs/2108.11044
- Pyserini — `LuceneSearcher.set_rm3` source: https://github.com/castorini/pyserini/blob/master/pyserini/search/lucene/\_searcher.py
- Rocchio algorithm (secondary): https://en.wikipedia.org/wiki/Rocchio\_algorithm
- Wang et al., 2023 — Query2doc: Query Expansion with Large Language Models: https://arxiv.org/abs/2303.07678
- Gao et al., 2022 — Precise Zero-Shot Dense Retrieval without Relevance Labels (HyDE): https://arxiv.org/abs/2212.10496
- LangChain — HypotheticalDocumentEmbedder source: https://github.com/langchain-ai/langchain/blob/master/libs/langchain/langchain\_classic/chains/hyde/base.py
- LlamaIndex — HyDEQueryTransform source: https://github.com/run-llama/llama\_index/blob/main/llama-index-core/llama\_index/core/indices/query/query\_transform/base.py
- Zheng et al., 2023 — Take a Step Back: Evoking Reasoning via Abstraction in Large Language Models: https://arxiv.org/abs/2310.06117
- Microsoft Learn — IChatClient.GetResponseAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.ichatclient.getresponseasync
- Microsoft Learn — ChatResponse.Text: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponse.text
- Microsoft Learn — IEmbeddingGenerator.GenerateAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.iembeddinggenerator-2.generateasync
- Microsoft Learn — Embedding<T>.Vector: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.embedding-1.vector
- Microsoft Learn — Task.WhenAll: https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.whenall
- Microsoft Learn — Collection expressions: https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/operators/collection-expressions
- Anthropic — Claude Haiku 5.5 migration guide: https://platform.claude.com/docs/en/models/haiku-5-5/migration-guide
