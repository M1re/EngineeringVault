---
publish: true
title: Fine-Tuning
created: 2026-12-07
modified: 2026-12-07T14:44:30.706Z
published: 2026-12-07T14:44:30.706Z
tags:
  - llm
  - fine-tuning
  - ai-engineering
  - evaluation
summary: Как собрать датасет для дообучения LLM, какие гиперпараметры крутить, чем SFT отличается от DPO и RFT и как доказать, что дообученная модель лучше базовой.
status: done
---

> [!summary]
> Когда дообучать модель, что такое SFT, LoRA, QLoRA и distillation, разобрано в [[Model Adaptation and Self-Hosting]]. Здесь следующий шаг: датасет, гиперпараметры, preference tuning (DPO) и reinforcement fine-tuning (RFT), а также проверка, что дообученная модель действительно лучше базовой.
> Сквозной пример — сценарий «что было бы, если»: маленькую модель учат разбирать запрос «тур в горы в мае до 1000 евро» в JSON фильтров. Учебный проект так не делал.

## Training Dataset

У нас в логах 5 000 пар «запрос → JSON фильтров» от большой модели. Можно сразу учить на них маленькую?

Модель учится предсказывать следующий токен по предыдущим ([[How LLMs Work]]). `Loss` (функция потерь) в SFT — это token-level cross-entropy: насколько её предсказание далеко от токенов примера.

Обычно loss считают только на ответе. В TRL это включает флаг `assistant_only_loss`: с `True` loss считается только по сообщениям assistant, а user и system остаются контекстом. По умолчанию он `False` (TRL v1.19.0), а chat template должен размечать ответ тегами `{% generation %}` (для известных семейств, например Qwen3, TRL патчит шаблон сам).

Качество важнее количества. LIMA (Zhou et al., 2023) дообучила 65B-модель LLaMa всего на 1 000 тщательно отобранных пар. Авторы сформулировали Superficial Alignment Hypothesis: знания и способности модель получает почти целиком в pretraining, а alignment учит её, в каком формате отвечать пользователю. Поэтому датасет учит формату и поведению, а не фактам (почему — в hub-заметке).

Ответы большой модели — не эталон. Маленькая модель скопирует и ошибки teacher: если большая модель путала «майские праздники» с маем, ученица будет путать так же. Пары фильтруют тем же grader-ом, что и в eval (см. [[#Reinforcement Fine-Tuning]]), а спорные случаи проверяют глазами.

Foundry просит до загрузки искать пропущенные сценарии, дубликаты, перекосы и чувствительные данные. Для разбора фильтров пропущенные сценарии — это запрос без фильтров («что посоветуете?»), неоднозначный месяц («на майские») и цена в другой валюте. PII вычищают до того, как они попадут в веса ([[PII Redaction]]), а train, validation и test разделяют до обучения. Как деление ломается на похожих запросах — в [[#In Production]].

Учите тот промпт, который будет в проде. Модели используют разные chat templates и управляющие токены, даже если дообучены от одной базы; шаблон модели берут через `apply_chat_template`. С чужими управляющими токенами модель работает «drastically worse». Отсюда наш практический совет, а не правило вендора: в обучении тот же system prompt и тот же шаблон, что в проде.

```csharp
public sealed record ReviewedParse(string Query, string FiltersJson, bool Approved);

public static class TrainingSetBuilder
{
    public static async Task WriteAsync(IEnumerable<ReviewedParse> parses, string path)
    {
        await using var file = new StreamWriter(path);
        foreach (var parse in parses.Where(p => p.Approved)) // только проверенные пары
        {
            object[] messages =
            [
                new { role = "system", content = ParserPrompts.System }, // ParserPrompts.System — константа, которую шлёт прод
                new { role = "user", content = parse.Query },
                new { role = "assistant", content = parse.FiltersJson }  // цель обучения
            ];
            await file.WriteLineAsync(JsonSerializer.Serialize(new { messages })); // строка JSONL = диалог
        }
    }
}
```

## Hyperparameters and Overfitting

Training loss упал почти до нуля, а на новых запросах модель стала хуже базовой. Что пошло не так?

`Epoch` — один полный проход по датасету. `Learning rate` — размер шага, на который сдвигаются веса при каждом обновлении. `Batch size` — сколько примеров обрабатывается за один forward и backward pass; больший batch даёт более редкие обновления с меньшей дисперсией.

В Foundry для SFT это `n_epochs`, `batch_size` и `learning_rate_multiplier` (на дату заметки). Каждый принимает число или `auto`, и допустимые значения зависят от модели; меньший `learning_rate_multiplier` помогает снизить overfitting. В TRL по умолчанию `num_train_epochs` 3.0 и `learning_rate` 2e-5, а для адаптеров обычно берут больше, около 1e-4.

На маленьком датасете каждая лишняя эпоха двигает модель к запоминанию конкретных примеров. Training loss продолжает падать, а validation loss разворачивается вверх. Foundry показывает обе кривые (`train_loss`, `full_valid_loss`) и советует разбирать проваленные validation-примеры, когда они расходятся. Чекпоинт выбирают по held-out eval, а не берут последний.

### LoRA Hyperparameters

У LoRA свои ручки. В PEFT это поля `LoraConfig` (PEFT v0.22.0):

- `r` — rank, внутренний размер матриц адаптера; по умолчанию 8;
- `lora_alpha` — масштаб поправки: она умножается на `alpha / r`; по умолчанию 8;
- `target_modules` — к каким слоям цеплять адаптер. По умолчанию `None`, и PEFT выбирает слои по архитектуре; `'all-linear'` берёт все linear-слои, кроме выходного.

Большой rank нужен не всегда. В статье LoRA на GPT-3 175B (WikiSQL и MultiNLI) ранга 1 хватало, если адаптировать `W_q` и `W_v` вместе; для одного `W_q` нужен был ранг больше. Это одна модель и два датасета, а не правило для любой задачи.

`Catastrophic forgetting` — модель стала лучше в задаче и хуже во всём остальном. Biderman et al. (2024) сравнили LoRA и full fine-tuning на программировании и математике. В стандартных low-rank настройках LoRA выучила целевой домен заметно хуже, зато лучше сохранила качество базы вне домена. Это и есть выбор: full fine-tuning даёт больше в задаче, LoRA меньше портит остальное.

## Preference Tuning: RLHF and DPO

Оба ответа модели формально верны, но пользователи предпочитают один. Как научить модель предпочтению, если «идеального ответа» для SFT нет?

SFT нужен один эталонный ответ. Preference tuning нужно меньше: «ответ A лучше ответа B» для одного и того же входа. По Foundry, DPO подходит, когда качество зависит от предпочтений, например тона или полноты, а не от одного верного ответа.

Классический путь — RLHF, как в InstructGPT (Ouyang et al., 2022): SFT на демонстрациях людей → reward model, которая предсказывает, какой ответ выберет человек → RL (PPO), где SFT-модель учится набирать больше reward.

В человеческой оценке на их распределении промптов ответы InstructGPT на 1.3B предпочли ответам GPT-3 на 175B, хотя параметров в 100 раз меньше. Цена: три этапа, отдельная reward model и RL с сэмплированием ответов.

`DPO` (Direct Preference Optimization, Rafailov et al., 2023) решает ту же задачу без отдельно обученной reward model и без сэмплирования из модели во время обучения. Reward в нём неявный: его задаёт сама обучаемая модель. Обучение сводится к простой classification loss на тройках (prompt, chosen, rejected). В экспериментах статьи DPO управлял тональностью лучше PPO-based RLHF и не уступал ему в summarization и single-turn dialogue.

Параметр `β` в статье задаёт, насколько модель может уйти от reference policy — исходной SFT-модели. Foundry параметр по имени не называет: он говорит о балансе между выученными предпочтениями и близостью к исходной модели. DPO можно запускать поверх SFT-модели, Foundry это допускает; на практике часто так и делают.

Пары должны различаться именно тем свойством, которому учим. Если chosen и rejected отличаются случайными деталями, модель учит шум. Строка DPO в формате Foundry (на дату заметки): `input` с сообщениями, `preferred_output` и `non_preferred_output` на тот же вход. Оба JSON валидны, но предпочтительный не выдумывает цену, которой нет в запросе:

```json
{"input":{"messages":[{"role":"user","content":"недорогой тур в горы в мае"}]},"preferred_output":[{"role":"assistant","content":"{\"category\":\"mountains\",\"month\":5}"}],"non_preferred_output":[{"role":"assistant","content":"{\"category\":\"mountains\",\"month\":5,\"priceCap\":500}"}]}
```

## Reinforcement Fine-Tuning

Правильный JSON фильтров легко проверить кодом, но тысячу идеальных ответов писать долго. Можно учить по оценке, а не по образцу?

`RFT` (reinforcement fine-tuning) так и делает. Датасет — только промпты: `messages`, который заканчивается сообщением user, плюс поля для grader, например `reference_answer`. `Grader` — функция награды. Цикл обучения такой: модель генерирует ответы, grader ставит каждому оценку, обучение сдвигает веса к ответам с высокой оценкой.

RFT подходит, когда верных решений может быть несколько и их качество можно надёжно оценить. В Foundry RFT доступен для `o4-mini`, `gpt-5` по приглашению и нескольких preview-моделей, например `gpt-oss-120b` (на дату заметки).

Типы grader в Foundry: `string_check` (точное совпадение или подстрока), `text_similarity` (похожесть на эталон, например `fuzzy_match` или `rouge_l`), `score_model` (другая модель оценивает по рубрике, см. [[LLM-as-a-Judge]]), `python` (своя функция `grade(sample, item)` без доступа к сети) и `multi` (комбинация нескольких). В примерах Foundry оценки от 0 до 1, с 0.5 за частично верный ответ.

`Reward hacking` — модель оптимизирует неточную замену награды и в итоге плохо решает настоящую задачу. Награда при этом растёт, а задача не решается. Поэтому grader проверяют на верных, неверных и битых ответах и убеждаются, что поверхностный ответ не получает высокую оценку.

Senior-взгляд: grader — это ваша eval-метрика, превращённая в сигнал обучения. Одни и те же правила должны считать и награду в RFT, и оценку в eval. В Foundry свой grader пишут на Python, поэтому C#-версия ниже — эталон для eval, а в `python` grader её переносят один в один. Дыра в grader — уже не ошибка отчёта, а то, чему модель научится.

```csharp
public sealed record TourFilters(string? Category, int? Month, decimal? PriceCap, string? Currency);

public static class FilterGrader
{
    static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web); // camelCase-поля JSON

    public static double Score(string output, TourFilters expected)
    {
        TourFilters? actual;
        try { actual = JsonSerializer.Deserialize<TourFilters>(output, Web); }
        catch (JsonException) { return 0.0; } // Deserialize бросает JsonException на невалидном JSON
        if (actual is null) return 0.0;
        // ❌ BAD: вернуть здесь 1.0 — любой валидный JSON получит максимум, и модель выучит отвечать "{}"

        // ✅ GOOD: доля верных полей среди тех, что есть в эталоне или в ответе
        (object? Expected, object? Actual)[] fields = [(expected.Category, actual.Category),
            (expected.Month, actual.Month), (expected.PriceCap, actual.PriceCap), (expected.Currency, actual.Currency)];
        var relevant = fields.Where(f => f.Expected is not null || f.Actual is not null).ToList();
        if (relevant.Count == 0) return 1.0; // запрос без фильтров, и модель их не придумала
        return relevant.Count(f => Equals(f.Expected, f.Actual)) / (double)relevant.Count; // "{}" на «тур в горы в мае» → 0
    }
}
```

| | SFT | DPO | RFT |
|---|---|---|---|
| Данные | вход и эталонный ответ | вход, лучший и худший ответ | промпты и grader |
| Чему учит | формату и поведению по образцу | предпочтению между верными ответами | ответам, которые grader оценивает выше |
| Главный риск | копирует ошибки датасета | пары отличаются не тем свойством | reward hacking |

## Evaluating a Fine-Tuned Model

Validation loss у дообученной модели ниже, чем у базовой. Можно выкатывать?

Нет. Loss измеряет, насколько модель угадывает токены примеров, а не решает ли она задачу. Foundry прямо пишет: не выбирайте модель только по training loss, а для DPO точность предсказания токенов вообще не показывает, совпадают ли ответы с предпочтениями. Сравнивают метрики задачи на отложенном test set: долю валидного JSON и долю верных полей. Как собрать golden set и встроить его в CI — в [[LLM Evaluation]].

Выигрыш не гарантирован, поэтому сравнение с базой на held-out данных обязательно. Базовых линий нужно две: базовая модель с **лучшим** промптом, который вы смогли написать, и базовая модель с **тем же** промптом, что был в обучении. Без второй прирост может оказаться заслугой промпта, а не весов.

Проверяйте не только целевую задачу. Qi et al. (2023) сломали safety guardrails GPT-3.5 Turbo дообучением всего на 10 вредных примерах, меньше чем за \$0.20 по ценам 2023 года. Дообучение на обычных безвредных датасетах тоже ослабляло safety alignment, хотя и меньше. Поэтому в eval добавляют небольшой набор общих вопросов и запросов, на которые модель должна отказать. Safety-контроли на уровне приложения остаются в любом случае.

Оценивают тот артефакт, который будет обслуживать трафик: адаптер поверх базы, слитую модель или квантованную версию, через тот же `IChatClient`, что и прод. Квантование и serving — в [[LLM Quantization]] и [[LLM Serving]].

Harness гоняет один test set и один `FilterGrader` по всем кандидатам. `GetResponseAsync` отправляет сообщения модели, а `ChatResponse.Text` склеивает текст ответа:

```csharp
// testSet: (Query, Expected); candidates: (Name, IChatClient, SystemPrompt) — база с лучшим промптом, база с training-промптом, дообученная модель
foreach (var (name, client, systemPrompt) in candidates)
{
    double total = 0;
    foreach (var (query, expected) in testSet)
    {
        ChatMessage[] messages = [new(ChatRole.System, systemPrompt), new(ChatRole.User, query)];
        var response = await client.GetResponseAsync(messages, cancellationToken: ct);
        total += FilterGrader.Score(response.Text, expected); // те же правила, что в RFT-grader
    }
    Console.WriteLine($"{name}: {total / testSet.Count:F3}");
}
```

## Pitfalls & Trade-offs

1. **Ошибки teacher становятся привычками student.** Логи взяли без проверки. Большая модель иногда путала «на майские» с целым маем, и маленькая теперь делает это уверенно и всегда. Сначала фильтруйте пары grader-ом и разбирайте спорные глазами.
2. **В обучении один промпт, в проде другой.** Модель учили с одним system message, а сервис шлёт другой, или runtime применяет не тот chat template. Ошибки нет, просто JSON начинает ломаться.
3. **Чекпоинт по training loss или «ещё пара эпох».** Выигрыш: модель идеально повторяет примеры. Цена: на новых запросах она хуже базы. Выбирайте чекпоинт по held-out eval.
4. **Forgetting и safety-регрессия.** Выигрыш: качество в задаче. Цена: общие способности и отказы на вредные запросы. LoRA отдаёт часть выигрыша в задаче за меньшее забывание.
5. **Слабый grader в RFT.** Выигрыш: не нужно писать тысячу эталонных ответов. Цена: модель находит дыру grader-а, например отвечает `{}`, и награда растёт без пользы.

## In Production

Типичная ошибка, не код проекта: утечка между train и test через почти одинаковые запросы. Симптом: дообученный разборщик на test split заметно обходит базовую модель, а за неделю A/B на реальном трафике оказывается хуже. Ошибок нигде нет.

Причина: строки логов перемешали случайно и отрезали десятую часть в test. В логах один и тот же запрос встречается много раз с мелкими отличиями: «Тур в горы в мае!» и «тур в горы  в мае», плюс повторы внутри сессий. В итоге test в основном повторяет train, и eval меряет память модели, а не обобщение. Foundry называет утечку отдельным риском и требует разделять train, validation и test.

```csharp
// ❌ BAD: «Тур в горы в мае!» попадает в train, «тур в горы  в мае» — в test
var shuffled = rows.OrderBy(_ => Random.Shared.Next()).ToList(); // rows — List<ReviewedParse> из логов
var test = shuffled.Take(shuffled.Count / 10).ToList();
var train = shuffled.Skip(shuffled.Count / 10).ToList();
```

Исправление: нормализовать запрос и выбирать split по хешу нормализованного ключа. Тогда все строки с одним ключом попадают в один split. `string.GetHashCode()` для этого не годится: он не гарантированно стабилен между запусками и версиями .NET, хранить его нельзя. Нужен стабильный хеш, например `XxHash64.HashToUInt64` из пакета `System.IO.Hashing`:

```csharp
using System.IO.Hashing; // пакет System.IO.Hashing

public static class DatasetSplitter
{
    // «Тур в горы в мае!» и «тур в горы  в мае» → «тур в горы в мае»
    public static string NormalizeQuery(string query) =>
        Regex.Replace(Regex.Replace(query.ToLowerInvariant(), @"[^\w\s]", " "), @"\s+", " ").Trim();

    // ✅ GOOD: split[true] — test (~10%), split[false] — train; один ключ → один хеш → тот же split при каждом запуске.
    public static ILookup<bool, ReviewedParse> Split(IEnumerable<ReviewedParse> rows) =>
        rows.ToLookup(r => XxHash64.HashToUInt64(Encoding.UTF8.GetBytes(NormalizeQuery(r.Query))) % 10 == 0);
}
```

Нормализация ловит только регистр, пунктуацию и пробелы. Перефразы («тур в горы, май») она не склеит; для них нужен поиск near-duplicates, например по embeddings ([[Embeddings and Vector Search]]).

## Questions

> [!qard]- Как собрать датасет для fine-tuning из логов и что в нём важнее — размер или качество?
> Качество: LIMA дообучила 65B-модель всего на 1 000 отобранных пар, и этого хватило: по Superficial Alignment Hypothesis знания модель получает в pretraining, а дообучение учит формату ответа.
> Ответы teacher-модели фильтруют grader-ом и глазами, добавляют трудные случаи, убирают дубли и PII, делят train, validation и test до обучения.
> В обучении тот же system prompt и chat template, что в проде: несовпадение управляющих токенов молча роняет качество.

> [!qard]- Training loss падает, а качество на новых данных — нет. Что происходит и какие гиперпараметры крутить?
> Это overfitting: на маленьком датасете лишние эпохи учат модель запоминать примеры, и validation loss идёт вверх.
> Уменьшают число эпох или learning rate multiplier, а чекпоинт выбирают по held-out eval, а не последний.
> У LoRA свои ручки: `r`, `lora_alpha` (поправка масштабируется на `alpha / r`) и `target_modules`. LoRA учит задачу хуже full fine-tuning, зато меньше забывает остальное.

> [!qard]- Чем DPO отличается от SFT и от классического RLHF, и когда он нужен?
> SFT учит по одному эталонному ответу. DPO учит по паре «лучше / хуже» на один вход и нужен, когда верных ответов несколько, а важно предпочтение: тон, полнота, выбор фильтра.
> RLHF — три этапа: SFT, отдельная reward model, RL через PPO. DPO обходится без отдельно обученной reward model и без сэмплирования: reward неявно задаёт сама модель, а обучение — простая classification loss.
> `β` держит модель близко к исходной SFT-модели. Риск: если пары отличаются не тем свойством, модель учит шум.

> [!qard]- Что такое reinforcement fine-tuning, как устроен grader и что такое reward hacking?
> RFT учит по оценке, а не по образцу: модель генерирует ответы, grader их оценивает, веса сдвигаются к высоким оценкам. Датасет — только промпты и поля для grader.
> В Foundry grader бывает `string_check`, `text_similarity`, `score_model`, `python` и `multi`.
> Reward hacking — модель максимизирует неточный grader вместо задачи, например получает 1.0 за пустой JSON. Grader тестируют на верных, неверных и битых ответах и используют ту же логику в eval.

> [!qard]- Как доказать, что дообученная модель лучше базовой, и что проверить кроме целевой метрики?
> Сравнить метрики задачи на отложенном test set, а не loss, против двух базовых линий: база с лучшим промптом и база с training-промптом.
> Добавить общий и safety-набор: Qi et al. сломали защиту GPT-3.5 Turbo десятью вредными примерами, и даже безвредное дообучение может её ослабить.
> Оценивать тот артефакт, который пойдёт в прод (адаптер, слитую или квантованную модель), и проверить split на утечку похожих запросов.

## Related

- [[Model Adaptation and Self-Hosting]] — когда дообучать, SFT, LoRA, QLoRA, distillation.
- [[LLM Evaluation]] — golden set, dev/test split, регрессии в CI.
- [[LLM-as-a-Judge]] — модель как grader.
- [[LLM Quantization]] — квантованная версия дообученной модели.
- [[LLM Serving]] — адаптеры в проде, multi-LoRA.
- [[How LLMs Work]] — предсказание следующего токена и loss.
- [[Prompt Engineering and Structured Output]] — промпт и JSON schema, с которыми сравнивают.
- [[PII Redaction]] — чистка логов перед обучением.
- [[LLM Security]] — safety-контроли приложения.
- [[Embeddings and Vector Search]] — поиск near-duplicates.

## References

- Microsoft Learn — Foundry fine-tuning overview: https://learn.microsoft.com/en-us/azure/foundry/fine-tuning/overview
- Microsoft Learn — Foundry supervised fine-tuning: https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/fine-tuning
- Microsoft Learn — Foundry direct preference optimization: https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/fine-tuning-direct-preference-optimization
- Microsoft Learn — Foundry reinforcement fine-tuning: https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/reinforcement-fine-tuning
- Hugging Face TRL — SFT Trainer: https://huggingface.co/docs/trl/sft\_trainer
- Hugging Face Transformers — Chat templates: https://huggingface.co/docs/transformers/main/en/chat\_templating
- Hugging Face PEFT — LoRA reference: https://huggingface.co/docs/peft/package\_reference/lora
- Zhou et al., 2023 — LIMA: Less Is More for Alignment: https://arxiv.org/abs/2305.11206
- Hu et al., 2021 — LoRA: https://arxiv.org/abs/2106.09685
- Biderman et al., 2024 — LoRA Learns Less and Forgets Less: https://arxiv.org/abs/2405.09673
- Ouyang et al., 2022 — Training language models to follow instructions with human feedback: https://arxiv.org/abs/2203.02155
- Rafailov et al., 2023 — Direct Preference Optimization: https://arxiv.org/abs/2305.18290
- Skalse et al., 2022 — Defining and Characterizing Reward Hacking: https://arxiv.org/abs/2209.13085
- Qi et al., 2023 — Fine-tuning Aligned Language Models Compromises Safety: https://arxiv.org/abs/2310.03693
- Microsoft Learn — IChatClient.GetResponseAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.ichatclient.getresponseasync
- Microsoft Learn — ChatResponse.Text: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponse.text
- Microsoft Learn — String.GetHashCode: https://learn.microsoft.com/en-us/dotnet/api/system.string.gethashcode
- Microsoft Learn — XxHash64: https://learn.microsoft.com/en-us/dotnet/api/system.io.hashing.xxhash64
