---
publish: true
title: Query Rewriting
created: 2026-12-07
modified: 2026-12-08T14:13:58.364Z
published: 2026-12-08T14:13:58.364Z
tags:
  - query-understanding
  - information-retrieval
  - query-expansion
summary: "Как превратить реплику пользователя в один или несколько хороших поисковых запросов: переписывание follow-up в чате, multi-query и RAG-Fusion, pseudo-relevance feedback, Query2doc, варианты HyDE и step-back — и как выбрать по eval."
status: done
order: 12
prereqs:
  - "[[Query Understanding]]"
  - "[[Rank Fusion]]"
---

> [!summary]
> Query rewriting превращает реплику пользователя в один или несколько поисковых запросов, которые находят то, что он имел в виду.
> Определения rewriting, expansion и multi-query и механизм HyDE разобраны в [[Query Understanding]].
> Здесь глубже: переписывание follow-up в диалоге, RAG-Fusion, PRF и RM3, Query2doc, step-back и выбор техники по eval.
> Каждая техника — лишний вызов LLM или лишний проход поиска, и каждая может увести запрос от того, что просил пользователь.

## Conversational Query Rewriting

Пользователь спросил «Japan tours in April», потом написал «а подешевле?». Что уходит в поиск?

`Standalone query` — запрос, понятный без истории диалога. В реплике «а подешевле?» нет ни страны, ни месяца. Вектор от неё ищет «дешёвое» по всему каталогу, и Япония пропадает.

Решение — шаг condense перед поиском:

1. Код берёт последние несколько ходов истории и новую реплику.
2. LLM переписывает их в один standalone query: «cheaper Japan tours in April».
3. Поиск идёт по переписанному запросу.
4. На первом ходе истории нет: вызов пропускают.
5. Переписчик упал или не уложился в таймаут — поиск идёт по сырой реплике плюс последний структурированный intent.

Правила в промпте переписчика: сохранить каждое условие из истории, включая исключения («no cruises»), и не добавлять несказанных; раскрыть «там», «такой же»; при смене темы старый контекст отбросить.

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

Качество переписывания — узкое место. В TREC CAsT 2019 ручные переписывания дали на 35% лучший результат, чем лучшая автоматическая система.

Альтернатива отдельному переписчику — отдать продолжения диалога агенту, который сам пишет аргумент поиска ([[AI Agents]]). Так сделано в учебном проекте: дороже одного дешёвого вызова, зато нет отдельной стадии.

## Multi-Query and RAG-Fusion

Один запрос промахнулся мимо нужных документов из-за формулировки. Почему бы не спросить пять раз по-разному?

LLM пишет N переформулировок, поиск идёт по каждой параллельно, списки сливаются в один. Техники различаются слиянием:

- `MultiQueryRetriever` в LangChain возвращает уникальное объединение и теряет ранги. Исходный запрос он по умолчанию не ищет.
- RAG-Fusion сливает списки через RRF. Наверх поднимается документ, который высоко нашли несколько запросов ([[Rank Fusion]]).

Автор RAG-Fusion проверял его на одном чат-боте с ручной оценкой: ответы точнее и полнее, но медленнее. Это оценка одной системы, а не бенчмарк.

```csharp
// ITourSearch.FindToursAsync(string query, TourSearchIntent intent, CancellationToken ct) — id туров по рангу
// TourSearchIntent(string? Country, decimal? PriceCap, string[] Excluded); TourSearchIntent.Empty — без условий
public sealed class MultiQuerySearch(ITourSearch search)
{
    public async Task<List<int>> FindToursAsync(string userQuery, IReadOnlyList<string> paraphrases, CancellationToken ct)
    {
        string[] queries = [userQuery, .. paraphrases]; // исходный запрос — отдельный список
        // Все поиски стартуют сразу: задержка = самый медленный поиск, а не сумма
        IReadOnlyList<int>[] lists = await Task.WhenAll(queries.Select(q => search.FindToursAsync(q, TourSearchIntent.Empty, ct)));
        return Fuse(lists); // RRF-helper Fuse из Hybrid Search
    }
}
```

Цена: вызов LLM, N поисков и N вызовов embedding. Переформулировки коррелированы и «голосуют» вместе, поэтому вес дают источнику (вектор, BM25), а не каждой переформулировке.

## Pseudo-Relevance Feedback

Как расширить запрос новыми словами без LLM и без участия пользователя?

`Relevance feedback` — пользователь отмечает релевантные документы, и система сдвигает запрос к ним. Классика — алгоритм Rocchio: запрос сдвигается к центру релевантных документов.

`Pseudo-relevance feedback (PRF)` — то же без пользователя: релевантными считают top-k первой выдачи. Поиск идёт в два прохода: выдача, расширение запроса по top-k, повторный поиск.

RM3 — классический PRF-метод: новый запрос смешивает исходный запрос с термами из feedback-документов. В Pyserini это готовый вызов `set_rm3` (по умолчанию 10 документов и 10 термов).

PRF работает и на векторах: новый вектор запроса — взвешенная сумма исходного вектора и среднего вектора top-k. По Li et al., это улучшает dense retrievers, если исходный запрос сохраняет не меньший вес.

Главный риск — `query drift`. Если top-k нерелевантен, расширение уводит запрос в чужую тему. На «castle tour in Scotland» первая выдача про виски — и в запрос попадут «distillery» и «whisky».

PRF берёт новые слова из **вашего корпуса**, LLM — из **своих знаний**. PRF не выдумает город, которого нет в каталоге, но и не знает синонимов, которых нет в top-k.

## LLM Expansion: Query2doc and HyDE

HyDE заменяет запрос выдуманным документом. А если не заменять, а дописать?

Query2doc: LLM по нескольким few-shot примерам пишет псевдодокумент — короткий ответ на запрос. Для BM25 исходный запрос повторяют несколько раз и склеивают с псевдодокументом, чтобы слова пользователя не утонули. Для dense retrieval запрос и псевдодокумент склеивают через `[SEP]`. Без дообучения Query2doc поднял BM25 на 3–15%. Цена — генерация LLM на каждый запрос.

| Техника | Что уходит в поиск | LLM на запрос | Для BM25 | Главный риск |
|---|---|---|---|---|
| Query2doc | запрос + псевдодокумент | да | да | выдуманные термы совпадают точно |
| HyDE | вектор псевдодокумента | да | нет | дрейф к выдумке, потеря отрицаний |
| RM3 / dense PRF | запрос + термы или вектор из top-k | нет | да (RM3) | query drift при плохом top-k |

У HyDE есть варианты. Статья усредняет векторы нескольких сгенерированных документов; вариант формулы добавляет к ним и вектор запроса, чтобы слова пользователя остались. Фреймворки здесь расходятся: LangChain `HypotheticalDocumentEmbedder` усредняет только документы, LlamaIndex `HyDEQueryTransform` по умолчанию добавляет и запрос.

Свой каталог LLM не знает. Для внутренних названий туров она напишет общий текст, и вектор уйдёт к «среднему туру».

## Step-Back Prompting and Choosing a Technique

«Можно ли пройти горный тур в апреле с больным коленом?» Поиск по такой фразе находит отзывы про колени. Что искать на самом деле?

Step-back prompting (Zheng et al., Google DeepMind) — два шага:

1. Abstraction: LLM задаёт общий вопрос о принципе за исходным вопросом.
2. Reasoning: LLM отвечает на исходный вопрос, опираясь на факты об этом принципе.

В retrieval ищут и по исходному, и по step-back вопросу, оба результата идут в промпт. Иллюстрация (не из статьи): к «колену» step-back вопрос — «Какая нагрузка у горных туров разных уровней?».

Step-back меняет **уровень абстракции**, multi-query — **формулировку**: они чинят разные промахи. Выбор техники — наш синтез, не правило из статей:

| Ситуация | Техника | Что платите |
|---|---|---|
| Follow-up в чате | conversational rewrite | вызов LLM со второго хода |
| Короткие расплывчатые запросы, dense | HyDE или Query2doc | вызов LLM, дрейф к выдумке |
| Несовпадение словаря, нет бюджета на LLM | RM3 / PRF | второй проход, query drift |
| Промахи на разных формулировках | RAG-Fusion | вызов LLM + N поисков |
| Нужно общее знание | step-back | вызов LLM + второй поиск |
| Точный запрос с условиями | разбор фильтров ([[Query Understanding]]) | — |

Технику включают для конкретного типа запросов и только когда eval показывает выигрыш больше шума ([[Retrieval Metrics]], [[LLM Evaluation]]).

## Pitfalls & Trade-offs

1. **Переписчик теряет условие.** «no cruises» из первого хода исчезает из standalone query третьего, и круизы возвращаются. Лечат правилом в промпте и переносом исключений в структурированном intent.
2. **Расширение тянет не туда.** Query2doc выдумывает цену или город, и BM25 находит именно их; в PRF первая выдача про виски тянет ещё больше виски.
3. **Multi-query без исходного запроса.** Переформулировки ушли в одну сторону, и коррелированные списки перевесили слова пользователя.
4. **Компромисс.** Выигрыш — полнота на коротких, расплывчатых и диалоговых запросах. Цена — вызов LLM на критическом пути, дрейф смысла и новая точка отказа, которой нужен fallback на сырой запрос.

## In Production

Типичная ошибка. Чат над каталогом туров: первый ход «coastal towns in Portugal, no cruises», второй — «а подешевле?».

Версия 1 отправляла реплику в поиск как есть: дешёвые туры по всему каталогу, Португалия пропала. Версия 2 добавила переписчик без правил. Он вернул «cheap tours in Portugal coastal towns»: страна на месте, исключение потеряно, круизы вернулись.

```csharp
// ❌ BAD: реплика уходит в поиск как есть, без условий прошлых ходов
var raw = await search.FindToursAsync(message, TourSearchIntent.Empty, ct); // Empty: никаких условий из прошлых ходов
// ✅ GOOD
string query = message;
// WaitAsync перестаёт ждать через 1 с, но сам вызов LLM не отменяет
try { query = await rewriter.RewriteAsync(history, message, ct).WaitAsync(TimeSpan.FromSeconds(1), ct); }
catch (Exception ex) when (!ct.IsCancellationRequested)
{
    logger.LogWarning(ex, "Rewrite failed, searching with the raw message"); // поиск деградирует, а не падает
}
// Исключения переносит структура: даже если переписчик их потерял, фильтр их сохранит
// parsed — intent текущей реплики, previous — intent прошлого хода (разбор — в [[Query Understanding]])
var intent = parsed with
{
    Country = parsed.Country ?? previous.Country,
    Excluded = [.. previous.Excluded.Union(parsed.Excluded)],
};
var hits = await search.FindToursAsync(query, intent, ct);
```

Симптом виден только в диалогах: на одиночных запросах eval зелёный, а на втором ходе исключения тихо пропадают. Поэтому в eval добавляют короткие диалоги из двух-трёх ходов.

## Questions

> [!qard]- Как обработать follow-up вроде «а подешевле?» в RAG-чате, и что может сломаться?
> Перед поиском LLM переписывает историю и реплику в standalone query; на первом ходе вызов пропускают. Альтернатива — агент, который сам пишет аргумент поиска: дороже, но без отдельной стадии.
> Ломается так: переписчик теряет условие («no cruises»), добавляет несказанное или тянет старую тему. Лечат правилами в промпте, переносом фильтров в структурированном intent и fallback на сырую реплику.

> [!qard]- Что такое RAG-Fusion, чем он отличается от multi-query с объединением, и сколько стоит?
> N переформулировок, параллельный поиск по каждой, слияние через RRF. `MultiQueryRetriever` возвращает уникальное объединение и теряет ранги; RRF поднимает документы, найденные высоко несколькими запросами.
> Цена: вызов LLM + N поисков. Исходный запрос держат отдельным списком, вес дают источнику: переформулировки коррелированы.

> [!qard]- Что такое pseudo-relevance feedback и RM3, и почему они иногда ухудшают выдачу?
> PRF считает top-k первой выдачи релевантными и расширяет по ним запрос: RM3 добавляет термы feedback-документов, dense PRF сдвигает вектор к их среднему.
> При плохой первой выдаче расширение уводит запрос в чужую тему — query drift. Плюс второй проход поиска. Зато без LLM и без выдумок: слова берутся из своего корпуса.

> [!qard]- Query2doc или HyDE: что выберете для BM25, что для dense?
> Query2doc дописывает псевдодокумент к запросу, слова пользователя остаются, поэтому для BM25 — Query2doc. HyDE заменяет запрос вектором выдумки, это только dense.
> Обе стоят вызова LLM, и в обеих выдумка может притянуть то, что пользователь исключил. Включают по eval.

> [!qard]- Что такое step-back prompting и когда он помогает в retrieval?
> Сначала LLM задаёт более общий вопрос о принципе, затем отвечает на исходный с опорой на найденное. Ищут по обоим вопросам и дают модели оба контекста.
> Помогает, когда ответу нужно фоновое знание, которого нет в документах с буквальными словами вопроса. Меняет уровень абстракции, а не формулировку. Цена — вызов LLM и второй поиск.

## Related

- [[Query Understanding]] — hub: определения, механизм HyDE, эксперимент проекта, фильтры и intent.
- [[Rank Fusion]] — RRF, веса, коррелированные списки.
- [[Hybrid Search]] — RRF-helper `Fuse`, вектор + BM25.
- [[Full-Text Search#BM25 Ranking]] — BM25, первый проход, поверх которого Pyserini делает RM3.
- [[Vector Search]] — векторы, pgvector.
- [[Semantic Caching]] — кэш по переписанному запросу.
- [[Prompt Techniques]] — few-shot и CoT.
- [[AI Agents]] — агент как переписчик продолжений.
- [[Full-Text Search]] — словари и синонимы без LLM.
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
- Microsoft Learn — Task.WhenAll: https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.whenall
