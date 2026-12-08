---
publish: true
title: LLM Benchmarks
created: 2026-12-07
modified: 2026-12-08T14:13:58.361Z
published: 2026-12-08T14:13:58.361Z
tags:
  - llm
  - evaluation
  - benchmarks
summary: Что на самом деле меряют публичные бенчмарки, как Arena и MTEB ранжируют модели, что такое contamination и почему лидер лидерборда может проиграть на вашем продукте.
status: done
order: 4
prereqs:
  - "[[LLM Evaluation]]"
  - "[[Retrieval Metrics]]"
---

> [!summary]
> Публичный бенчмарк меряет модель на чужих задачах, в чужом формате и под чужим harness-ом, а баллы искажают стиль, обучение на тестах и contamination. Поэтому лидер таблицы может проиграть на вашем продукте.
> Лидерборд даёт shortlist кандидатов, а решение принимает ваш eval.

## Public Benchmarks

У модели 90% на MMLU. Что это число говорит о том, как она разберёт запрос «неделя в Италии до \$2000»?

Почти ничего. `Benchmark` — фиксированный набор задач, способ подсчёта и публичная таблица результатов. От golden set он отличается тремя вещами: задачи чужие, формат чужой, набор общий для всех моделей.

Основные семейства, по одному примеру:

- **Знания, multiple choice.** MMLU — вопросы по 57 предметам, от математики до права, с вариантами A–D. GPQA — вопросы уровня PhD по биологии, физике и химии. Сильные неспециалисты с получасом поиска в вебе отвечают верно лишь в 34% случаев, отсюда «Google-proof».
- **Код.** HumanEval — 164 задачи на Python, решение проверяют unit-тесты. SWE-bench — реальные GitHub issues и pull requests из 12 популярных Python-репозиториев. SWE-bench Verified — 500 задач из него, которые люди проверили на корректность.
- **Агенты и tools.** τ-bench — агент с API-инструментами и правилами домена ведёт диалог с пользователем, которого играет LLM. Домены — retail и airline.
- **Математика.** GSM8K — около 8.5 тысяч школьных текстовых задач.

Число меряет точность на узком формате под фиксированным `harness`. Harness — код, который строит промпт, вызывает модель и разбирает ответ. В MMLU ответом считается самый вероятный токен из «A», «B», «C», «D». Модель выбирает букву, а не пишет JSON.

В коде меряют `pass@1`. На задачу генерируют одно решение. Задача решена, если оно проходит unit-тесты, в отчёт идёт доля решённых задач. `pass@k` — то же с k решениями: достаточно, чтобы прошло хотя бы одно.

`Saturation` — насыщение: верхние модели упираются в потолок, и бенчмарк перестаёт их различать. С MMLU так и вышло: результаты вышли на плато. MMLU-Pro поднял число вариантов с четырёх до десяти и добавил вопросы на рассуждение.

Бенчмарк отвечает на вопрос «умеет ли модель задачи типа X вообще». На вопрос «справится ли она с моей задачей» он не отвечает.

## Chatbot Arena

Модель первая в Arena. Почему она может проиграть на нашем поиске туров?

Arena — площадка, где модели сравнивают люди. Пользователь пишет промпт и видит два анонимных ответа. Он голосует за лучший, и только после голоса видит имена моделей. Голоса сводятся в рейтинг: на старте в мае 2023 — Elo, с декабря 2023 — модель Bradley–Terry. Online Elo обновлял рейтинг после каждого голоса, поэтому итог зависел от порядка игр. Bradley–Terry считает силу всех моделей сразу по всей истории голосов, порядок не важен, а доверительные интервалы получаются точнее.

Раньше площадка называлась LMSYS Chatbot Arena, потом LMArena.

Сильная сторона Arena — живые открытые промпты. Их нельзя заранее выучить, и голос прямо показывает, что нравится людям.

Слабых сторон три:

1. **Стиль.** Людям нравятся длинные ответы с разметкой. Arena добавила `style control`: рейтинг поправляется на длину ответа и на количество markdown-разметки (заголовки, жирный текст, списки). С мая 2025 он включён по умолчанию.
2. **Чужие промпты.** Голоса дают посетители площадки на своих чат-вопросах. Ваш structured output в этом распределении почти не представлен.
3. **Приватные варианты.** Статья «The Leaderboard Illusion» (2025) показала, что часть вендоров тестирует модели в закрытую и может снять неудачные результаты. Получается best-of-N: публикуется лучший из многих вариантов, и рейтинг смещается. Перед релизом Llama 4 Meta протестировала 27 приватных вариантов.

Случай Llama 4 Maverick (апрель 2025): на Arena стоял экспериментальный вариант, который Meta назвала «optimized for conversationality». Обычная выпущенная модель, когда её добавили, встала ниже более старых GPT-4o, Claude 3.5 Sonnet и Gemini 1.5 Pro.

Arena отвечает на вопрос «какой ответ людям больше нравится в чате». Корректность JSON и фактов она не меряет.

## MTEB

Для поиска по каталогу нужна embedding-модель. Как читать MTEB, чтобы shortlist был полезным?

MTEB (Massive Text Embedding Benchmark) — 8 типов задач (retrieval, reranking, classification, clustering и другие) на десятках датасетов и языков. Ни один метод не лидирует во всех задачах. Расширенная версия MMTEB — 500+ задач. В retrieval главная метрика — nDCG@10 ([[Retrieval Metrics]]).

Правила чтения:

1. **Колонка Retrieval, а не среднее.** Среднее включает classification и clustering, которые поиску по каталогу не нужны.
2. **Свой язык.** Берите бенчмарк на языке запросов или многоязычный. Лидер на английском ничего не обещает для русского запроса.
3. **Доля zero-shot.** Модели в топе получают баллы, обучаясь на задачах бенчмарка. Доля zero-shot даёт грубую оценку, насколько модель «in-domain» для бенчмарка. Сначала мейнтейнеры оставляли в таблице только модели со 100% zero-shot или с нераскрытыми данными обучения. Это прятало сильные модели, которые честно раскрыли данные обучения, поэтому теперь их показывают вместе с этой информацией.
4. **Ограничения рядом с баллом:** max tokens, размерность, размер модели и лицензия.

Малая разница в баллах остаётся шумом и на ваших данных: в учебном проекте выбрали самую дешёвую модель ([[Embedding Models]]).

## Contamination

Модель решает задачи GSM8K, а такие же задачи, написанные заново, — заметно хуже. Что случилось?

`Data contamination` — вопросы или ответы теста попали в обучающие данные. Обычно путь такой: бенчмарк лежит в открытом доступе, веб-краулер его копирует, копия уходит в обучение. Модель частично вспоминает ответ, а не решает задачу. Балл растёт, умение решать новые задачи — нет.

Это проверили на GSM1k. Авторы заказали новый набор, Grade School Math 1000, в стиле GSM8K. Точность некоторых моделей упала на величину до 8%. Систематическую подгонку показали несколько семейств, например Phi и Mistral, а у frontier-моделей её признаков почти нет.

Авторы бенчмарков защищаются так:

1. **Canary string.** BIG-bench кладёт в каждый файл задач уникальную строку-маркер (GUID). Создатели обучающих данных находят её и выбрасывают такие документы. Если модель может дописать маркер, значит, она видела эти файлы.
2. **Закрытый test set.** Ответы части задач не публикуют, и выучить их неоткуда.
3. **Динамические бенчмарки.** LiveBench каждый месяц добавляет и обновляет вопросы из свежих источников и проверяет ответы автоматически по объективному эталону. LiveCodeBench непрерывно собирает новые задачи с контестов LeetCode, AtCoder и CodeForces. Свежий вопрос ещё не успел разойтись по вебу.

Golden set загрязняется так же. Типичные пути:

- набор лежит в публичном репозитории;
- набор сгенерировала та же модель, которую вы оцениваете;
- тестовые запросы попали в few-shot примеры промпта;
- промпт подбирали на test, а не на dev ([[LLM Evaluation]]).

Правило: test split не попадает ни в промпты, ни в few-shot, ни в публичные места.

Закон Гудхарта в привычной формулировке: «когда мера становится целью, она перестаёт быть хорошей мерой». Бенчмарк, под который оптимизируют модели, начинает мерить оптимизацию.

## Leaderboard vs Product

Новая модель на 5 пунктов выше на лидерборде. Переключаем на неё разбор запросов?

Не сразу. Рейтинг и продукт расходятся по четырём причинам:

1. **Задача и формат.** В бенчмарке — выбор буквы или чат, у вас — JSON с фильтрами.
2. **Язык.** Балл получен на языке бенчмарка, а ваши запросы могут быть на другом.
3. **Harness.** Вендор публикует цифры со своими настройками. Настройки — это число примеров в промпте (k-shot) и включён ли CoT (рассуждение перед ответом). В карточке Llama 3.1 число примеров разное для разных бенчмарков, а все цифры посчитаны внутренней библиотекой Meta. Цифры двух вендоров с разными настройками напрямую несравнимы. HELM прогоняет все модели под одним harness-ом.
4. **Эксплуатация.** Балл не видит latency, цену, лимит контекста, rate limits и надёжность structured output.

Процесс выбора:

1. Shortlist по бенчмарку, ближайшему к задаче.
2. Прогон 2–3 кандидатов на своём golden set: тот же промпт, зафиксированный id модели.
3. Сравнение качества с допуском на шум ([[LLM Evaluation]]).
4. Среди равных по качеству — цена и p95 latency.
5. Победителя фиксируют в конфигурации.

Код шагов 2–4 собирает одну строку отчёта на кандидата: качество, цену и latency вместе. Модель выбирается через `ChatOptions.ModelId`, `GetResponseAsync` возвращает `ChatResponse`. Его `Usage` может быть null, а счётчики токенов имеют тип `long?`, поэтому их суммируют с проверкой. `ParseCase` (запрос и ожидаемые поля) и `TourQueryParser` (`BuildMessages` собирает промпт разбора, `FieldsMatch` сверяет поля ответа с ожидаемыми) — вспомогательный код, здесь не показан. Как проверять поля кодом — в [[LLM Evaluation#Code-Based Checks]].

```csharp
public sealed record ModelCandidate(string ModelId, decimal InputPricePerMillion, decimal OutputPricePerMillion);
public sealed record CandidateReport(string ModelId, double Accuracy, decimal CostPer1kQueries, TimeSpan P95);

public static async Task<CandidateReport> CompareAsync(
    IChatClient client, ModelCandidate c, IReadOnlyList<ParseCase> devSet, CancellationToken ct)
{
    int correct = 0; long inTokens = 0, outTokens = 0;
    var latencies = new List<TimeSpan>();
    foreach (ParseCase q in devSet)
    {
        var sw = Stopwatch.StartNew();
        ChatResponse r = await client.GetResponseAsync(
            TourQueryParser.BuildMessages(q.Query),       // один промпт для всех кандидатов
            new ChatOptions { ModelId = c.ModelId }, ct); // меняется только модель
        latencies.Add(sw.Elapsed);
        if (TourQueryParser.FieldsMatch(r, q.Expected)) correct++;
        inTokens += r.Usage?.InputTokenCount ?? 0;        // Usage может быть null
        outTokens += r.Usage?.OutputTokenCount ?? 0;
    }
    decimal cost = (inTokens * c.InputPricePerMillion + outTokens * c.OutputPricePerMillion) / 1_000_000m;
    TimeSpan p95 = latencies.Order().ElementAt((int)(latencies.Count * 0.95));
    return new CandidateReport(c.ModelId, correct / (double)devSet.Count, cost / devSet.Count * 1000, p95);
}
```

Дешёвая модель для простых запросов и сильная для сложных — тема [[Model Routing]].

## Pitfalls & Trade-offs

1. **Цифры вендоров рядом.** Вендор A считал 5-shot с CoT, вендор B — 0-shot, и разрыв между ними создал harness. Выигрыш: бесплатный первый сигнал. Цена: сравнение, которое ничего не сравнивает.
2. **Средний балл вместо колонки задачи.** Лидер среднего MTEB проигрывает на retrieval на вашем языке: в среднее входят задачи, которые поиску не нужны. Нужна колонка, ближайшая к задаче.
3. **Arena как мера корректности.** Arena награждает стиль и длину, а парсеру JSON они не нужны. Выигрыш: настоящее человеческое предпочтение. Цена: это не ваша метрика.
4. **Разница в 1 пункт на насыщенном или загрязнённом бенчмарке.** У моделей в потолке такой разрыв — шум или память, а не разница в умении.
5. **Загрязнённый свой golden set.** Тестовые запросы вставили в few-shot примеры или выложили в публичный репозиторий. Число растёт, продукт — нет.

## In Production

Типичная ошибка.

Команда переключает модель разбора запросов на новую: она выше в Arena и на графиках вендора. Ответы становятся длиннее. Модель оборачивает JSON в markdown-блок и дописывает пояснения. Растёт доля невалидного JSON, токены на запрос и p95 latency.

Симптом: больше fallback-ов «ничего не нашли» и больший счёт, хотя «модель лучше». Исправление: кандидата принимает golden set, а не лидерборд. Плюс structured output, чтобы формат держала схема, а не надежда ([[Prompt Engineering]]).

```csharp
public sealed record ParserScore(double ParseAccuracy, double InvalidJsonRate);

private const double NoiseMargin = 0.03; // допуск на шум, выбран до прогонов

// ❌ BAD: options.ModelId = "top-of-arena-model"; — «модель выше на лидерборде»
// ✅ GOOD: лидерборд предложил кандидата, golden set принимает его или отклоняет
public static bool AcceptSwap(ParserScore baseline, ParserScore candidate)
{
    if (candidate.ParseAccuracy < baseline.ParseAccuracy - NoiseMargin ||
        candidate.InvalidJsonRate > baseline.InvalidJsonRate) // строго: битый JSON ломает разбор
        return false; // хуже за пределами шума или чаще ломает JSON
    return true;      // дальше сравнивают цену и p95 из CandidateReport
}
```

## Questions

> [!qard]- Почему модель из топа лидерборда может быть хуже на вашем продукте?
> Бенчмарк меряет чужую задачу в чужом формате и часто на другом языке. Цифры вендоров посчитаны их harness-ом: свои shots, свой CoT.
> Балл не видит цену, latency, лимиты и надёжность structured output. Поэтому лидерборд даёт shortlist, а решение принимает прогон 2–3 кандидатов на своём golden set.

> [!qard]- Как работает Chatbot Arena и какие у неё слабые места?
> Пользователь видит два анонимных ответа и голосует, имена моделей открываются после голоса. Голоса сводятся в рейтинг Bradley–Terry (на старте был Elo). Сейчас площадка называется Arena, раньше LMArena.
> Слабые места: люди любят длинные оформленные ответы (против этого style control), промпты — чат, а не ваша задача, а приватные варианты дают вендорам best-of-N. Пример — экспериментальный Llama 4 Maverick.

> [!qard]- Что такое data contamination, как её обнаруживают и как от неё защищаются?
> Тестовые вопросы или ответы попали в обучающие данные, и модель вспоминает, а не решает. Обнаруживают переписанным набором в том же стиле: на GSM1k у некоторых семейств точность упала на величину до 8%, у frontier-моделей падения почти нет.
> Защиты: canary string, закрытый test, динамические бенчмарки со свежими вопросами (LiveBench, LiveCodeBench). Свой golden set держат вне промптов, few-shot и публичных репозиториев.

> [!qard]- Как выбрать embedding-модель по MTEB?
> Смотреть колонку Retrieval (nDCG@10), а не среднее. Брать свой язык или многоязычный бенчмарк. Проверять долю zero-shot, max tokens, размерность и лицензию.
> Затем прогнать 2–3 кандидата на своём golden set. Разница в пределах шума — повод взять самую дешёвую.

> [!qard]- Почему нельзя напрямую сравнивать цифры из анонсов двух вендоров?
> Каждый вендор считает своим harness-ом: число shots, CoT, формат промпта, разбор ответа. Карточка Llama 3.1 прямо пишет, что всё посчитано внутренней библиотекой Meta.
> Сравнимы только цифры под одним harness-ом, как в HELM, или ваш собственный eval.

## Related

- [[LLM Evaluation]] — golden set, dev/test, шум и gate.
- [[LLM-as-a-Judge]] — Bradley–Terry из попарных голосов, verbosity bias, length-controlled win rate.
- [[Embedding Models]] — выбор и версионирование embedding-модели.
- [[Retrieval Metrics]] — nDCG@10 и recall.
- [[Vector Search]] — сравнение embedding-моделей в учебном проекте.
- [[Model Routing]] — дешёвая и сильная модель в рантайме.
- [[Prompt Engineering]] — structured output и constrained decoding.
- [[LLM Operations]] — latency, цена и мониторинг модели в проде.
- [[LLM Internals]] — откуда берутся TTFT и tokens/s.

## References

- Hendrycks et al., 2020 — Measuring Massive Multitask Language Understanding (MMLU): https://arxiv.org/abs/2009.03300
- Wang et al., 2024 — MMLU-Pro: https://arxiv.org/abs/2406.01574
- Rein et al., 2023 — GPQA: A Graduate-Level Google-Proof Q\&A Benchmark: https://arxiv.org/abs/2311.12022
- Chen et al., 2021 — Evaluating Large Language Models Trained on Code (HumanEval): https://arxiv.org/abs/2107.03374
- Jimenez et al., 2023 — SWE-bench: https://arxiv.org/abs/2310.06770
- OpenAI — Introducing SWE-bench Verified: https://openai.com/index/introducing-swe-bench-verified/
- Yao et al., 2024 — τ-bench: https://arxiv.org/abs/2406.12045
- Cobbe et al., 2021 — Training Verifiers to Solve Math Word Problems (GSM8K): https://arxiv.org/abs/2110.14168
- LMSYS — Chatbot Arena: https://lmsys.org/blog/2023-05-03-arena/
- LMSYS — Leaderboard update (Bradley–Terry): https://lmsys.org/blog/2023-12-07-leaderboard
- LMSYS — Style control: https://lmsys.org/blog/2024-08-28-style-control/
- Arena — LMArena is now Arena: https://arena.ai/blog/lmarena-is-now-arena/
- lmarena-ai — Leaderboard dataset card: https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset
- Singh et al., 2025 — The Leaderboard Illusion: https://arxiv.org/abs/2504.20879
- Muennighoff et al., 2022 — MTEB: https://arxiv.org/abs/2210.07316
- Enevoldsen et al., 2025 — MMTEB: https://arxiv.org/abs/2502.13595
- MTEB maintainers, 2025 — leaderboard and zero-shot: https://arxiv.org/html/2506.21182v1
- Zhang et al., 2024 — A Careful Examination of LLM Performance on Grade School Arithmetic (GSM1k): https://arxiv.org/abs/2405.00332
- BIG-bench (canary string): https://github.com/google/BIG-bench
- Srivastava et al., "Beyond the Imitation Game" (BIG-bench, 2022): https://arxiv.org/abs/2206.04615
- White et al., 2024 — LiveBench: https://arxiv.org/abs/2406.19314
- Jain et al., 2024 — LiveCodeBench: https://arxiv.org/abs/2403.07974
- Liang et al., 2022 — Holistic Evaluation of Language Models (HELM): https://arxiv.org/abs/2211.09110
- Meta — Llama 3.1 8B Instruct model card: https://huggingface.co/meta-llama/Llama-3.1-8B-Instruct
- Microsoft Learn — IChatClient.GetResponseAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.ichatclient.getresponseasync
- Microsoft Learn — ChatResponse.Usage: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponse.usage
