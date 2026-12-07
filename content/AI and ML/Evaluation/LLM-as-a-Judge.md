---
publish: true
title: LLM-as-a-Judge
created: 2026-12-07
modified: 2026-12-07T14:44:30.509Z
published: 2026-12-07T14:44:30.509Z
tags:
  - llm
  - evaluation
  - llm-as-a-judge
summary: "Как сделать LLM-судью измерительным прибором: rubric с якорями и цитатами, выбор формата и win rate, цена борьбы с bias, Cohen's kappa и сверка с людьми, стоимость и quality evaluators в .NET."
status: done
---

> [!summary]
> Форматы судьи, три bias, перестановку ответов и правило «сначала калибровка» разбирает [[LLM Evaluation]].
> Здесь — как писать rubric, как превратить попарные голоса в число, что доказано про каждый bias и сколько стоит его гасить, как считать и читать Cohen's kappa, сколько стоит судья и как работают quality evaluators в .NET.
> Судья без калибровки превращает «выглядит лучше» в ложное число, которому верят.

## Rubric Design

Судья ставит 4 из 5 почти каждому объяснению «почему этот тур подходит». Что не так с промптом судьи?

`Rubric` — список критериев, где для каждого уровня шкалы описано, за что он ставится. Промпт «оцени качество от 1 до 10» не задаёт ни критерия, ни уровней. Судья ставит «хорошо» почти всем, и две версии промпта получают одинаковое число. Anthropic начинает советы по LLM-оценке с «detailed, clear rubrics».

Правила rubric:

1. **Один критерий на вызов** (или на поле ответа): релевантность запросу, верность каталогу, длина. Не «качество вообще».
2. **Маленькая шкала с якорями.** Для каждого балла написано, что его заслуживает; в учебном проекте шкала 0–3. Anthropic советует «correct / incorrect» или 1–5, OpenAI — pairwise или pass/fail ради надёжности. OpenAI также советует few-shot примеры отличного, среднего и плохого ответа.
3. **Рассуждение до оценки.** Anthropic советует судью с включённым thinking, чтобы он рассуждал до балла. G-Eval строит оценку на chain-of-thought и заполнении формы.
4. **Структурированный ответ** `{ reason, evidence, score }`, чтобы код мог его разобрать ([[Prompt Engineering and Structured Output]]).
5. **Проверяемое доказательство.** За любую положительную оценку судья цитирует источник, а код ищет цитату в источнике: мнение «тур подходит» становится утверждением «в каталоге написано X», которое код может опровергнуть. Это исправление из учебного проекта, цифры в [[LLM Evaluation]].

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

Оценка, которая не прошла `IsBacked`, считается ошибкой судьи, а не баллом. Проверка ловит выдуманную цитату, но не настоящую цитату не к месту: это остаётся работой калибровки.

## Judging Formats

Нужно выбрать лучшую из пяти версий промпта. Сравнивать каждую с каждой или ставить оценку каждой отдельно?

Три формата Zheng et al. и их сравнение — в [[LLM Evaluation]]. Выбор по задаче (наш вывод):

- **абсолютный порог в CI** («relevance не ниже 4») — single answer grading, его часто называют pointwise. Он может не различить близкие ответы, и его результаты могут плавать;
- **«стала ли версия B лучше A»** после одной правки — pairwise;
- **есть правильный ответ** — grading с эталоном (reference-guided).

Pairwise «каждый с каждым» для N версий — это N(N−1)/2 пар: для пяти версий 10 пар, с перестановкой 20 вызовов на запрос. Сравнение каждой версии с одной зафиксированной `baseline` даёт N−1 пар: 4 пары, 8 вызовов.

`Win rate` — доля побед версии над baseline. Ничьи в нём неизбежны: после перестановки судья часто выбирает позицию, а не ответ. Одна из распространённых конвенций — считать ничью за 0.5: (победы + 0.5 × ничьи) / сравнения; конвенцию указывают в отчёте. AlpacaEval даёт по половине предпочтения только при буквально одинаковых ответах, это не судейская ничья.

Много версий сводят в рейтинг. Chatbot Arena на старте (май 2023) считала Elo, а с декабря 2023 LMSYS перешли на модель Bradley–Terry: онлайн Elo зависит от порядка игр, а Bradley–Terry считает силу моделей постоянной и даёт более точные bootstrap-интервалы.

Эталон нужен там, где судья сам ошибается. Статья называет слабым местом оценку задач на математику и рассуждения. Эталонный ответ в промпте снизил долю ошибок с 70% до 15%: 14 из 20 при обычном промпте, 6 из 20 с chain-of-thought, 3 из 20 с эталоном.

Эталон ломается на свободном тексте. У объяснения «почему тур подходит» много верных формулировок, и судья снижает балл верному ответу за непохожесть на эталон.

## Judge Biases

Новая версия выиграла у старой 70% сравнений, а пользователи разницы не видят. Что выиграло — ответ или длина?

| Bias | Чем показан | Что делают | Цена |
|---|---|---|---|
| Position | тот же вердикт после перестановки: выше 60% только у GPT-4 (65.0%), few-shot поднял до 77.5% | два вызова с перестановкой; AlpacaEval перемешивает порядок | 2× вызовов, больше ничьих |
| Verbosity | атака «repetitive list» (ответ длиннее без новой информации) обманула Claude-v1 и GPT-3.5 в 91.3% случаев, GPT-4 в 8.7% | штраф за «воду» в rubric; длина рядом с баллом; length-controlled win rate: регрессия убирает предпочтение длины, корреляция Спирмена с Chatbot Arena выросла до 0.98 | rubric может наказать честно полный ответ |
| Self-enhancement | GPT-4 давал себе +10% win rate, Claude-v1 +25%, но авторы не могут определить, есть ли bias | судья из другого семейства или панель судей | второй вендор, своя калибровка |

Position bias меряют числом для каждой версии судьи. `Position consistency rate` — доля пар, где после перестановки победил тот же ответ. Вход — вердикты двух вызовов с перестановкой (`Slot.First`/`Slot.Second` из [[LLM Evaluation]]):

```csharp
public static class PositionBias
{
    // OldFirst: порядок (старый, новый); NewFirst: (новый, старый). Победил тот же ответ → слот сменился.
    public static double ConsistencyRate(IReadOnlyList<(Slot OldFirst, Slot NewFirst)> swaps) =>
        swaps.Count(p => p.OldFirst != p.NewFirst) / (double)swaps.Count;
}
```

Rate 0.65 значит: в 35% пар судья выбрал место, а не ответ, и все они станут ничьими.

Self-preference после статьи изучили подробнее. Авторы G-Eval назвали «потенциальной проблемой» то, что LLM-судьи могут предпочитать текст, написанный LLM. Panickssery et al. показали, что судья ставит своим ответам больше, чем чужим, при равной оценке людей, и bias тем сильнее, чем лучше модель узнаёт свои тексты.

Anthropic называет оценку другой моделью, не той, что сгенерировала ответ, «generally best practice». PoLL (Verga et al.) — панель меньших моделей разных семейств: она обошла одного большого судью, показала меньше intra-model bias (bias судьи к своему семейству моделей) и стоила более чем в семь раз дешевле. Учебный проект перепроверил разметку судьями других вендоров; цифры — в следующем разделе.

## Agreement with Humans

Судья и человек совпали в 85% случаев. Можно ли теперь доверять судье?

`Raw agreement` (p\_o) — доля совпавших меток. Она не учитывает случай: два разметчика, которые в 90% случаев говорят «релевантно», часто совпадают просто по удаче.

`Cohen's kappa` вычитает случайное совпадение: κ = (p\_o − p\_e) / (1 − p\_e), где p\_e — ожидаемое совпадение, если бы каждый ставил метки наугад со своей частотой «да». κ = 1 — полное согласие, 0 — не лучше случая.

Пример на 100 парах (запрос, тур):

| | Человек: да | Человек: нет |
|---|---|---|
| **Судья: да** | 40 | 10 |
| **Судья: нет** | 5 | 45 |

p\_o = (40 + 45) / 100 = 0.85. Судья говорит «да» в 0.50 случаев, человек в 0.45. p\_e = 0.50 × 0.45 + 0.50 × 0.55 = 0.50, κ = (0.85 − 0.50) / (1 − 0.50) = 0.70.

```csharp
public static class AgreementStats
{
    public static double CohenKappa(IReadOnlyList<(bool Judge, bool Human)> labels)
    {
        double n = labels.Count;
        double po = labels.Count(l => l.Judge == l.Human) / n; // наблюдаемое совпадение
        double pJudge = labels.Count(l => l.Judge) / n;        // как часто судья говорит «да»
        double pHuman = labels.Count(l => l.Human) / n;        // как часто человек говорит «да»
        double pe = pJudge * pHuman + (1 - pJudge) * (1 - pHuman); // наугад: оба «да» или оба «нет»
        return (po - pe) / (1 - pe); // pe = 1 (оба всегда «да») → деление на ноль
    }
}
```

Распространённая интерпретация (Landis & Koch): 0.41–0.60 — moderate, 0.61–0.80 — substantial, 0.81–1 — almost perfect. Шкала не общепринята и основана на мнении авторов, а не на данных. В учебном проекте «выше 0.6 — хорошее согласие», но kappa там считали между двумя судьями разных вендоров, а не между судьёй и людьми: на 464 парах 0.72, на 1223 парах (релевантно = оценка ≥ 2) совпало 87%, kappa 0.70 ([[LLM Evaluation]]).

**Ловушка перекоса.** При прочих равных kappa выше, когда метки встречаются одинаково часто. Пример: 90 пар оба сказали «да», 5 + 5 разошлись, ни одной пары «оба нет». p\_o = 0.90, у обоих «да» в 0.95 случаев, p\_e = 0.95² + 0.05² = 0.905, κ = (0.90 − 0.905) / 0.095 ≈ −0.05. Совпадение 90%, а согласие хуже случайного: на «нет» судья и человек не совпали ни разу. Поэтому kappa показывают вместе с таблицей совпадений.

**Порядковая шкала.** Обычная kappa считает расхождение 2 против 3 таким же, как 0 против 3. `Weighted kappa` взвешивает расхождение по расстоянию; в scikit-learn это `weights="linear"` или `"quadratic"`.

**Ранги.** Для числовых оценок и порядка версий берут `Spearman ρ` — ранговую корреляцию, меру монотонной связи. Она слепа к сдвигу: судья, который всегда ставит на балл больше человека (если шкала не упирается в потолок), получает ρ = 1, а абсолютный порог по нему врёт. ρ отвечает на «ранжирует ли судья версии так же», kappa — на «примет ли он то же решение на пороге».

Направление ошибок важнее их суммы. Судья учебного проекта завышал ([[LLM Evaluation]]): это клетка «судья да, человек нет». Завышающий судья пропускает регрессии, занижающий блокирует хорошие правки.

Калибровка — цикл: разметить выборку → посчитать p\_o, kappa и таблицу → прочитать клетки вне диагонали → поправить rubric → измерить заново. Повторяют при любой смене модели судьи или rubric. Разметку делают люди или второй судья другого вендора: в учебном проекте ручная попарная оценка оказалась слишком субъективной, и разметку перепроверили моделями ([[LLM Evaluation]]). Anthropic советует сначала проверить надёжность, потом масштабировать; OpenAI — масштабировать, когда судья стабильно согласуется с людьми. Потолок — согласие людей между собой: сильные судьи в статье дали больше 80% совпадений, как люди друг с другом.

## Cost and .NET Evaluators

Полный eval с судьёй на 82 запросах на каждый PR — сколько это стоит и как запустить его в .NET?

Цена прогона = запросы × критерии × вызовы на запрос (×2 для pairwise с перестановкой) × (input + output токены) × цена токена. 82 запроса, 3 критерия, pairwise против baseline: 82 × 3 × 2 = 492 вызова. Промпт судьи несёт запрос, ответ, rubric и часто контекст каталога, поэтому input обычно больше output. Исключение — судья с thinking (правило 3): рассуждение оплачивается как output, а output дороже input.

Рычаги цены:

1. **Кэш.** Кэш живёт в `ReportingConfiguration` (`.Reporting`): пока промпт и модель не менялись, evaluators внутри `ScenarioRun` берут ответ судьи из кэша. Прямой вызов `EvaluateAsync` кэша не даёт, а после обновления библиотеки ключи кэша могут смениться, и прогон снова платный.
2. **Batch API.** OpenAI Batch — скидка 50%, окно выполнения только `24h`, поэтому Batch годится для ночного прогона, не для PR-gate. Anthropic Message Batches — 50% от обычной цены, большинство батчей готовы за час, незавершённый за 24 часа истекает. Проверено 2026-12-07.
3. **Дешёвый судья — только после калибровки.** Промпт `RelevanceEvaluator` настроен на GPT-4o, а с маленькой или локальной моделью оценка бывает особенно плохой.
4. **Выборка в проде** вместо каждого запроса ([[LLM Observability]]).

`Microsoft.Extensions.AI.Evaluation.Quality` (11.0.1 на NuGet, 2026-11-21) — судьи со встроенными rubric, которые сами вызывают LLM. Relevance, Coherence, Groundedness, Equivalence и Completeness возвращают `NumericMetric` от 1 до 5; `ToolCallAccuracyEvaluator` — `BooleanMetric`. Несколько evaluators сразу запускает `CompositeEvaluator`.

У `NumericMetric` есть `Value`, `Reason` и `Interpretation`, а у `Interpretation` — `Rating` и флаг `Failed`. Evaluator ставит интерпретацию по умолчанию, её можно заменить; для всего прогона — через `evaluationMetricInterpreter`.

> [!warning] Unverified
> Порог, ниже которого встроенный evaluator ставит `Failed = true`, и границы `Rating` в документации не найдены. Gate на `Failed` строят только со своей интерпретацией.

`EquivalenceEvaluator` — reference-guided grading в .NET: эталон приходит в `EquivalenceEvaluatorContext.GroundTruth` (так же у `CompletenessEvaluator`). Контекст передают через `additionalContext`: `GroundednessEvaluatorContext` для `GroundednessEvaluator`, `EquivalenceEvaluatorContext` для `EquivalenceEvaluator`. Сам судья — это `IChatClient` внутри `ChatConfiguration`:

```csharp
public sealed class ExplanationRelevanceCheck(IChatClient judgeClient)
{
    public async Task<NumericMetric> RunAsync(
        IList<ChatMessage> messages, ChatResponse response, CancellationToken ct)
    {
        var judge = new ChatConfiguration(judgeClient); // не тот клиент, что сгенерировал response: наш совет; туториалы Microsoft берут один клиент
        EvaluationResult result = await new RelevanceEvaluator()
            .EvaluateAsync(messages, response, judge, cancellationToken: ct);
        // Value — балл 1–5, Reason — объяснение судьи, Interpretation?.Failed — вердикт.
        return result.Get<NumericMetric>(RelevanceEvaluator.RelevanceMetricName);
    }
}
```

Встроенные evaluators подходят для общих критериев вроде relevance и coherence. Доменная rubric с цитатами из каталога — свой `IEvaluator`, который вызывает ваш промпт судьи и возвращает `NumericMetric`.

Воспроизводимость судьи — зафиксированный id модели, зафиксированный промпт и кэш ответов. `Temperature` её не даёт: у reasoning-моделей OpenAI её менять нельзя, а Claude 4.7+ отвечает 400 на нестандартное значение. Туториалы Microsoft ставят `Temperature = 0.0f`, но для судьи это не рецепт. Id модели судьи пишут в каждый прогон через `executionName` или `tags` в `DiskBasedReportingConfiguration.Create`.

## Pitfalls & Trade-offs

1. **Судья — та же модель, что генератор.** Self-preference завышает прирост. Выигрыш: один вендор, проще и дешевле. Цена: число, которому нельзя верить. Нужен судья другого семейства или второй судья на выборке.
2. **Перестановка без учёта ничьих.** Win rate только из согласованных побед прячет, что половина пар закончилась ничьей. В отчёт идут победы, поражения, ничьи и consistency rate.
3. **Дешёвый судья без перекалибровки.** Выигрыш: цена. Цена: неизвестное согласие с людьми. Сначала заново прогоните калибровку.

## In Production

Типичная ошибка, не код проекта. Команда держит релизный gate: средний `RelevanceEvaluator` не ниже 4.2. Клиент судьи смотрит на alias развёртывания `judge-latest`, и провайдер переключает alias на новую модель. Следующей ночью среднее прыгает на 0.3 без единой правки в коде (числа условные), и настоящая регрессия той же недели прячется в этом сдвиге.

Причина: абсолютные оценки плавают при смене модели-судьи ([[LLM Evaluation]]), а результат `RelevanceEvaluator` зависит от модели. Исправление: зафиксировать id модели судьи, записать его в имя прогона и теги, держать неизменный размеченный людьми набор для калибровки. При смене судьи заново измерить согласие и переписать baseline отдельным коммитом.

```csharp
public interface IJudgeClientFactory { IChatClient Create(string modelId); }

public static class JudgeModels
{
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
}
```

## Questions

> [!qard]- Как написать rubric для LLM-судьи, чтобы оценки различали версии?
> Один критерий на вызов, маленькая шкала (pass/fail или 1–5, в проекте 0–3) и якоря: для каждого балла написано, за что он ставится. Плюс рассуждение до оценки и структурированный ответ.
> Самое сильное правило — проверяемое доказательство: за положительную оценку судья цитирует каталог, а код ищет цитату. Мнение становится утверждением, которое можно опровергнуть.

> [!qard]- Судья совпал с человеком в 85%. Достаточно ли этого, и что такое Cohen's kappa?
> Нет: raw agreement не учитывает случайные совпадения. Kappa = (p\_o − p\_e) / (1 − p\_e), где p\_e — совпадение наугад по частотам «да» каждого разметчика.
> При перекосе меток совпадение 90% может дать kappa около нуля и ниже, поэтому рядом показывают таблицу совпадений и смотрят, в какую сторону судья ошибается.
> Для шкалы 0–3 — weighted kappa, для порядка версий — Spearman, но он слеп к постоянному сдвигу. Калибровку повторяют при любой смене модели или rubric.

> [!qard]- Как обнаружить и снизить self-preference и verbosity bias, и чего это стоит?
> Verbosity видно на атаке длиной: в статье «repetitive list» обманул Claude-v1 и GPT-3.5 в 91.3% случаев. Гасят штрафом за «воду» в rubric, длиной рядом с баллом или length-controlled win rate. Цена: можно наказать честно полный ответ.
> Self-preference статья не доказала, но Panickssery et al. показали, что судья завышает свои ответы. Средство — судья другого семейства или панель (PoLL). Цена: второй вендор и своя калибровка.

> [!qard]- Сколько стоит судья в eval-пайплайне и как его запускать в .NET?
> Цена = запросы × критерии × вызовы (×2 для pairwise) × токены × цена; input обычно больше, но у судьи с thinking счёт может определять output. Рычаги: кэш, судья ночью и код на PR, Batch API со скидкой 50%, дешёвый судья только после калибровки.
> В .NET судья — `IChatClient` в `ChatConfiguration`. Quality evaluators вроде Relevance и Coherence возвращают `NumericMetric` 1–5 с `Reason` и `Interpretation`; доменная rubric — свой `IEvaluator`.
> Судью фиксируют как код: id модели в `executionName` или `tags`. `Temperature` воспроизводимости не даёт, а reasoning-модели её не принимают.

## Related

- [[LLM Evaluation]] — форматы судьи, перестановка, golden set, gate в CI.
- [[Prompt Engineering and Structured Output]] — структурированный ответ судьи.
- [[Agent Workflow Patterns]] — evaluator-optimizer: судья внутри запроса.
- [[LLM Observability]] — оценка выборки продовых трасс.
- [[RAG and Grounding]] — groundedness как понятие.
- [[Retrieval Metrics]] — метрики ранжирования и значимость разницы.
- [[Fine-Tuning]] — model graders в RFT.
- [[Semantic Caching]] — судья в shadow rollout.

## References

- Zheng et al., 2023 — Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena: https://arxiv.org/abs/2306.05685
- Liu et al., 2023 — G-Eval: https://arxiv.org/abs/2303.16634
- Panickssery et al., 2024 — LLM Evaluators Recognize and Favor Their Own Generations: https://arxiv.org/abs/2404.13076
- Verga et al., 2024 — Replacing Judges with Juries (PoLL): https://arxiv.org/abs/2404.18796
- Dubois et al., 2024 — Length-Controlled AlpacaEval: https://arxiv.org/abs/2404.04475
- AlpacaEval README: https://github.com/tatsu-lab/alpaca\_eval/blob/main/README.md
- LMSYS — Chatbot Arena launch (Elo): https://lmsys.org/blog/2023-05-03-arena/
- LMSYS — Leaderboard update (Bradley–Terry): https://lmsys.org/blog/2023-12-07-leaderboard
- Anthropic — Develop tests: https://platform.claude.com/docs/en/test-and-evaluate/develop-tests
- Anthropic — Batch processing: https://platform.claude.com/docs/en/build-with-claude/batch-processing
- OpenAI — Evaluation best practices: https://developers.openai.com/api/docs/guides/evaluation-best-practices
- OpenAI — Graders: https://developers.openai.com/api/docs/guides/graders
- OpenAI — Batch API: https://developers.openai.com/api/docs/guides/batch
- scikit-learn — cohen\_kappa\_score: https://scikit-learn.org/stable/modules/generated/sklearn.metrics.cohen\_kappa\_score.html
- SciPy — spearmanr: https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.spearmanr.html
- Wikipedia — Cohen's kappa (secondary; Landis & Koch bands, prevalence): https://en.wikipedia.org/wiki/Cohen%27s\_kappa
- Microsoft Learn — Microsoft.Extensions.AI.Evaluation libraries: https://learn.microsoft.com/en-us/dotnet/ai/evaluation/libraries
- Microsoft Learn — Evaluate AI responses: https://learn.microsoft.com/en-us/dotnet/ai/evaluation/evaluate-ai-response
- Microsoft Learn — Evaluate with reporting: https://learn.microsoft.com/en-us/dotnet/ai/evaluation/evaluate-with-reporting
- Microsoft Learn — RelevanceEvaluator: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.evaluation.quality.relevanceevaluator
- Microsoft Learn — EquivalenceEvaluator: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.evaluation.quality.equivalenceevaluator
- Microsoft Learn — DiskBasedReportingConfiguration.Create: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.evaluation.reporting.storage.diskbasedreportingconfiguration.create
- NuGet — Microsoft.Extensions.AI.Evaluation.Quality: https://www.nuget.org/packages/Microsoft.Extensions.AI.Evaluation.Quality
