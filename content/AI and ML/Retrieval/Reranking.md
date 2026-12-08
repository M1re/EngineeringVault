---
publish: true
title: Reranking
created: 2026-12-07
modified: 2026-12-08T14:13:58.363Z
published: 2026-12-08T14:13:58.363Z
tags:
  - reranking
  - information-retrieval
  - llm
  - search
summary: "Двухэтапный поиск: быстрый retrieval находит кандидатов, точная модель (cross-encoder или LLM) переставляет их. Как выбрать модель и число кандидатов, защититься от ответа LLM и оправдать лишние секунды."
status: done
order: 10
prereqs:
  - "[[Vector Search]]"
---

> [!summary]
> Reranking — второй этап поиска: быстрый retrieval находит top-K кандидатов по всему индексу, а точная, но дорогая модель (cross-encoder или LLM) переставляет только их.
> Reranker улучшает порядок, но не находит то, что пропустил первый этап.

## Retrieve-then-Rerank

Зачем второй этап, если vector search уже вернул top-10?

Cross-encoder читает запрос и документ вместе и ранжирует точнее vector search, но слишком медленный для всего индекса. Отсюда два этапа:

1. **Stage 1 — retrieval.** BM25, vector или hybrid. Дёшево проходит по всему индексу, отвечает за recall (нашёлся ли документ вообще).
2. **Stage 2 — rerank.** Точная модель оценивает только K кандидатов и возвращает top-N. Отвечает за порядок наверху.

Reranker только переставляет: документ, который stage 1 не вернул, он не увидит.

```mermaid
flowchart LR
    Q[Запрос] --> R["Stage 1: hybrid retrieval, top-K"] --> RR["Stage 2: reranker, top-N"] --> UI["UI / RAG context"]
```

## Bi-Encoder vs Cross-Encoder

Почему cross-encoder точнее, но им нельзя пройтись по всему каталогу?

`Bi-encoder` кодирует каждый текст отдельно в вектор. Векторы документов считают заранее, на запросе кодируют только запрос ([[Vector Search]]).

`Cross-encoder` подаёт запрос и документ в transformer одним входом и выдаёт оценку релевантности пары. Вектора документа нет: K кандидатов — K прогонов модели на запрос. Масштаб из статьи Sentence-BERT: найти самую похожую пару среди 10 000 предложений cross-encoder'ом — около 65 часов, bi-encoder'ом — около 5 секунд.

Промежуточный вариант — ColBERT: заранее посчитанный вектор на каждый токен документа. Сравнение тоньше, но индекс больше ([[ColBERT and Late Interaction]]).

## Reranker Models and APIs

Какую модель взять, что вернёт API?

Rerank-модели обучены оценивать пару: Cohere Rerank, Voyage, Jina, open-source `bge-reranker-v2-m3`.

API возвращает `{ index, relevance_score }`, где `index` — позиция в вашем списке, а не id.

Score сравнивают только внутри ответа: шкала зависит от модели. Длинный документ молча обрезается по лимиту токенов. В .NET (Microsoft.Extensions.AI) абстракции для reranking нет ([[Cross-Encoder Rerankers]]).

## Candidate Set Size

Сколько кандидатов отдавать: 10, 50 или 200?

K — потолок recall: нужный тур на 30-й позиции при K = 20 не появится никогда. Цена растёт с K: больше прогонов модели или токенов в промпте.

Как выбрать: измерить recall@K первого этапа на golden set, взять K, где рост выходит на плато, и проверить nDCG@10 и latency ([[LLM Evaluation]]). В проекте K = 10 выиграл у 15 и 20: у LLM качество с ростом K может падать.

## LLM Reranking

Как заставить LLM переранжировать результаты?

- **Pointwise** — оценить каждый документ отдельно. Параллельно, но оценки LLM несравнимы между вызовами.
- **Pairwise** (PRP) — какой из двух лучше. Почти не зависит от порядка входа, но все пары — O(N²) вызовов.
- **Listwise** (RankGPT) — все кандидаты в одном промпте, модель возвращает перестановку. Один вызов.

У listwise есть **position bias**: результат зависит от порядка кандидатов в промпте. Поэтому их подают в порядке stage 1 и проверяют стабильность на golden set.

Ответ модели — недоверенный ввод. В нём бывает номер, которого вы не отправляли, дубль, пропуск и обрезанный JSON:

```csharp
// ranking — номера из ответа модели, например [3, 1, 11, 3]
var byId = candidates.Select((c, i) => (ShortId: i + 1, Tour: c)).ToDictionary(x => x.ShortId, x => x.Tour);

// ❌ BAD: номер 11 при 10 кандидатах → KeyNotFoundException, поиск падает
var bad = ranking.Select(id => byId[id]).ToList();

// ✅ GOOD: только известные номера, без дублей; пропущенных дописываем в порядке stage 1
var seen = ranking.Where(byId.ContainsKey).Distinct().ToList();
var good = seen.Select(id => byId[id])
    .Concat(candidates.Where((c, i) => !seen.Contains(i + 1)))
    .ToList();
```

## Pitfalls & Trade-offs

1. **Ждать от reranker'а recall.** Тур на 25-й позиции при K = 10 не появится, сколько ни правь промпт. Чините stage 1 или поднимайте K.
2. **Жёсткий порог score.** `RelevanceScore > 0.5` подобрали на одной модели, после смены модели выдача пустеет.
3. **LLM listwise против cross-encoder.** Выигрыш: модель следует инструкциям, объясняет выбор, не нужен второй вендор. Цена: секунды latency (LLM генерирует ответ токен за токеном, со скрытым reasoning), деньги за вызов, position bias и оборванный ответ.

## In Production

В 13% запросов ответ reranker'а обрывался на `MaxOutputTokens = 1000`: скрытый reasoning съедал бюджет ([[LLM Fundamentals]]). Поиск не падал: при сбое код оставлял порядок stage 1 (fail open). Поэтому обрывы нашлись только по счётчику сбоев в eval — каждый fallback надо считать метрикой. Лимит подняли до 3000, сбоев стало 0.

```csharp
// ❌ BAD: MaxOutputTokens = 1000 и Deserialize без try — обрывок JSON даёт 500 на поиске
// ✅ GOOD: лимит по замерам + fail open на порядок stage 1
var options = new ChatOptions { MaxOutputTokens = 3000 };
var response = await chat.GetResponseAsync(prompt, options, ct);
if (response.FinishReason == ChatFinishReason.Length)
    return candidates; // обрезанный ответ → порядок stage 1
try { return JsonSerializer.Deserialize<RerankAnswer>(response.Text, WebJson)?.Ranking is { } r ? ApplyRanking(r, candidates) : candidates; }
catch (JsonException) { return candidates; } // сломанный JSON → тот же fallback
```

> [!warning] Unverified
> Сработает, только если провайдер возвращает finish reason `length` — не проверено, поэтому в GOOD-версии есть и `catch (JsonException)`.

## Questions

> [!qard]- Чем bi-encoder отличается от cross-encoder, и почему cross-encoder не используют для поиска по всей базе?
> Bi-encoder кодирует тексты отдельно, векторы документов считаются заранее. Cross-encoder читает пару целиком, и каждую пару считают во время запроса: миллион документов — миллион прогонов. Поэтому он видит только кандидатов.

> [!qard]- Как выбрать, сколько кандидатов отдавать reranker'у?
> K — потолок recall: чего нет в top-K, reranker не покажет. K берут по recall@K первого этапа там, где кривая выходит на плато.
> Больше K — больше прогонов или токенов, а у LLM длинный список может снизить качество.

> [!qard]- Pointwise, pairwise, listwise LLM reranking: что выберете?
> Pointwise прост, но оценки LLM несравнимы между вызовами. Pairwise стоит O(N²) вызовов. Для десятков кандидатов — listwise: один вызов, ценой валидации ответа и position bias.

> [!qard]- Reranking добавил секунды к latency. Оставлять ли его?
> Сравнить nDCG@10 с ним и без на одном golden set и положить прирост рядом с секундами и ценой. В проекте rerank поднял nDCG@10 с 0.777 до 0.823 ценой 3.8 s; reasoning effort Low дал качество в пределах шума за 2.9 s.
> Прирост в пределах шума — убираем. Иначе: меньше K, ниже reasoning, кэш, timeout.

## Related

- [[Cross-Encoder Rerankers]] — модели, fine-tuning, self-hosting в .NET через ONNX Runtime.
- [[LLM Rerankers]] — RankGPT подробно, PRP, setwise, дистиллированные listwise-модели.
- [[ColBERT and Late Interaction]] — MaxSim, размер индекса, PLAID.
- [[Vector Search]] — bi-encoder, pgvector, HNSW.
- [[Hybrid Search]] — BM25 + векторы + RRF дают кандидатов.
- [[Query Understanding]] — что происходит до stage 1.
- [[RAG]] — top-N после rerank становится контекстом LLM.
- [[LLM Evaluation]] — nDCG@10, recall@K, golden set.
- [[LLM Fundamentals]] — reasoning effort, лимит вывода, цена вызова.

## References

- Sentence-Transformers — Cross-Encoders: https://sbert.net/examples/cross\_encoder/applications/README.html
- Sentence-Transformers — Retrieve & Re-Rank: https://sbert.net/examples/sentence\_transformer/applications/retrieve\_rerank/README.html
- Reimers & Gurevych, 2019 — Sentence-BERT: https://arxiv.org/abs/1908.10084
- Khattab & Zaharia, 2020 — ColBERT: https://arxiv.org/abs/2004.12832
- Sun et al., 2023 — Is ChatGPT Good at Search? (RankGPT): https://arxiv.org/abs/2304.09542
- Qin et al., 2023 — Pairwise Ranking Prompting: https://arxiv.org/abs/2306.17563
- Cohere — Rerank API reference: https://docs.cohere.com/reference/rerank
- Voyage AI — Rerankers: https://docs.voyageai.com/docs/reranker
- Jina AI — Reranker: https://jina.ai/reranker/
- BAAI — bge-reranker-v2-m3 model card: https://huggingface.co/BAAI/bge-reranker-v2-m3
- Microsoft Learn — Microsoft.Extensions.AI: https://learn.microsoft.com/en-us/dotnet/ai/microsoft-extensions-ai
- Microsoft Learn — ChatResponse.FinishReason: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponse.finishreason
- Microsoft Learn — ChatFinishReason.Length: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatfinishreason.length
