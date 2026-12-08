---
publish: true
title: Tokenization
created: 2026-12-07
modified: 2026-12-08T14:13:58.355Z
published: 2026-12-08T14:13:58.355Z
tags:
  - llm
  - tokenization
  - llm-cost
summary: Как BPE строит словарь модели, почему один текст даёт разное число токенов в разных моделях и языках, откуда лишние input-токены и как считать и обрезать текст по токенам в .NET.
status: done
order: 2
prereqs:
  - "[[LLM Fundamentals]]"
---

> [!summary]
> Tokenizer режет текст на куски фиксированного словаря модели; BPE строит словарь, склеивая частые пары. Поэтому число токенов зависит от модели, языка и формата текста. Основы — в hub [[LLM Fundamentals]].
> Оценка стоимости и лимит embedding-модели ломаются, если считать не тем tokenizer-ом или не тот текст.

## Subword Tokens and BPE

Почему словарь модели не состоит ни из целых слов, ни из отдельных букв?

- `Vocabulary` — фиксированная таблица «кусок текста → token ID». Модель видит только ID.
- `Tokenizer` — код, который режет текст на куски из словаря и переводит их в ID и обратно.

Словарь целых слов огромен: каждая форма слова — отдельный токен. Слова, которого нет в словаре, модель не видит: вместо `Tbilisi` придёт `<unk>`.

Словарь букв знает любое слово, но последовательности становятся намного длиннее. Subword-словарь берёт лучшее из двух: частые слова — один токен, редкие собираются из кусков.

`BPE` (byte-pair encoding) учит словарь так:

1. Корпус режется на слова, каждое слово — на символы.
2. Считаются соседние пары символов внутри слов.
3. Самая частая пара склеивается в новый символ. Это `merge rule`.
4. Шаги 2–3 повторяются, пока словарь не дорастёт до заданного размера.

Учебный пример, не словарь реальной модели:

```text
корпус:   tour ×5, tours ×3, toulouse ×2
merge 1:  o + u   → ou     t ou r | t ou r s | t ou l ou s e
merge 2:  t + ou  → tou    tou r | tou r s | tou l ou s e
merge 3:  tou + r → tour   tour | tour s | tou l ou s e
```

Новый текст кодируется так: разбить на символы и применять выученные merges в том порядке, в котором их выучили. Порядок фиксирован, поэтому один текст всегда даёт одни и те же ID.

Следствие: `red`, `Red` и ` red` с пробелом — разный текст для tokenizer-а. Одно слово режется по-разному в зависимости от регистра и соседнего текста.

## Byte-Level BPE and Vocabularies

Что делает tokenizer GPT с эмодзи, которого никогда не видел при обучении?

`Byte-level BPE` берёт за базовый словарь 256 значений байта, а не символы Unicode. Любой текст в UTF-8 — это байты, поэтому `<unk>` не бывает. Незнакомый символ просто станет несколькими байтовыми токенами.

До merges текст режет regex (`pre-tokenization`): слова, числа, пунктуация и пробелы идут отдельными кусками, и merges не склеивают через их границу.

Словарь — часть модели. Модель обучена на своих ID, поэтому tokenizer нельзя заменить чужим, а у разных семейств один текст даёт разное число токенов.

| Tokenizer | Модели |
|---|---|
| `cl100k_base` | GPT-4, GPT-3.5 Turbo, `text-embedding-3-small/large` |
| `o200k_base` | GPT-4o, GPT-4.1, o1, o3, GPT-5 |
| Llama 3 | Llama 3, словарь 128K |
| XLM-RoBERTa (SentencePiece) | XLM-R, bge-m3 |
| Claude | локальной библиотеки нет, считают через API |

Кроме BPE есть WordPiece (семейство BERT) и Unigram (T5). SentencePiece — библиотека, которая применяет BPE или Unigram прямо к сырому тексту.

Больший словарь даёт меньше токенов: словарь Llama 3 (128K) даёт до 15% меньше токенов, чем словарь Llama 2 (32K).

У embedding-модели свой tokenizer. bge-m3 режет текст tokenizer-ом XLM-RoBERTa, а не tokenizer-ом чат-модели.

## Token Counts Across Languages

Почему «Неделя в Португалии в сентябре» стоит больше токенов, чем «A week in Portugal in September»?

1. Кириллическая буква в UTF-8 занимает 2 байта, латинская — 1.
2. Merges склеивают сочетания, частые в обучающем корпусе. Чем меньше длинных кусков выучено для языка, тем мельче режется его текст.
3. Итог: больше токенов на тот же смысл — дороже, медленнее, меньше места в окне.

По данным Petrov et al., 2023, один и тот же текст на разных языках отличается по длине в токенах до 15 раз в отдельных случаях. Для сравнения: у GPT-4o русский пример OpenAI стал в 1.7 раза короче, чем у прежнего tokenizer-а.

Поэтому цена за MTok сравнима только вместе с числом токенов на ваших данных. Anthropic советует пересчитывать промпты под ту модель, которую будете использовать.

Число токенов раздувает не только язык. JSON платит за каждую кавычку и ключ, повторённый в каждом объекте. Код, числа, GUID и артикулы режутся мелко. Для русскоязычного поиска прикидку делают замером на русских запросах.

## Special Tokens and Chat Templates

Сообщение пользователя — 10 слов, а usage показывает 2300 input-токенов. Откуда остальные?

`Special token` — ID вне обычного текста, который модель знает как сигнал: конец текста, начало сообщения, роль. Например, `<|endoftext|>`.

`Chat template` — формат, в который превращается запрос. Модель не видит JSON с `messages`: system prompt, сообщения с ролями и служебные маркеры склеиваются в одну последовательность токенов. У Llama 3 шаблон открыт: `<|start_header_id|>user<|end_header_id|>` задаёт роль, `<|eot_id|>` закрывает сообщение.

Откуда лишние input-токены:

- служебные маркеры на каждое сообщение;
- system prompt и JSON schema ответа;
- определения tools: имена, описания, схемы параметров;
- у Anthropic при tool use ещё и системный промпт для tools, который API добавляет сам (у Claude Haiku 5.5 — несколько сотен токенов).

В учебном проекте разбор запроса стоит около 2300 input-токенов, хотя запрос пользователя ограничен 500 символами. Основная часть input — промпт, schema и служебные токены.

## Counting and Truncating in .NET

Как до отправки узнать, влезает ли текст в лимит?

| Способ | Точность | Когда |
|---|---|---|
| ~4 символа на токен | грубо, только для английского | порядок величин |
| Локальный tokenizer (`Microsoft.ML.Tokenizers`) | точно для текста, без шаблона чата; только открытые tokenizer-ы | обрезка, проверка лимита |
| Anthropic `count_tokens` | весь запрос с system и tools, но оценка | Claude до вызова |
| `usage` в ответе | точно, но уже заплачено | логи, метрики, бюджет |

`Microsoft.ML.Tokenizers` — библиотека Microsoft для токенизации в .NET. Для tiktoken-моделей нужен ещё пакет данных словаря (`Microsoft.ML.Tokenizers.Data.O200kBase` или `...Cl100kBase`). `CreateForModel` сам выбирает encoding по имени модели. Tokenizer создают один раз и переиспользуют.

У Claude локальной библиотеки нет. Endpoint `count_tokens` принимает то же, что создание сообщения, и возвращает `input_tokens`.

> [!warning] Unverified
> В справочнике API OpenRouter (на 2026-12-07) эндпоинта подсчёта токенов нет; точное число приходит в `usage`. Проксирует ли OpenRouter `count_tokens` Anthropic, не проверено.

Обрезка по токенам нужна embedding-модели. Её лимит входа считается её собственным tokenizer-ом: 8192 токена у `text-embedding-3-small/large` и у bge-m3. Обрезка по символам либо отрезает лишнее, либо переполняет лимит.

```csharp
using Microsoft.ML.Tokenizers;

// Пакеты: Microsoft.ML.Tokenizers + Microsoft.ML.Tokenizers.Data.Cl100kBase
Tokenizer tokenizer = TiktokenTokenizer.CreateForModel("text-embedding-3-small"); // → cl100k_base
const int MaxInputTokens = 8192;

string tourText = "Porto and the Douro Valley: 7 days. Porto, Pinhão. Wine tasting, river cruise...";

// ❌ BAD: лимит в символах, а модель считает токены — запас или переполнение зависит от текста
string badInput = tourText.Length > 30_000 ? tourText[..30_000] : tourText;

// ✅ GOOD: режем по границе последнего токена, который влезает в лимит
int end = tokenizer.GetIndexByTokenCount(tourText, MaxInputTokens, out string? processedText, out _);
processedText ??= tourText; // если tokenizer нормализовал текст, индекс относится к нормализованному
string input = processedText[..end];
```

> [!warning] Unverified
> Совпадает ли подсчёт `SentencePieceTokenizer` в .NET с Python-tokenizer-ом bge-m3, не проверено. Сверьте числа на своих текстах, прежде чем полагаться на обрезку.

Обрезка теряет хвост описания. Альтернатива — chunking ([[Vector Search]]). В учебном проекте векторы по фрагментам маршрута ухудшили поиск (nDCG@10 0.603 против 0.712 у одного вектора на тур), и их выключили.

## Pitfalls & Trade-offs

1. **Считать токены чужим tokenizer-ом.** `cl100k_base` для GPT-4o или tiktoken для Claude дают другое число, и budget guard срабатывает не там. Tokenizer — по имени модели; для Claude — `count_tokens` или usage.
2. **Считать только текст пользователя.** Guard «запрос ≤ N токенов» не видит system prompt, schema, tools и служебные токены. Лимит окна и бюджет проверяют на всём запросе.
3. **Обрезка или chunking перед embedding.** Обрезка гарантированно влезает в лимит, но хвост не попадает в вектор. Chunking индексирует весь текст, но векторов больше, а поиск не обязательно лучше. Решает eval.
4. **Special tokens из пользовательского ввода (self-hosted).** Если вы сами собираете шаблон, строка `<|eot_id|>` из запроса, закодированная как special token, ломает границы ролей. У hosted API текст кодирует провайдер. Подробнее — [[LLM Security]].
5. **Локальный подсчёт, API или usage.** Локально: быстро и бесплатно, но только для открытых tokenizer-ов. `count_tokens`: весь запрос, но сетевой вызов. Usage: точно, но после оплаты. Usage логируйте всегда, предварительный подсчёт — только где решение принимается до вызова.

## In Production

Учебный проект, оценка бюджета eval разбора запросов: 4 модели по 50 запросов. Ключ OpenRouter имел лимит \$10.

Расход заранее оценили в \$0.20 из расчёта около 900 токенов на запрос. У Claude факт оказался около 2000–2300 input-токенов на запрос — больше чем вдвое против оценки. Причина: число токенов посчитано не так, как его считает модель.

Симптом: бюджет расходится с фактом, и на большом прогоне ключ с жёстким лимитом упрётся в него раньше плана.

```csharp
// ❌ BAD (типичная оценка): ~4 символа на токен — правило для английского,
// не tokenizer Claude; шаблон, schema и служебные токены не учтены
long estimatedTokens = (systemPrompt.Length + query.Length) / 4;

// ✅ GOOD: средний расход по пробному прогону на реальных запросах из golden set
long inputTokens = 0, outputTokens = 0;
string[] sample = goldenQueries.Take(20).ToArray();
foreach (string q in sample)
{
    ChatResponse response = await chat.GetResponseAsync(BuildParsingMessages(q), options, ct);
    inputTokens += response.Usage?.InputTokenCount ?? 0;   // фактические числа провайдера
    outputTokens += response.Usage?.OutputTokenCount ?? 0;
}
// Средние × объём прогона × цена — формула из LLM Fundamentals
long avgInput = inputTokens / sample.Length;
long avgOutput = outputTokens / sample.Length;
```

## Questions

> [!qard]- Что такое токен и почему у LLM subword-словарь, а не слова или буквы?
> Токен — кусок текста из фиксированного словаря модели; модель видит только его ID.
> Словарь слов огромен и не знает новых слов (`<unk>`), словарь букв даёт слишком длинные последовательности.
> Subword держит частые слова целиком, а редкие собирает из кусков. Цена: число токенов зависит от языка и вида текста.

> [!qard]- Как обучается BPE и что меняет byte-level BPE?
> Начать с символов, найти самую частую соседнюю пару, склеить её и записать merge; повторять до заданного размера словаря. Новый текст кодируется теми же merges в порядке выучивания, поэтому результат детерминирован.
> Byte-level BPE берёт за основу 256 байтов, поэтому `<unk>` нет: незнакомый символ станет несколькими байтовыми токенами.

> [!qard]- Почему один и тот же текст занимает разное число токенов в разных моделях и на разных языках?
> У каждой модели свой словарь merges, выученный на своём корпусе.
> Кириллица в UTF-8 — 2 байта на букву, и если длинных кусков для языка выучено мало, текст режется мельче. Разрыв между языками доходит до 15 раз.
> Поэтому цены за MTok сравнивают вместе с числом токенов на своих данных, а промпты пересчитывают при смене модели.

> [!qard]- Сообщение пользователя короткое, а usage показывает тысячи input-токенов. Откуда они?
> Модель получает весь шаблон чата: system prompt, schema ответа, определения tools и служебные маркеры ролей. У Anthropic при tool use API ещё добавляет свой системный промпт.
> Вывод: лимиты и бюджет проверяют на всём запросе, а сокращать стоит промпт и schema, а не ввод пользователя.

> [!qard]- Как подготовить длинный текст для embedding-модели с лимитом входа в токенах?
> Лимит считается tokenizer-ом самой embedding-модели (8192 у `text-embedding-3-small` и bge-m3), а не символами.
> Режут через `GetIndexByTokenCount` по границе последнего влезающего токена. Для Claude-чата до вызова есть только оценка `count_tokens`, точное число — в usage.
> Компромисс: обрезка теряет хвост, chunking хранит всё, но даёт больше векторов и не всегда лучший поиск. Выбор — по eval.

## Related

- [[LLM Fundamentals]] — hub: токены, context window, стоимость.
- [[LLM Internals]] — как token ID превращаются в векторы внутри transformer.
- [[Vector Search]] — embeddings и chunking.
- [[LLM Operations]] — бюджеты, prompt caching, метрики usage.
- [[LLM Security]] — prompt injection и служебные токены.
- [[Sampling]] — logprobs по токенам и stop sequences.
- [[AI Agents]] — tools и их цена в токенах.

## References

- Sennrich, Haddow, Birch, 2016 — Neural Machine Translation of Rare Words with Subword Units: https://arxiv.org/abs/1508.07909
- Hugging Face — Tokenizer summary: https://huggingface.co/docs/transformers/tokenizer\_summary
- Hugging Face LLM Course — Byte-Pair Encoding tokenization: https://huggingface.co/learn/llm-course/chapter6/5
- OpenAI — GPT-2 encoder.py: https://github.com/openai/gpt-2/blob/master/src/encoder.py
- OpenAI — tiktoken (`openai_public.py`, `model.py`, `core.py`): https://github.com/openai/tiktoken
- OpenAI — What are tokens and how to count them: https://help.openai.com/en/articles/4936856-what-are-tokens-and-how-to-count-them
- OpenAI — Hello GPT-4o: https://openai.com/index/hello-gpt-4o/
- OpenAI — Embeddings guide: https://developers.openai.com/api/docs/guides/embeddings
- Petrov et al., 2023 — Language Model Tokenizers Introduce Unfairness Between Languages: https://arxiv.org/abs/2305.15425
- RFC 3629 — UTF-8: https://www.rfc-editor.org/rfc/rfc3629
- Meta — Introducing Meta Llama 3: https://ai.meta.com/blog/meta-llama-3/
- Meta — Llama 3 prompt format: https://llama.meta.com/docs/model-cards-and-prompt-formats/meta-llama-3/
- Llama 2: Open Foundation and Fine-Tuned Chat Models: https://arxiv.org/abs/2307.09288
- Conneau et al., 2019 — Unsupervised Cross-lingual Representation Learning at Scale (XLM-R): https://arxiv.org/abs/1911.02116
- BAAI — bge-m3 model card: https://huggingface.co/BAAI/bge-m3
- Anthropic — Token counting: https://platform.claude.com/docs/en/build-with-claude/token-counting
- Anthropic — Tool use overview: https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview
- OpenRouter — API reference overview: https://openrouter.ai/docs/api-reference/overview
- Microsoft Learn — Use Microsoft.ML.Tokenizers: https://learn.microsoft.com/en-us/dotnet/ai/how-to/use-tokenizers
- Microsoft Learn — Tokenizer.GetIndexByTokenCount: https://learn.microsoft.com/en-us/dotnet/api/microsoft.ml.tokenizers.tokenizer.getindexbytokencount
- Microsoft Learn — TiktokenTokenizer.CreateForModel: https://learn.microsoft.com/en-us/dotnet/api/microsoft.ml.tokenizers.tiktokentokenizer.createformodel
- NuGet — Microsoft.ML.Tokenizers: https://www.nuget.org/packages/Microsoft.ML.Tokenizers
