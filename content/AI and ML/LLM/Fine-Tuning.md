---
publish: true
title: Fine-Tuning
created: 2026-12-07
modified: 2026-12-08T14:13:58.360Z
published: 2026-12-08T14:13:58.360Z
tags:
  - llm
  - fine-tuning
  - ai-engineering
  - evaluation
summary: Как собрать датасет для дообучения LLM, какие гиперпараметры крутить, чем SFT отличается от DPO и RFT и как доказать, что дообученная модель лучше базовой.
status: done
order: 20
prereqs:
  - "[[Model Adaptation]]"
  - "[[LLM Evaluation]]"
---

> [!summary]
> Дообучение начинается с датасета: качество пар важнее их числа. Дальше — гиперпараметры против overfitting, DPO для предпочтений, RFT для оценки кодом и проверка на test set против базы с лучшим промптом.
> Пример по всей заметке: маленькая модель разбирает запрос «тур в горы в мае до 1000 евро» в JSON фильтров.

## Training Dataset

У нас в логах 5 000 пар «запрос → JSON фильтров» от большой модели. Можно сразу учить на них маленькую?

Модель учится предсказывать следующий токен ([[LLM Internals]]). `Loss` в SFT показывает, насколько её предсказание далеко от токенов примера. Loss лучше считать только на ответе assistant, а user и system оставить контекстом. В TRL это не по умолчанию: включают `assistant_only_loss=True`.

Качество важнее количества. LIMA (Zhou et al., 2023) дообучила 65B-модель всего на 1 000 отобранных пар. Вывод авторов: знания модель получает в pretraining, а дообучение учит её формату ответа. Поэтому датасет учит поведению, а не фактам.

Ответы большой модели — не эталон. Маленькая скопирует и её ошибки: если teacher путал «майские праздники» с маем, ученица будет путать так же. Пары фильтруют тем же grader-ом, что и в eval, а спорные проверяют глазами.

До обучения:

1. Ищут пропущенные сценарии: запрос без фильтров («что посоветуете?»), «на майские», цену в другой валюте.
2. Убирают дубликаты и PII ([[PII Redaction]]).
3. Делят train, validation и test.
4. Берут тот же system prompt и chat template, что в проде. С чужими управляющими токенами модель работает заметно хуже.

```csharp
public sealed record ReviewedParse(string Query, string FiltersJson, bool Approved);

public static async Task WriteTrainingSetAsync(IEnumerable<ReviewedParse> parses, string path)
{
    await using var file = new StreamWriter(path);
    foreach (var parse in parses.Where(p => p.Approved)) // только проверенные пары
    {
        object[] messages =
        [
            new { role = "system", content = ParserPrompts.System }, // тот же промпт, что шлёт прод
            new { role = "user", content = parse.Query },
            new { role = "assistant", content = parse.FiltersJson }  // цель обучения
        ];
        await file.WriteLineAsync(JsonSerializer.Serialize(new { messages })); // строка JSONL = диалог
    }
}
```

## Hyperparameters and Overfitting

Training loss упал почти до нуля, а на новых запросах модель стала хуже базовой. Что пошло не так?

- `Epoch` — один полный проход по датасету.
- `Learning rate` — размер шага, на который сдвигаются веса.
- `Batch size` — сколько примеров идёт в одно обновление весов.

На маленьком датасете каждая лишняя эпоха двигает модель к запоминанию примеров. Training loss падает, а validation loss разворачивается вверх. Лечат меньшим числом эпох или меньшим learning rate. Чекпоинт выбирают по held-out eval, а не берут последний.

У LoRA свои ручки: `r` (rank, размер матриц адаптера), `lora_alpha` (масштаб поправки) и `target_modules` (к каким слоям цеплять адаптер).

`Catastrophic forgetting` — модель стала лучше в задаче и хуже во всём остальном. По Biderman et al. (2024), LoRA учит целевой домен хуже full fine-tuning, зато лучше сохраняет остальное.

## Preference Tuning: RLHF and DPO

Оба ответа формально верны, но пользователи предпочитают один. Как этому научить, если «идеального ответа» для SFT нет?

Preference tuning учит по паре «ответ A лучше ответа B» на один вход. Он нужен, когда качество зависит от предпочтений: тона, полноты, выбора фильтра.

Классический путь — RLHF (InstructGPT, Ouyang et al., 2022). Три этапа: SFT на демонстрациях → reward model, которая предсказывает выбор человека → RL (PPO) против этой reward model.

`DPO` (Rafailov et al., 2023) решает ту же задачу без отдельной reward model и без сэмплирования при обучении. Обучение сводится к простой classification loss на тройках (prompt, chosen, rejected). Параметр `β` задаёт, насколько модель может уйти от исходной SFT-модели.

Пары должны различаться именно тем свойством, которому учим, иначе модель учит шум. Здесь предпочтительный ответ не выдумывает цену, которой нет в запросе:

```json
{"input":{"messages":[{"role":"user","content":"недорогой тур в горы в мае"}]},"preferred_output":[{"role":"assistant","content":"{\"category\":\"mountains\",\"month\":5}"}],"non_preferred_output":[{"role":"assistant","content":"{\"category\":\"mountains\",\"month\":5,\"priceCap\":500}"}]}
```

## Reinforcement Fine-Tuning

Верный JSON легко проверить кодом, но тысячу эталонных ответов писать долго. Можно учить по оценке, а не по образцу?

`RFT` так и делает. Датасет — только промпты и поля для оценки. Модель генерирует ответы, `grader` (функция награды) ставит каждому оценку, веса сдвигаются к ответам с высокой оценкой. Grader бывает точным сравнением, похожестью на эталон, другой моделью ([[LLM-as-a-Judge]]) или своим кодом.

`Reward hacking` — модель оптимизирует неточную награду и не решает настоящую задачу. Награда растёт, а пользы нет. Grader — это eval-метрика, ставшая сигналом обучения: дыра в нём становится тем, чему модель научится.

```csharp
public sealed record TourFilters(string? Category, int? Month, decimal? PriceCap, string? Currency);

public static double Score(string output, TourFilters expected)
{
    TourFilters? actual;
    try { actual = JsonSerializer.Deserialize<TourFilters>(output, JsonSerializerOptions.Web); }
    catch (JsonException) { return 0.0; }
    if (actual is null) return 0.0;
    // ❌ BAD: вернуть здесь 1.0 — модель выучит отвечать "{}"

    // ✅ GOOD: доля верных полей среди тех, что есть в эталоне или в ответе
    (object? Expected, object? Actual)[] fields = [(expected.Category, actual.Category),
        (expected.Month, actual.Month), (expected.PriceCap, actual.PriceCap), (expected.Currency, actual.Currency)];
    var relevant = fields.Where(f => f.Expected is not null || f.Actual is not null).ToList();
    if (relevant.Count == 0) return 1.0; // запрос без фильтров, и модель их не придумала
    return relevant.Count(f => Equals(f.Expected, f.Actual)) / (double)relevant.Count;
}
```

| | SFT | DPO | RFT |
|---|---|---|---|
| Данные | вход и эталонный ответ | вход, лучший и худший ответ | промпты и grader |
| Чему учит | формату по образцу | предпочтению между верными ответами | ответам с высокой оценкой |
| Главный риск | копирует ошибки датасета | пары отличаются не тем | reward hacking |

## Evaluating a Fine-Tuned Model

Validation loss ниже, чем у базовой модели. Можно выкатывать?

Нет. Loss измеряет, насколько модель угадывает токены примеров, а не решает ли она задачу. Сравнивают метрики задачи на отложенном test set: долю валидного JSON и долю верных полей ([[LLM Evaluation]]).

Базовых линий две: база с лучшим промптом и база с тем же промптом, что в обучении. Без второй прирост может оказаться заслугой промпта, а не весов.

Проверяют и то, что вне задачи. Qi et al. (2023) сломали safety guardrails GPT-3.5 Turbo дообучением на 10 вредных примерах. Даже безвредный датасет ослаблял защиту, хотя и меньше. Поэтому в eval добавляют общие вопросы и запросы, на которые модель должна отказать.

Оценивают тот артефакт, который пойдёт в прод: адаптер, слитую или квантованную модель ([[Model Adaptation#Quantization]]), через тот же `IChatClient`, что и прод.

## Pitfalls & Trade-offs

1. **Ошибки teacher становятся привычками student.** Логи взяли без проверки, и маленькая модель уверенно путает «на майские» с маем. Фильтруйте пары grader-ом.
2. **В обучении один промпт, в проде другой.** Или runtime применяет не тот chat template. Ошибки нет, просто JSON начинает ломаться.
3. **Чекпоинт по training loss.** Выигрыш: модель идеально повторяет примеры. Цена: на новых запросах она хуже базы.
4. **Forgetting и safety-регрессия.** Выигрыш: качество в задаче. Цена: общие способности и отказы. LoRA отдаёт часть выигрыша за меньшее забывание.
5. **Слабый grader в RFT.** Выигрыш: не нужны эталонные ответы. Цена: модель находит дыру, например отвечает `{}`.

## In Production

Типичная ошибка: утечка между train и test через почти одинаковые запросы. Дообученный разборщик на test заметно обходит базу, а в A/B на реальном трафике оказывается хуже.

Причина: строки логов перемешали случайно. В логах один запрос встречается много раз с мелкими отличиями: «Тур в горы в мае!» и «тур в горы  в мае». Test повторяет train, и eval меряет память модели, а не обобщение.

```csharp
// ❌ BAD: «Тур в горы в мае!» попадает в train, «тур в горы  в мае» — в test
var shuffled = rows.OrderBy(_ => Random.Shared.Next()).ToList();
var test = shuffled.Take(shuffled.Count / 10).ToList();
```

Исправление: нормализовать запрос и выбирать split по стабильному хешу. Все строки с одним ключом попадают в один split. `string.GetHashCode()` не годится: он не гарантированно стабилен между запусками и версиями .NET.

```csharp
// ✅ GOOD: один нормализованный ключ → один хеш → тот же split при каждом запуске
static string NormalizeQuery(string query) =>
    Regex.Replace(Regex.Replace(query.ToLowerInvariant(), @"[^\w\s]", " "), @"\s+", " ").Trim();

ILookup<bool, ReviewedParse> split = rows.ToLookup( // true — test (~10%)
    r => XxHash64.HashToUInt64(Encoding.UTF8.GetBytes(NormalizeQuery(r.Query))) % 10 == 0);
```

Перефразы («тур в горы, май») нормализация не склеит; для них ищут near-duplicates по embeddings ([[Vector Search]]).

## Questions

> [!qard]- Как собрать датасет для fine-tuning из логов и что важнее — размер или качество?
> Качество: LIMA дообучила 65B-модель на 1 000 отобранных пар. Знания модель получает в pretraining, а дообучение учит формату.
> Ответы teacher фильтруют grader-ом и глазами, добавляют трудные случаи, убирают дубли и PII, делят данные до обучения.
> Промпт и chat template в обучении те же, что в проде.

> [!qard]- Training loss падает, а качество на новых данных — нет. Что происходит?
> Overfitting: лишние эпохи учат модель запоминать примеры, и validation loss идёт вверх.
> Уменьшают эпохи или learning rate, чекпоинт выбирают по held-out eval.
> LoRA учит задачу хуже full fine-tuning, зато меньше забывает остальное.

> [!qard]- Чем DPO отличается от SFT и от классического RLHF?
> SFT учит по одному эталону. DPO учит по паре «лучше / хуже» и нужен, когда важно предпочтение.
> RLHF — SFT, отдельная reward model и RL через PPO. DPO обходится без reward model и без сэмплирования: простая classification loss.
> `β` держит модель близко к исходной. Если пары отличаются не тем свойством, модель учит шум.

> [!qard]- Что такое reinforcement fine-tuning и reward hacking?
> RFT учит по оценке: модель генерирует ответы, grader их оценивает, веса сдвигаются к высоким оценкам.
> Reward hacking — модель максимизирует неточный grader, например получает 1.0 за пустой JSON.
> Grader тестируют на верных, неверных и битых ответах и используют ту же логику в eval.

> [!qard]- Как доказать, что дообученная модель лучше базовой?
> Метрики задачи на отложенном test set, а не loss, против двух базовых линий: база с лучшим промптом и база с training-промптом.
> Плюс общий и safety-набор: даже безвредное дообучение может ослабить защиту.
> Оценивают тот артефакт, что пойдёт в прод, и проверяют split на утечку похожих запросов.

## Related

- [[Model Adaptation]] — когда дообучать, SFT, LoRA, QLoRA, distillation, квантование и serving.
- [[LLM Evaluation]] — golden set, dev/test split, регрессии в CI.
- [[LLM-as-a-Judge]] — модель как grader.
- [[Model Adaptation#Model Serving]] — адаптеры в проде, multi-LoRA.
- [[LLM Internals]] — предсказание следующего токена и loss.
- [[Prompt Engineering]] — промпт и JSON schema, с которыми сравнивают.
- [[PII Redaction]] — чистка логов перед обучением.
- [[LLM Security]] — safety-контроли приложения.
- [[Vector Search]] — поиск near-duplicates.

## References

- Microsoft Learn — Foundry fine-tuning overview: https://learn.microsoft.com/en-us/azure/foundry/fine-tuning/overview
- Microsoft Learn — Foundry supervised fine-tuning: https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/fine-tuning
- Microsoft Learn — Foundry direct preference optimization: https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/fine-tuning-direct-preference-optimization
- Microsoft Learn — Foundry reinforcement fine-tuning: https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/reinforcement-fine-tuning
- Hugging Face TRL — SFT Trainer: https://huggingface.co/docs/trl/sft\_trainer
- Hugging Face Transformers — Chat templates: https://huggingface.co/docs/transformers/main/en/chat\_templating
- Hugging Face PEFT — LoRA reference: https://huggingface.co/docs/peft/package\_reference/lora
- Zhou et al., 2023 — LIMA: Less Is More for Alignment: https://arxiv.org/abs/2305.11206
- Biderman et al., 2024 — LoRA Learns Less and Forgets Less: https://arxiv.org/abs/2405.09673
- Ouyang et al., 2022 — Training language models to follow instructions with human feedback: https://arxiv.org/abs/2203.02155
- Rafailov et al., 2023 — Direct Preference Optimization: https://arxiv.org/abs/2305.18290
- Skalse et al., 2022 — Defining and Characterizing Reward Hacking: https://arxiv.org/abs/2209.13085
- Qi et al., 2023 — Fine-tuning Aligned Language Models Compromises Safety: https://arxiv.org/abs/2310.03693
- Microsoft Learn — String.GetHashCode: https://learn.microsoft.com/en-us/dotnet/api/system.string.gethashcode
- Microsoft Learn — XxHash64: https://learn.microsoft.com/en-us/dotnet/api/system.io.hashing.xxhash64
