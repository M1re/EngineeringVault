---
publish: true
title: LLM-as-a-Judge
created: 2026-12-07
modified: 2026-12-08T14:13:58.361Z
published: 2026-12-08T14:13:58.361Z
tags:
  - llm
  - evaluation
  - llm-as-a-judge
summary: "Как сделать LLM-судью измерительным прибором: rubric с якорями и цитатами, выбор формата и win rate, цена борьбы с bias, Cohen's kappa и сверка с людьми, стоимость и quality evaluators в .NET."
status: done
order: 3
prereqs:
  - "[[LLM Evaluation]]"
  - "[[Prompt Engineering]]"
---

> [!summary]
> Форматы судьи, три bias и перестановку ответов разбирает [[LLM Evaluation]]. Здесь — как писать rubric, как превратить попарные голоса в число, сколько стоит гасить каждый bias, как читать Cohen's kappa и как запускать судью в .NET.
> Судья без калибровки превращает «выглядит лучше» в ложное число, которому верят.

## Rubric Design

Судья ставит 4 из 5 почти каждому объяснению «почему этот тур подходит». Что не так с промптом судьи?

`Rubric` — список критериев, где для каждого уровня шкалы описано, за что он ставится. Промпт «оцени качество от 1 до 10» не задаёт ни критерия, ни уровней. Судья ставит «хорошо» почти всем, и две версии промпта получают одно число.

Правила rubric:

1. **Один критерий на вызов**: релевантность запросу, верность каталогу, длина. Не «качество вообще».
2. **Маленькая шкала с якорями.** Для каждого балла написано, что его заслуживает. Anthropic советует «correct / incorrect» или 1–5, OpenAI — pairwise или pass/fail; в учебном проекте шкала 0–3.
3. **Рассуждение до оценки.** Судья сначала объясняет, потом ставит балл.
4. **Структурированный ответ** `{ reason, evidence, score }`, чтобы код мог его разобрать ([[Prompt Engineering]]).
5. **Проверяемое доказательство.** За положительную оценку судья цитирует каталог, а код ищет цитату. Мнение «тур подходит» становится утверждением «в каталоге написано X», которое код может опровергнуть.

```csharp
public sealed record GradedExplanation(int Score, string Reason, string? EvidenceQuote);

public static class EvidenceCheck
{
    // Оценка 0 цитаты не требует; оценка ≥ 1 — только если цитата буквально есть в тексте каталога.
    public static bool IsBacked(GradedExplanation g, string catalogText) =>
        g.Score == 0 ||
        (g.EvidenceQuote is { Length: > 0 } quote &&
         catalogText.Contains(quote, StringComparison.OrdinalIgnoreCase));
}
```

Оценка, которая не прошла `IsBacked`, считается ошибкой судьи, а не баллом. Проверка ловит выдуманную цитату, но не настоящую цитату не к месту — это остаётся работой калибровки.

## Judging Formats

Нужно выбрать лучшую из пяти версий промпта. Сравнивать каждую с каждой или оценивать каждую отдельно?

Выбор по задаче:

- **Абсолютный порог в CI** («relevance не ниже 4») — оценка по шкале (single answer grading). Может не различить близкие ответы.
- **«Стала ли B лучше A»** после одной правки — pairwise.
- **Есть правильный ответ** — grading с эталоном.

Pairwise «каждый с каждым» растёт квадратично: пять версий — 10 пар, с перестановкой 20 вызовов на запрос. Сравнение каждой версии с одной зафиксированной `baseline` даёт 4 пары.

`Win rate` — доля побед над baseline. Ничьи неизбежны: после перестановки судья часто выбирает позицию, а не ответ. Распространённая конвенция — ничья за 0.5; конвенцию пишут в отчёте. Много версий сводят в рейтинг моделью Bradley–Terry, как Chatbot Arena.

Эталон помогает там, где судья сам ошибается: на математике и рассуждениях эталон в промпте снизил долю ошибок судьи с 70% до 15%. На свободном тексте эталон ломается: у объяснения много верных формулировок, и судья снижает балл за непохожесть.

## Judge Biases

Новая версия выиграла 70% сравнений, а пользователи разницы не видят. Что выиграло — ответ или длина?

| Bias | Что делают | Цена |
|---|---|---|
| Position | два вызова с перестановкой | 2× вызовов, больше ничьих |
| Verbosity | штраф за «воду» в rubric; длина рядом с баллом; length-controlled win rate | rubric может наказать честно полный ответ |
| Self-enhancement | судья из другого семейства или панель судей | второй вендор, своя калибровка |

Verbosity легко показать атакой: ответ удлинили повтором без новой информации, и он обманул Claude-v1 и GPT-3.5 в 91.3% случаев, а GPT-4 — в 8.7%.

Position bias меряют числом. `Position consistency rate` — доля пар, где после перестановки победил тот же ответ. Rate 0.65 значит: в 35% пар судья выбрал место, а не ответ, и все они станут ничьими.

```csharp
// OldFirst: порядок (старый, новый); NewFirst: (новый, старый). Победил тот же ответ → слот сменился.
// (First, Second): старый выиграл в обоих порядках
public static double ConsistencyRate(IReadOnlyList<(Slot OldFirst, Slot NewFirst)> swaps) =>
    swaps.Count(p => p.OldFirst != p.NewFirst) / (double)swaps.Count;
```

Self-preference: Panickssery et al. показали, что судья ставит своим ответам больше, чем чужим, при равной оценке людей. Anthropic называет оценку другой моделью «generally best practice». Панель меньших моделей разных семейств (PoLL) обошла одного большого судью и стоила более чем в семь раз дешевле.

## Agreement with Humans

Судья и человек совпали в 85% случаев. Можно ли теперь доверять судье?

`Raw agreement` — доля совпавших меток. Она не учитывает случай: два разметчика, которые почти всегда говорят «релевантно», совпадают просто по удаче.

`Cohen's kappa` вычитает случайное совпадение. 1 — полное согласие, 0 — не лучше случая. Пример на 100 парах: судья говорит «да» в половине случаев, человек — в 45%, совпали 85 пар. Kappa = 0.70.

```csharp
public static double CohenKappa(IReadOnlyList<(bool Judge, bool Human)> labels)
{
    double n = labels.Count;
    double po = labels.Count(l => l.Judge == l.Human) / n; // наблюдаемое совпадение
    double pJudge = labels.Count(l => l.Judge) / n;        // как часто судья говорит «да»
    double pHuman = labels.Count(l => l.Human) / n;        // как часто человек говорит «да»
    double pe = pJudge * pHuman + (1 - pJudge) * (1 - pHuman); // совпадение наугад
    return (po - pe) / (1 - pe);
}
```

**Ловушка перекоса.** Если почти все метки «да», совпадение 90% может дать kappa около нуля и даже ниже: на редком «нет» судья и человек не совпали ни разу. Поэтому kappa показывают вместе с таблицей совпадений.

Для шкалы 0–3 берут `weighted kappa`: расхождение 2 против 3 штрафуется меньше, чем 0 против 3. Для порядка версий — `Spearman ρ`. Он слеп к сдвигу: судья, который всегда ставит на балл больше человека, получает ρ = 1, а абсолютный порог по нему врёт.

В учебном проекте kappa считали между двумя судьями разных вендоров, а не между судьёй и людьми: на 464 парах 0.72. Ручную попарную разметку в проекте сочли слишком субъективной, поэтому вторым мнением стал судья другого вендора.

Направление ошибок важнее их суммы. Завышающий судья пропускает регрессии, занижающий блокирует хорошие правки.

Калибровка — цикл: разметить выборку → посчитать kappa и таблицу → прочитать расхождения → поправить rubric → измерить заново. Повторяют при любой смене модели судьи или rubric. Потолок — согласие людей между собой.

## Cost and .NET Evaluators

Полный eval с судьёй на 82 запросах на каждый PR — сколько это стоит?

Цена = запросы × критерии × вызовы на запрос (×2 для pairwise) × токены. 82 запроса, 3 критерия, pairwise — 492 вызова. Промпт судьи несёт запрос, ответ, rubric и контекст каталога, поэтому input обычно больше output. Исключение — судья с рассуждением: оно оплачивается как output, а output дороже. Рычаги:

1. **Кэш** ответов судьи, пока промпт и модель не менялись.
2. **Batch API** со скидкой 50% — для ночного прогона, не для PR-gate.
3. **Дешёвый судья — только после калибровки.**
4. **Выборка в проде** вместо каждого запроса ([[LLM Observability]]).

`Microsoft.Extensions.AI.Evaluation.Quality` — судьи со встроенными rubric: Relevance, Coherence, Groundedness, Equivalence, Completeness возвращают `NumericMetric` от 1 до 5 с `Reason`. Сам судья — `IChatClient` внутри `ChatConfiguration`. Доменная rubric с цитатами — свой `IEvaluator`.

Воспроизводимость судьи — зафиксированный id модели, промпт и кэш. `Temperature` её не даёт: у reasoning-моделей OpenAI её менять нельзя.

## Pitfalls & Trade-offs

1. **Судья — та же модель, что генератор.** Выигрыш: один вендор, проще и дешевле. Цена: self-preference завышает прирост. Нужен судья другого семейства или второй судья на выборке.
2. **Перестановка без учёта ничьих.** Win rate из одних согласованных побед прячет, что половина пар — ничьи. В отчёт идут победы, поражения, ничьи и consistency rate.
3. **Дешёвый судья без перекалибровки.** Выигрыш: цена. Цена: неизвестное согласие с людьми.

## In Production

Команда держит релизный gate: средний `RelevanceEvaluator` не ниже 4.2. Клиент судьи смотрит на alias `judge-latest`, и провайдер переключает alias на новую модель. Следующей ночью среднее прыгает без единой правки в коде, и настоящая регрессия той же недели прячется в этом сдвиге.

Причина: абсолютные оценки плавают при смене модели-судьи. Исправление: зафиксировать id модели, записать его в имя прогона, держать размеченный людьми набор для калибровки. При смене судьи заново измерить согласие и переписать baseline отдельным коммитом.

```csharp
public const string Pinned = "judge-model-2026-11-01"; // снимок модели, не alias

public static ReportingConfiguration NightlyConfig(
    IJudgeClientFactory factory, string reportsPath, string buildNumber)
{
    // ❌ BAD: factory.Create("judge-latest") — провайдер сменит модель, баллы сдвинутся без правок в коде.
    // ✅ GOOD: зафиксированный снимок, его id записан в каждый прогон.
    IChatClient judgeClient = factory.Create(Pinned);
    return DiskBasedReportingConfiguration.Create(
        storageRootPath: reportsPath,
        evaluators: [new RelevanceEvaluator()],
        chatConfiguration: new ChatConfiguration(judgeClient),
        executionName: $"{buildNumber}-{Pinned}", // отчёты разных судей не смешаются
        tags: [$"judge:{Pinned}"]);
}
```

## Questions

> [!qard]- Как написать rubric для LLM-судьи, чтобы оценки различали версии?
> Один критерий на вызов, маленькая шкала с якорями: для каждого балла написано, за что он ставится. Плюс рассуждение до оценки и структурированный ответ.
> Самое сильное правило — проверяемое доказательство: судья цитирует каталог, а код ищет цитату.

> [!qard]- Судья совпал с человеком в 85%. Достаточно ли этого, и что такое Cohen's kappa?
> Нет: raw agreement не учитывает случайные совпадения. Kappa вычитает совпадение, ожидаемое наугад по частотам «да» каждого разметчика.
> При перекосе меток 90% совпадения может дать kappa около нуля, поэтому рядом показывают таблицу и смотрят, в какую сторону судья ошибается. Калибровку повторяют при смене модели или rubric.

> [!qard]- Как снизить self-preference и verbosity bias, и чего это стоит?
> Verbosity гасят штрафом за «воду» в rubric, длиной рядом с баллом или length-controlled win rate. Цена: можно наказать честно полный ответ.
> Self-preference гасят судьёй другого семейства или панелью (PoLL). Цена: второй вендор и своя калибровка.

> [!qard]- Сколько стоит судья в eval-пайплайне и как его запускать в .NET?
> Цена = запросы × критерии × вызовы (×2 для pairwise) × токены. Рычаги: кэш, судья ночью и код на PR, Batch API, дешёвый судья только после калибровки.
> В .NET судья — `IChatClient` в `ChatConfiguration`, quality evaluators возвращают `NumericMetric` 1–5; доменная rubric — свой `IEvaluator`. Id модели судьи фиксируют и пишут в каждый прогон.

## Related

- [[LLM Evaluation]] — форматы судьи, перестановка, golden set, gate в CI.
- [[Prompt Engineering]] — структурированный ответ судьи.
- [[Agent Patterns]] — evaluator-optimizer: судья внутри запроса.
- [[LLM Observability]] — оценка выборки продовых трасс.
- [[RAG]] — groundedness как понятие.
- [[Retrieval Metrics]] — метрики ранжирования и значимость разницы.
- [[Fine-Tuning]] — model graders в RFT.
- [[Semantic Caching]] — судья в shadow rollout.

## References

- Zheng et al., 2023 — Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena: https://arxiv.org/abs/2306.05685
- Panickssery et al., 2024 — LLM Evaluators Recognize and Favor Their Own Generations: https://arxiv.org/abs/2404.13076
- Verga et al., 2024 — Replacing Judges with Juries (PoLL): https://arxiv.org/abs/2404.18796
- Dubois et al., 2024 — Length-Controlled AlpacaEval: https://arxiv.org/abs/2404.04475
- LMSYS — Leaderboard update (Bradley–Terry): https://lmsys.org/blog/2023-12-07-leaderboard
- Anthropic — Develop tests: https://platform.claude.com/docs/en/test-and-evaluate/develop-tests
- Anthropic — Batch processing: https://platform.claude.com/docs/en/build-with-claude/batch-processing
- OpenAI — Evaluation best practices: https://developers.openai.com/api/docs/guides/evaluation-best-practices
- OpenAI — Batch API: https://developers.openai.com/api/docs/guides/batch
- scikit-learn — cohen\_kappa\_score: https://scikit-learn.org/stable/modules/generated/sklearn.metrics.cohen\_kappa\_score.html
- Microsoft Learn — Microsoft.Extensions.AI.Evaluation libraries: https://learn.microsoft.com/en-us/dotnet/ai/evaluation/libraries
- Microsoft Learn — Evaluate AI responses: https://learn.microsoft.com/en-us/dotnet/ai/evaluation/evaluate-ai-response
- Microsoft Learn — Evaluate with reporting: https://learn.microsoft.com/en-us/dotnet/ai/evaluation/evaluate-with-reporting
- Microsoft Learn — RelevanceEvaluator: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.evaluation.quality.relevanceevaluator
- Microsoft Learn — DiskBasedReportingConfiguration.Create: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.evaluation.reporting.storage.diskbasedreportingconfiguration.create
