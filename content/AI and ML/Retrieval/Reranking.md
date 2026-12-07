---
publish: true
title: Reranking
created: 2026-12-07
modified: 2026-12-07T14:44:31.755Z
published: 2026-12-07T14:44:31.755Z
tags:
  - reranking
  - information-retrieval
  - llm
  - search
summary: "Двухэтапный поиск: быстрый retrieval находит кандидатов, точная модель (cross-encoder или LLM) переставляет их. Как выбрать модель и число кандидатов, защититься от ответа LLM и оправдать лишние секунды."
status: done
---

> [!summary]
> Reranking — второй этап поиска: быстрый retrieval находит top-K кандидатов по всему индексу, а точная, но дорогая модель (cross-encoder или LLM) переставляет только их.
> Reranker улучшает порядок, но не находит то, что пропустил первый этап.
> Senior должен уметь выбрать K, обосновать добавленную latency цифрами eval и сделать так, чтобы сбой reranker'а не ронял поиск.

## Retrieve-then-Rerank

Зачем второй этап, если vector search уже вернул top-10 по cosine similarity?

Сначала два термина. `Recall` — нашёлся ли нужный документ вообще, есть ли он среди результатов. Качество ранжирования (precision наверху) — стоит ли нужный документ первым, а не седьмым.

Vector search сравнивает готовые векторы и ни разу не читает запрос и документ вместе. Cross-encoder читает их вместе (attention по обоим текстам) и ранжирует точнее. Отсюда два этапа:

1. **Stage 1 — retrieval.** BM25, vector search или hybrid. Дёшево проходит по всему индексу и возвращает top-K кандидатов.
2. **Stage 2 — rerank.** Точная модель оценивает каждую пару (query, candidate) только для этих K и возвращает top-N.

Одной моделью не обойтись. Оценить точной моделью тысячи или миллионы пар слишком медленно, поэтому retriever готовит ей около 100 кандидатов.

Главное правило: reranker только переставляет. Документ, который stage 1 не вернул, reranker никогда не увидит. Recall — работа stage 1.

```mermaid
flowchart LR
    Q[Запрос] --> QU[Query Understanding] --> R["Stage 1: hybrid retrieval, top-K"] --> RR["Stage 2: reranker, top-N"] --> UI["UI / RAG context"]
```

Running example — учебный проект: AI-поиск по небольшому каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector). В каталоге 67 туров. После поиска LLM переставляет 10 кандидатов и пишет причину для каждого.

RRF из [[Hybrid Search]] тоже меняет порядок, но это слияние нескольких списков по рангам. Модель, которая читает запрос и документ, там не участвует.

## Bi-Encoder vs Cross-Encoder

Почему cross-encoder точнее embeddings-поиска, но им нельзя пройтись по всему каталогу?

`Bi-encoder` кодирует каждый текст отдельно в вектор (embedding). Векторы документов считают заранее и кладут в индекс, на запросе остаётся закодировать запрос и найти ближайшие векторы. Подробно — в [[Embeddings and Vector Search]].

`Cross-encoder` подаёт запрос и документ в transformer одновременно, одним входом, и attention идёт сразу по обоим текстам. На выходе одно число — релевантность пары, а не вектор.

Отсюда цена. У cross-encoder нет вектора документа, который можно посчитать заранее и проиндексировать. Каждую пару (query, document) модель считает во время запроса: K кандидатов — K прогонов модели.

Масштаб из статьи Sentence-BERT: найти самую похожую пару среди 10 000 предложений с BERT — около 50 миллионов прогонов, примерно 65 часов. С bi-encoder (SBERT) — около 5 секунд.

| | Bi-encoder | Cross-encoder |
|---|---|---|
| Вход | один текст | пара (query, document) |
| Выход | вектор | одна оценка релевантности |
| Что считается заранее | все векторы документов | ничего |
| Цена на запрос | одно кодирование + поиск по индексу | K прогонов модели |
| Роль | stage 1, весь индекс | stage 2, только кандидаты |

### Late Interaction (ColBERT)

ColBERT (Khattab & Zaharia, 2020) — промежуточный вариант. Запрос и документ кодируются независимо, поэтому представления документов можно посчитать офлайн. Но документ хранится не одним вектором, а вектором на каждый токен. Для каждого токена запроса берётся максимальное сходство с токенами документа (MaxSim), и эти максимумы суммируются.

Выигрыш: сравнение тоньше, чем у одного вектора, а документы по-прежнему считаются заранее. Цена: индекс хранит вектор на каждый токен, поэтому он больше. Цифры и сжатие — в [[ColBERT and Late Interaction]].

## Reranker Models and APIs

Какой reranker взять: open-source модель у себя или Rerank API?

Есть два семейства. Специализированные rerank-модели обучены оценивать пару (query, document). LLM как reranker получает список кандидатов в промпте — о нём раздел ниже. Rerank-модели на 2026-12-07:

- **Cohere Rerank:** `rerank-v5.0-pro` (у Cohere «highest-quality»), `rerank-v5.0-fast`, линейка v4.0, а также `rerank-v3.5` и модели v3.0.
- **Voyage AI:** текущие `rerank-3` и `rerank-3-lite`; `rerank-2.5` уже в «Older models».
- **Jina AI:** флагман `jina-reranker-v3.5` — multilingual listwise reranker на 0.6B параметров.
- **Open-source:** BAAI `bge-reranker-v2-m3`, лицензия Apache-2.0, multilingual (по карточке модели).

У hosted API одна форма: на вход `query`, список `documents` и `top_n`, на выход список `{ index, relevance_score }`, отсортированный по релевантности. У Voyage вместо `top_n` параметр `top_k`. Важная деталь: `index` — позиция документа в списке, который вы отправили, а не ваш id.

```csharp
using System.Net.Http.Json;
using System.Text.Json.Serialization;

public sealed record TourCandidate(int TourId, string Title, string Summary);

// PostAsJsonAsync пишет имена в camelCase; поле top_n называем явно
public sealed record RerankRequest(string Model, string Query, IReadOnlyList<string> Documents,
    [property: JsonPropertyName("top_n")] int TopN);
public sealed record RerankResult(int Index);
public sealed record RerankResponse(IReadOnlyList<RerankResult> Results);

// typed HttpClient: BaseAddress https://api.cohere.com/ и ключ задаются при регистрации
public sealed class TourReranker(HttpClient http)
{
    public async Task<IReadOnlyList<TourCandidate>> RerankAsync(
        string query, IReadOnlyList<TourCandidate> candidates, int topN, CancellationToken ct)
    {
        var documents = candidates.Select(c => $"{c.Title}. {c.Summary}").ToList();
        var request = new RerankRequest("rerank-v5.0-fast", query, documents, topN);

        using var response = await http.PostAsJsonAsync("v2/rerank", request, ct);
        response.EnsureSuccessStatusCode();
        var body = await response.Content.ReadFromJsonAsync<RerankResponse>(ct);

        // API возвращает позицию в нашем списке, а не id тура
        return body!.Results.Select(r => candidates[r.Index]).ToList();
    }
}
```

Score сравнивайте только внутри одного ответа. У Cohere он нормализован в \[0, 1], но 0.9 не значит «вдвое релевантнее, чем 0.45». Откалиброванным Cohere называет score только у моделей v5.0. У bge score сырой, в \[0, 1] его переводят через sigmoid. Шкала зависит от модели, поэтому порог, подобранный на одной модели, после смены модели перепроверяют на golden set.

Длинный документ молча обрезается. У Cohere `max_tokens_per_doc` по умолчанию 4096 токенов, у Voyage `truncation` по умолчанию включён. `jina-reranker-v2-base-multilingual` берёт 1 024 токена. Хвост длинного описания тура модель может просто не увидеть.

В документации Microsoft.Extensions.AI (на 2026-09) есть `IChatClient`, `IEmbeddingGenerator` и `IImageGenerator`, абстракции для reranking нет. В .NET остаются typed `HttpClient` к API вендора или своя модель через ONNX Runtime — это в [[Cross-Encoder Rerankers]].

В учебном проекте LLM gateway не даёт rerank API: `/rerank` отвечает 404, Cohere и Voyage через него недоступны. Поэтому reranker — та же LLM с меньшим уровнем reasoning.

## Candidate Set Size

Сколько кандидатов отдавать reranker'у: 10, 50 или 200?

K — потолок recall. Нужный тур на 30-й позиции, а K = 20: никакой reranker его не покажет. Цена тоже растёт с K. Cross-encoder делает K прогонов модели. LLM listwise получает K документов в одном промпте: больше input-токенов, дольше ответ, ближе граница context window.

Как выбрать K:

1. На golden set измерьте recall@K первого этапа: в какой доле запросов нужный документ попал в top-K.
2. Возьмите K, после которого recall почти перестаёт расти.
3. Прогоните rerank на нескольких K и сравните nDCG@10 и latency: у LLM listwise качество может падать с ростом K. Метрики и golden set — в [[LLM Evaluation]].

Чисел два, а не одно. K — сколько кандидатов входит в reranker. N — сколько уходит в UI или в контекст RAG. Всегда N ≤ K.

В учебном проекте K = 10 выиграл у 15 и 20: nDCG@10 на dev 0.823 против 0.810 и 0.786. Каталогу на 100 000 документов K снова выбирают замером, а не по аналогии.

## LLM Reranking: Pointwise, Pairwise, Listwise

Как заставить LLM переранжировать результаты и почему listwise встречается чаще, чем pointwise?

**Pointwise.** Каждый документ оценивается отдельно: «оцени релевантность от 0 до 10». Вызовы идут параллельно. Но pointwise-подходу нужны откалиброванные оценки, сравнимые между вызовами, а у LLM этого никто не гарантирует.

**Pairwise.** Модель отвечает, какой из двух документов лучше: Pairwise Ranking Prompting (PRP, Qin et al., 2023). Сравнение всех пар стоит O(N²) вызовов, зато они идут параллельно и почти не зависят от порядка входа. Вариант с heapsort стоит O(N log N).

**Listwise.** Все кандидаты в одном промпте, модель возвращает перестановку: номера документов по убыванию релевантности. Так работает RankGPT (Sun et al., 2023). Один вызов видит всех кандидатов сразу и сравнивает их между собой.

Если кандидатов больше, чем влезает в промпт, RankGPT использует sliding window. Окно размера w переранжируется целиком, потом сдвигается на шаг s к началу списка. Проход идёт от конца к началу, поэтому хорошие документы «всплывают» наверх. В экспериментах статьи окно 20, шаг 10. Это настройки статьи, а не значения по умолчанию. Варианты PRP, setwise и дистиллированные listwise-модели — в [[LLM Rerankers]].

В учебном проекте один listwise-вызов на 10 кандидатов: модель возвращает порядок и короткие причины. Упрощённый вариант промпта ниже нумерует кандидатов короткими номерами вместо id из базы: ответ короче, и его проще проверить:

```csharp
// фрагмент TourLlmReranker.BuildPrompt(string query, IReadOnlyList<TourCandidate> candidates)
var lines = candidates.Select((c, i) => $"[{i + 1}] {c.Title} — {c.Summary}");

var prompt = $$"""
    Запрос: {{query}}
    Кандидаты:
    {{string.Join("\n", lines)}}
    Верни JSON: {"ranking": [номера кандидатов, лучший первым], "reasons": [причины в том же порядке]}
    """;
```

## Position Bias and Output Validation

Почему LLM-reranker даёт другой порядок, если перемешать кандидатов на входе?

`Position bias` — зависимость результата от того, в каком порядке кандидаты пришли в промпт. В RankGPT стандартный начальный порядок — выдача BM25. Авторы пробовали случайный и обратный порядок: качество сильно зависит от начального порядка (gpt-3.5-turbo, TREC-DL19).

Как снизить:

1. Подавайте кандидатов в порядке stage 1, а не в случайном.
2. Где порядок критичен, прогоните несколько перестановок и агрегируйте; каждая перестановка — ещё один вызов. Альтернатива — PRP-Allpair: почти не зависит от порядка, но стоит O(N²) вызовов.
3. Проверяйте стабильность порядка на golden set. Что temperature гарантирует и чего нет, разобрано в [[LLM Fundamentals]].

Ответ модели — недоверенный ввод. В нём бывают номер, которого вы не отправляли (11 при 10 кандидатах), один номер дважды, пропущенные кандидаты и обрезанный JSON. Правила: выкинуть неизвестные номера, убрать дубли, дописать пропущенных в порядке stage 1. При любой ошибке или timeout вернуть порядок stage 1 (fail open). Альтернатива — один повтор запроса с текстом ошибки, потом fallback.

```csharp
// фрагмент TourLlmReranker.ApplyRanking(IReadOnlyList<int> ranking, IReadOnlyList<TourCandidate> candidates)
// ranking — номера из ответа модели, например [3, 1, 11, 3]
var byId = candidates
    .Select((c, i) => (ShortId: i + 1, Tour: c))
    .ToDictionary(x => x.ShortId, x => x.Tour);

// ❌ BAD: модель вернула id 11, а кандидатов 10 → KeyNotFoundException, поиск падает
var bad = ranking.Select(id => byId[id]).ToList();

// ✅ GOOD: только известные номера, без дублей
var seen = ranking.Where(byId.ContainsKey).Distinct().ToList();
var good = seen.Select(id => byId[id])
    .Concat(candidates.Where((c, i) => !seen.Contains(i + 1))) // пропущенных добавляем в порядке stage 1
    .ToList();
```

## Latency and Cost

Reranking добавил почти 3 секунды к поиску — как это обосновать или убрать?

Cross-encoder делает K прогонов модели на запрос; сколько это миллисекунд, зависит от модели и железа — измеряйте. LLM listwise генерирует ответ по одному токену: перестановку, причины и скрытый reasoning. Поэтому счёт идёт на секунды.

В учебном проекте rerank с базовой настройкой добавлял 3.8 s. С reasoning Low — 2.9 s: качество в пределах шума, на 25% быстрее и на 30% дешевле. Reasoning None дал 1.6 s, но качество упало, и вариант отклонили. Rerank стоит около \$0.0006 на поиск. Полная таблица по уровням reasoning — в [[LLM Fundamentals]].

Обосновывают reranker через eval. `nDCG@10` — качество порядка в первых 10 результатах, 1.0 означает идеальный порядок. Сравните nDCG@10 с reranker'ом и без него на одном golden set: reranker остаётся, только если прирост стоит добавленных секунд. В учебном проекте rerank поднял nDCG@10 с 0.777 до 0.823 на dev (test: 0.745 → 0.785) ценой 3.8 s. Reasoning Low отдал 0.006 (0.817 / 0.780) и вернул почти секунду. Подробнее — в [[LLM Evaluation]].

Рычаги: меньше K и короче текст кандидата; ниже reasoning effort или модель быстрее; cross-encoder API вместо LLM; кэш по ключу (query, ids кандидатов); timeout с fallback на порядок stage 1. Если stage 1 вернул один результат, rerank пропускают: переставлять нечего.

| | Cross-encoder API | LLM listwise |
|---|---|---|
| Latency | K прогонов модели, измеряйте | секунды на генерацию |
| Цена | отдельный вендор и тариф | input + output токены LLM |
| Инструкции и причины | нет, только score | следует промпту, объясняет выбор |
| Хостинг | API вендора или своя модель | та же LLM, что уже есть |
| Порядок входа | не важен: каждая пара оценивается отдельно | влияет на результат |
| Сбой формата | нет, ответ — числа | невалидный или обрезанный JSON |

## Pitfalls & Trade-offs

1. **Ждать от reranker'а recall.** «Тур в Альпы» лежит на 25-й позиции stage 1, а K = 10. Команда неделю правит промпт reranker'а, тур так и не появляется. Чините stage 1 или поднимайте K.
2. **Верить номерам от LLM.** Чужой номер роняет поиск `KeyNotFoundException`, пропущенный номер молча убирает тур из выдачи. Проверяйте ответ, как в разделе про output validation.
3. **Жёсткий порог score.** `RelevanceScore > 0.5` подобрали на одной модели. После смены модели шкала другая, и выдача пустеет. Порог перепроверяют на golden set при каждой смене модели.
4. **Молчаливая обрезка длинных документов.** Нужный факт стоит после лимита токенов, и модель его не видит. Отправляйте компактный текст кандидата.
5. **Position bias.** Перемешанный вход даёт другой порядок. Подавайте кандидатов в порядке stage 1 и проверяйте стабильность на golden set.
6. **LLM listwise против cross-encoder.** Выигрыш: модель следует инструкциям, объясняет выбор, и не нужен второй вендор, если у gateway нет rerank API. Цена: секунды latency на каждом поиске, деньги за каждый вызов, порядок зависит от входа, а ответ может оборваться.

## In Production

Учебный проект. В 13% запросов ответ reranker'а обрывался на лимите `MaxOutputTokens = 1000`: скрытый reasoning съедал бюджет (механизм — в [[LLM Fundamentals]]). Поиск не падал: при сбое код оставлял порядок stage 1. Поэтому обрывы выглядели как тихая потеря качества и нашлись по счётчику сбоев в eval. Лимит подняли до 3000, сбоев стало 0. Урок: fail open нужен, но каждый fallback считают метрикой, иначе он прячет баг.

```csharp
// ❌ BAD — наивная версия (упрощённо); chat — IChatClient,
// WebJson = new JsonSerializerOptions(JsonSerializerDefaults.Web), RerankAnswer(int[] Ranking, string[] Reasons)
// 1000 токенов делят reasoning и JSON: обрывок JSON не парсится → JsonException уходит в search endpoint → 500
var options = new ChatOptions { MaxOutputTokens = 1000 };
var response = await chat.GetResponseAsync(prompt, options, ct);
var answer = JsonSerializer.Deserialize<RerankAnswer>(response.Text, WebJson)!;
return ApplyRanking(answer.Ranking, candidates);
```

```csharp
// ✅ GOOD — тот же фрагмент: лимит по замерам + fail open на порядок stage 1
var options = new ChatOptions { MaxOutputTokens = 3000 };
var response = await chat.GetResponseAsync(prompt, options, ct);
if (response.FinishReason == ChatFinishReason.Length)
    return candidates; // обрезанный ответ → отдаём порядок stage 1, а не ошибку
try
{
    var answer = JsonSerializer.Deserialize<RerankAnswer>(response.Text, WebJson);
    return answer?.Ranking is { } ranking ? ApplyRanking(ranking, candidates) : candidates;
}
catch (JsonException)
{
    return candidates; // сломанный JSON → тот же fallback
}
```

`ChatResponse.FinishReason` имеет тип `ChatFinishReason?`, а `ChatFinishReason.Length` значит, что модель упёрлась в лимит длины. OpenAI-адаптер Microsoft.Extensions.AI переводит OpenAI `length` в `ChatFinishReason.Length`. Fail open в проекте был; проверки `FinishReason` нет — это рекомендуемая защита сверху: обрыв виден в логе как `Length`, а не как загадочный `JsonException`. Timeout и сетевые ошибки ловят так же, на уровень выше; отмену самим пользователем (`ct`) не глотают.

> [!warning] Unverified
> Сработает, только если LLM gateway возвращает finish reason `length` — не проверено, поэтому в GOOD-версии есть и `catch (JsonException)`.

## Questions

> [!qard]- Чем bi-encoder отличается от cross-encoder, и почему cross-encoder не используют для поиска по всей базе?
> Bi-encoder кодирует запрос и документ отдельно в векторы. Векторы документов считаются заранее, поиск — одно кодирование запроса и lookup ближайших соседей.
> Cross-encoder читает пару (query, document) целиком и выдаёт одну оценку. Вектора документа нет, поэтому каждую пару считают во время запроса: миллион документов — миллион прогонов модели на каждый запрос. Масштаб из Sentence-BERT: самая похожая пара среди 10 000 предложений — около 65 часов против 5 секунд у bi-encoder.
> Поэтому cross-encoder стоит на втором этапе и видит только кандидатов. ColBERT — компромисс: векторы на каждый токен, посчитанные заранее, но индекс больше.

> [!qard]- Зачем retrieve-then-rerank и как выбрать, сколько кандидатов отдавать reranker'у?
> Быстрый retriever проходит по всему индексу и отвечает за recall. Точная модель переставляет только top-K и отвечает за порядок наверху.
> K — потолок recall: чего нет в top-K, reranker не покажет. K выбирают по recall@K первого этапа на golden set: берут K, где кривая выходит на плато, и проверяют бюджет latency.
> Чем больше K, тем выше потолок, но тем больше прогонов модели или токенов в промпте. Короткий текст кандидата позволяет поднять K за ту же цену. У LLM listwise длинный список может ещё и снизить качество — проверяйте на golden set.

> [!qard]- Pointwise, pairwise, listwise LLM reranking: чем отличаются и что вы бы выбрали?
> Pointwise оценивает каждый документ отдельно: просто и параллельно, но нужны оценки, сравнимые между вызовами, а LLM этого не гарантирует.
> Pairwise (PRP) сравнивает пары: все пары — O(N²) вызовов, зато почти без зависимости от порядка; через heapsort — O(N log N).
> Listwise (RankGPT) отдаёт всех кандидатов в один промпт и получает перестановку; длинные списки идут sliding window от конца к началу. Для десятков кандидатов я бы взял listwise: один вызов. Цена — валидация ответа и position bias.

> [!qard]- Что такое position bias у LLM-reranker'а и как его снизить?
> Результат зависит от порядка, в котором кандидаты пришли в промпт. В RankGPT качество сильно менялось при случайном и обратном начальном порядке.
> Кандидатов подают в порядке stage 1 и проверяют стабильность на golden set. Где порядок критичен — несколько перестановок с агрегацией или PRP-Allpair.
> Цена: каждая перестановка — ещё один вызов, а PRP-Allpair стоит O(N²) вызовов.

> [!qard]- Reranking добавил секунды к latency поиска — как решить, оставлять ли его?
> Сравнить nDCG@10 с reranker'ом и без него на одном golden set и положить прирост рядом с добавленными секундами и ценой.
> Если оставляем, крутим рычаги: меньше K, короче кандидаты, ниже reasoning effort, cross-encoder API, кэш, timeout с fallback на stage 1. В учебном проекте reasoning Low дал качество в пределах шума за 2.9 s вместо 3.8 s.
> Если прирост в пределах шума, reranker убирают: секунды на каждом поиске он не оправдывает.

## Related

- [[Cross-Encoder Rerankers]] — модели, fine-tuning, self-hosting в .NET через ONNX Runtime.
- [[LLM Rerankers]] — RankGPT подробно, PRP, setwise, дистиллированные listwise-модели.
- [[ColBERT and Late Interaction]] — MaxSim, размер индекса, PLAID.
- [[Embeddings and Vector Search]] — bi-encoder, pgvector, HNSW.
- [[Hybrid Search]] — BM25 + векторы + RRF дают кандидатов.
- [[Query Understanding]] — что происходит до stage 1.
- [[RAG and Grounding]] — top-N после rerank становится контекстом LLM.
- [[LLM Evaluation]] — nDCG@10, recall@K, golden set.
- [[LLM Fundamentals]] — reasoning effort, лимит вывода, цена вызова.

## References

- Sentence-Transformers — Cross-Encoders: https://sbert.net/examples/cross\_encoder/applications/README.html
- Sentence-Transformers — Retrieve & Re-Rank: https://sbert.net/examples/sentence\_transformer/applications/retrieve\_rerank/README.html
- Reimers & Gurevych, 2019 — Sentence-BERT: https://arxiv.org/abs/1908.10084
- Khattab & Zaharia, 2020 — ColBERT: https://arxiv.org/abs/2004.12832
- Sun et al., 2023 — Is ChatGPT Good at Search? (RankGPT): https://arxiv.org/abs/2304.09542
- RankGPT repository: https://github.com/sunnweiwei/RankGPT
- Qin et al., 2023 — Pairwise Ranking Prompting: https://arxiv.org/abs/2306.17563
- Cohere — Rerank API reference: https://docs.cohere.com/reference/rerank
- Cohere — Rerank models: https://docs.cohere.com/docs/rerank
- Voyage AI — Rerankers: https://docs.voyageai.com/docs/reranker
- Jina AI — Reranker: https://jina.ai/reranker/
- BAAI — bge-reranker-v2-m3 model card: https://huggingface.co/BAAI/bge-reranker-v2-m3
- Microsoft Learn — Microsoft.Extensions.AI: https://learn.microsoft.com/en-us/dotnet/ai/microsoft-extensions-ai
- Microsoft Learn — ChatResponse.FinishReason: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponse.finishreason
- Microsoft Learn — ChatFinishReason.Length: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatfinishreason.length
