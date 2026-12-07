---
publish: true
title: Tokenization
created: 2026-12-07
modified: 2026-12-07T14:44:31.266Z
published: 2026-12-07T14:44:31.266Z
tags:
  - llm
  - tokenization
  - llm-cost
summary: Как BPE строит словарь модели, почему один текст даёт разное число токенов в разных моделях и языках, откуда лишние input-токены и как считать и обрезать текст по токенам в .NET.
status: done
---

> [!summary]
> Tokenizer режет текст на куски фиксированного словаря модели; BPE строит словарь, склеивая частые пары. Поэтому число токенов зависит от модели, языка и формата текста. Основы — в hub [[LLM Fundamentals]].
> Эта заметка — что спрашивают после основ: как BPE строит словарь, почему один текст стоит по-разному в разных моделях и языках, откуда лишние токены в usage и как считать и обрезать текст по токенам в .NET.
> Оценка стоимости и лимит embedding-модели ломаются, если считать не тем tokenizer-ом или не тот текст.

## Subword Tokens and BPE

Почему словарь модели не состоит ни из целых слов, ни из отдельных букв?

- `Vocabulary` — фиксированная таблица «кусок текста → token ID (целое число)». Модель видит только ID.
- `Tokenizer` — код, который режет текст на куски из словаря и переводит их в ID (encode) и обратно (decode).

Словарь целых слов огромен: каждая форма слова — отдельный токен, и матрица embeddings (по вектору на каждый токен словаря) раздувается. Слово, которого нет в словаре, превращается в `<unk>`, и модель его не понимает. Если `Tbilisi` не попал в словарь, модель видит `<unk>` вместо названия города.

Словарь букв знает любое слово, но последовательности становятся намного длиннее. Subword-словарь берёт лучшее из двух: частые слова остаются одним токеном, редкие собираются из кусков.

`BPE` (byte-pair encoding) пришёл в NLP из алгоритма сжатия; для перевода его предложили Sennrich et al., 2016. Обучение словаря идёт так:

1. Pre-tokenizer режет корпус на слова и считает частоту каждого слова.
2. Каждое слово разбивается на символы. Это базовый словарь.
3. Считаются все соседние пары символов внутри слов. Пары через границу слов не считаются.
4. Самая частая пара склеивается в новый символ, и это записывается как `merge rule`.
5. Шаги 3–4 повторяются, пока словарь не дорастёт до заданного размера: базовый словарь плюс число merges. Этот размер выбирают до обучения.

Учебный пример алгоритма, не словарь реальной модели. Корпус из трёх слов про туры:

```text
корпус:   tour ×5, tours ×3, toulouse ×2
старт:    t o u r | t o u r s | t o u l o u s e

merge 1:  o + u  → ou    (5 + 3 + 2×2 = 12 раз)
          t ou r | t ou r s | t ou l ou s e
merge 2:  t + ou → tou   (5 + 3 + 2 = 10 раз)
          tou r | tou r s | tou l ou s e
merge 3:  tou + r → tour (5 + 3 = 8 раз)
          tour | tour s | tou l ou s e

encode("tourist"): t o u r i s t → t ou r i s t → tou r i s t → tour i s t   (i нет в корпусе: в символьном BPE это <unk>, в byte-level — байтовый токен)
```

Новый текст кодируется так: pre-tokenization, разбивка на символы, потом выученные merges применяются в том порядке, в котором их выучили. Эталонный encoder GPT-2 на каждом шаге склеивает пару с наименьшим rank, то есть самый ранний выученный merge. Это не поиск самого длинного куска из словаря. Порядок merges фиксирован, поэтому один текст всегда даёт одни и те же ID.

Следствие, о котором спрашивают: `red`, `Red` и ` red` с пробелом — разный текст для tokenizer-а OpenAI. Одно слово режется по-разному в зависимости от написания, регистра и соседнего текста.

## Byte-Level BPE and Vocabularies

Что делает tokenizer GPT с эмодзи или иероглифом, которого никогда не видел при обучении, и чем `cl100k_base` отличается от `o200k_base`?

`Byte-level BPE` берёт за базовый словарь 256 значений байта, а не символы Unicode. Любой текст в UTF-8 — это байты, поэтому `<unk>` не бывает. В худшем случае незнакомый символ кодируется несколькими байтовыми токенами. Словарь GPT-2: 256 байтовых токенов + 50 000 merges + токен конца текста = 50 257.

До merges текст режет regex — это `pre-tokenization`. В GPT-2 он отделяет слова, числа, пунктуацию и пробелы, и BPE работает внутри каждого куска отдельно, так что merges не склеивают через границу. Пробел перед словом остаётся внутри куска слова. У каждой encoding в tiktoken свой regex и свои special tokens.

Словарь — часть модели. Модель обучена на своих ID, поэтому tokenizer нельзя заменить чужим, а у разных семейств один текст даёт разное число токенов.

| Tokenizer | Модели | Словарь |
|---|---|---|
| `gpt2` / `r50k_base` | GPT-2, `davinci` | 50 257 |
| `cl100k_base` | GPT-4, GPT-3.5 Turbo, `text-embedding-3-small/large`, `text-embedding-ada-002` | не указан в tiktoken |
| `o200k_base` | GPT-4o и `gpt-4o-*`, GPT-4.1, o1, o3, GPT-5 | не указан в tiktoken |
| Llama 3 | Llama 3 | 128K: 100K токенов из tiktoken + 28K для других языков |
| Llama 2 | Llama 2 | BPE в реализации SentencePiece, 32K |
| XLM-RoBERTa | XLM-R, bge-m3 | SentencePiece, 250K |
| Claude | Claude | считают через API, см. раздел про .NET и hub |

Кроме BPE есть ещё два алгоритма. WordPiece — tokenizer моделей семейства BERT. Unigram вероятностный, его используют T5 и Pegasus. SentencePiece — библиотека, которая применяет BPE или Unigram прямо к сырому тексту.

Вывод для поиска: у embedding-модели свой tokenizer. bge-m3 режет текст tokenizer-ом XLM-RoBERTa, а не tokenizer-ом чат-модели. Что даёт большой словарь, видно на Llama: словарь Llama 3 на 128K даёт до 15% меньше токенов, чем 32K у Llama 2.

## Token Counts Across Models and Languages

Почему запрос «Неделя в Португалии в сентябре» стоит больше токенов, чем «A week in Portugal in September», и почему при смене модели тот же промпт стал дороже?

Механизм по шагам:

1. Кириллическая буква в UTF-8 занимает 2 байта, латинская ASCII-буква — 1. Для byte-level BPE это стартовые токены.
2. Merges склеивают сочетания, частые в обучающем корпусе. Чем меньше длинных кусков выучено для языка, тем мельче режется его текст.
3. Итог: больше токенов на тот же смысл, а значит дороже, медленнее и меньше места в окне.

Цифры из источников:

- OpenAI на примерной фразе к запуску GPT-4o: новый tokenizer (`o200k_base`) даёт для русского в 1.7 раза меньше токенов, чем предыдущий tokenizer OpenAI (39 → 23), для английского в 1.1 раза (27 → 24).
- Petrov et al., 2023: один и тот же текст в переводе на разные языки отличается по длине в токенах до 15 раз в отдельных случаях. Разрыв остаётся даже у tokenizer-ов, рассчитанных на много языков.

Тот же текст на другой модели — другой словарь и другое число токенов. Поэтому цена за MTok (миллион токенов) сравнима только вместе с числом токенов на ваших данных. Anthropic прямо советует пересчитывать промпты под ту модель, которую будете использовать.

Число токенов раздувает не только язык. JSON платит за каждую кавычку, скобку и ключ, который повторяется в каждом объекте. Код, числа, GUID и артикулы режутся на мелкие куски. Для русскоязычного поиска прикидку делают замером на русских запросах, а не умножением английской цифры на коэффициент из головы.

## Special Tokens and Chat Templates

Сообщение пользователя — 10 слов, а usage показывает 2300 input-токенов. Откуда остальные?

`Special token` — ID вне обычного текста, который модель при обучении видела как сигнал: конец текста, начало и конец сообщения, роль. Например, `<|endoftext|>` — это ID 100257 в `cl100k_base` и 199999 в `o200k_base`.

`Chat template` — формат, в который превращается запрос. Модель не видит JSON с `messages`: system prompt, сообщения с ролями и служебные маркеры склеиваются в одну последовательность токенов. У Llama 3 шаблон открыт: `<|begin_of_text|>` начинает последовательность, `<|start_header_id|>user<|end_header_id|>` задаёт роль (system, user или assistant), `<|eot_id|>` закрывает сообщение.

Откуда лишние input-токены:

- служебные маркеры на каждое сообщение;
- system prompt и JSON schema ответа;
- определения tools: имена, описания и схемы параметров;
- у Anthropic при tool use ещё и системный промпт для tools, который API добавляет сам: для Claude Haiku 5.5 это 286 токенов при `tool_choice` auto/none и 406 при any/tool.

В учебном проекте (AI-поиск по небольшому каталогу экскурсионных туров на .NET, Microsoft.Extensions.AI и pgvector) свежий разбор запроса стоит около 2300 input- и 230 output-токенов на Claude Haiku 5.5. Запрос пользователя ограничен 500 символами. Значит, большая часть input — промпт, schema и служебные токены, а не текст пользователя.

## Counting and Truncating Tokens in .NET

Как до отправки узнать, влезает ли промпт в лимит и сколько он стоит, если модель — Claude за OpenRouter, а embedding-модель — bge-m3?

| Способ | Точность | Цена | Когда |
|---|---|---|---|
| ~4 символа на токен (hub) | грубо, правило дано для английского | бесплатно | порядок величин |
| Локальный tokenizer модели (`Microsoft.ML.Tokenizers`) | точно для текста у моделей с открытым tokenizer, без шаблона чата | бесплатно, без сети | обрезка, проверка лимита до вызова |
| Anthropic `POST /v1/messages/count_tokens` | весь запрос с system и tools, но это оценка | бесплатно, свой лимит запросов в минуту | Claude до вызова |
| `usage` в ответе | OpenRouter считает родным tokenizer-ом модели и по этим числам списывает кредиты | уже заплачено | логи, метрики, бюджет |

`Microsoft.ML.Tokenizers` — библиотека Microsoft для токенизации в .NET; последняя стабильная версия на 2026-12-07 — 3.0.0. Для tiktoken-моделей нужен ещё пакет с данными словаря: `Microsoft.ML.Tokenizers.Data.O200kBase` или `Microsoft.ML.Tokenizers.Data.Cl100kBase`. Без него библиотека бросает исключение с просьбой подключить пакет. `CreateForModel` сам выбирает encoding по имени модели: `gpt-4o` → `o200k_base`, `text-embedding-3-small` → `cl100k_base`.

```csharp
using Microsoft.ML.Tokenizers;

// Пакеты: Microsoft.ML.Tokenizers + Microsoft.ML.Tokenizers.Data.O200kBase
Tokenizer tokenizer = TiktokenTokenizer.CreateForModel("gpt-4o"); // gpt-4o → o200k_base

string query = "A week in Portugal in September";
// o200k_base: точно для текста у OpenAI-модели, для Claude — только оценка;
// служебные токены шаблона чата сюда не входят
int count = tokenizer.CountTokens(query);
```

`CountTokens` возвращает `int` — сколько ID получится при encode. Рядом лежат `EncodeToIds` и `Decode`. Microsoft советует создать tokenizer один раз и переиспользовать во всём приложении, ради производительности. Для open-weight моделей есть другие классы: `LlamaTokenizer`, `BertTokenizer`, `SentencePieceTokenizer`, `WordPieceTokenizer`.

Для Claude Anthropic даёт `count_tokens` endpoint; локальной библиотеки в документации нет. Endpoint принимает то же, что создание сообщения (system, tools, картинки, PDF), и возвращает `input_tokens`. Считает он tokenizer-ом той модели, которую передали в `model`. Лимиты у него отдельные от создания сообщений, и prompt caching он не учитывает.

> [!warning] Unverified
> В справочнике API OpenRouter (на 2026-12-07) эндпоинта подсчёта токенов нет; точное число приходит в `usage` ответа. Проксирует ли OpenRouter `count_tokens` Anthropic, не проверено. Для учебного проекта это значит: точное число токенов Claude есть только после вызова.

Обрезка по токенам нужна embedding-модели. Её лимит входа считается в токенах её собственного tokenizer-а: 8192 и у `text-embedding-3-small/large`, и у bge-m3. Обрезка по символам либо отрезает лишнее, либо переполняет лимит. Поведение при переполнении зависит от провайдера и не описано в документации OpenRouter — проверяйте или режьте сами.

`GetIndexByTokenCount` возвращает индекс сразу после последнего символа, который влезает в N токенов: 0, если не влезает ничего, и длину текста, если влезает всё. Если tokenizer нормализует текст, индекс относится к нормализованному тексту из out-параметра. Пример для `text-embedding-3-small`, у которой tokenizer открыт:

```csharp
using Microsoft.ML.Tokenizers;

// Пакеты: Microsoft.ML.Tokenizers + Microsoft.ML.Tokenizers.Data.Cl100kBase
Tokenizer tokenizer = TiktokenTokenizer.CreateForModel("text-embedding-3-small"); // → cl100k_base
const int MaxInputTokens = 8192;

// Текст тура для embedding: название, города, highlights, описание
string tourText = "Porto and the Douro Valley: 7 days. Porto, Pinhão. Wine tasting, river cruise...";

// ❌ BAD: лимит в символах, а модель считает токены — запас или переполнение зависит от текста
string badInput = tourText.Length > 30_000 ? tourText[..30_000] : tourText;

// ✅ GOOD: режем по границе последнего токена, который влезает в лимит самой embedding-модели
int end = tokenizer.GetIndexByTokenCount(tourText, MaxInputTokens, out string? processedText, out _);
processedText ??= tourText; // без нормализации индекс относится к исходному тексту
string input = processedText[..end];
```

> [!warning] Unverified
> `SentencePieceTokenizer.Create` принимает SentencePiece-модель BPE или Unigram, а в репозитории bge-m3 лежит `sentencepiece.bpe.model`. Совпадает ли подсчёт в .NET с Python-tokenizer XLM-RoBERTa (служебные токены, сдвиг ID), не проверено. Для bge-m3 сверьте числа на своих текстах, прежде чем полагаться на обрезку.

Обрезка теряет хвост описания. Альтернатива — chunking, см. [[Embeddings and Vector Search]]. В учебном проекте один вектор на тур, а векторы по фрагментам маршрута измерили и выключили: nDCG@10 (качество порядка первых 10 результатов, 1.0 — идеал) 0.603 против 0.712 у одного вектора.

## Pitfalls & Trade-offs

1. **Считать токены чужим tokenizer-ом.** `cl100k_base` для GPT-4o или tiktoken для Claude дают другое число, и budget guard срабатывает не там. Правило: tokenizer по имени модели через `CreateForModel`, для Claude — `count_tokens` или usage.
2. **Считать только текст пользователя.** Guard «запрос ≤ N токенов» не видит system prompt, schema, tools и служебные токены. В учебном проекте запрос до 500 символов, а input около 2300 токенов. Лимит окна и бюджет проверяют на всём запросе.
3. **Обрезка перед embedding: по токенам или chunking.** Обрезка по токенам гарантированно влезает в лимит, но хвост описания не попадает в вектор. Chunking кладёт в индекс весь текст, но векторов больше, а поиск не обязательно лучше: в учебном проекте фрагменты его ухудшили. Решает eval.
4. **Special tokens из пользовательского ввода (self-hosted).** Если вы сами собираете шаблон и кодируете его, строка `<|eot_id|>` или `<|endoftext|>` из запроса, закодированная как special token, ломает границы сообщений и ролей. tiktoken по умолчанию на такой строке бросает ошибку; `TiktokenTokenizer` из Microsoft.ML.Tokenizers кодирует её в один special ID (по исходникам библиотеки). У hosted API текст кодирует провайдер. Шире — [[LLM Security]].
5. **Локальный подсчёт, API или usage.** Локально: быстро, бесплатно и без сети, но только для открытых tokenizer-ов и без шаблона. `count_tokens`: весь запрос для Claude, но это сетевой вызов с отдельным лимитом и всё равно оценка. Usage: точно, но после оплаты. Практика: usage всегда в лог и метрики; предварительный подсчёт — только там, где решение принимается до вызова (обрезка истории, отказ слишком длинному запросу).

## In Production

Учебный проект, оценка стоимости eval разбора запросов: 4 модели, по 50 запросов на модель. Ключ OpenRouter имел лимит \$10.

Расход заранее оценили в $0.20 из расчёта около 900 токенов на запрос. У Claude факт оказался около 2000 токенов на запрос, в 2.2 раза больше. В деньгах разрыв меньше ($0.25 за все пробные прогоны по данным OpenRouter), потому что недооценка касалась модели Claude, а не всех четырёх. Как считали 900, в журнале проекта не записано.

Симптом: бюджет расходится с фактом, и при масштабе прогона ключ с жёстким лимитом упрётся в него раньше плана. Причина по записи в журнале: число токенов посчитано не так, как его считает модель.

```csharp
// Внутри метода оценки бюджета прогона.

// ❌ BAD (типичная оценка, а не код проекта): ~4 символа на токен — правило OpenAI для английского,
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
// Средние → формула стоимости из LLM Fundamentals → × объём прогона
long avgInput = inputTokens / sample.Length;
long avgOutput = outputTokens / sample.Length;
```

## Questions

> [!qard]- Что такое токен и почему у LLM subword-словарь, а не слова или буквы?
> Токен — кусок текста из фиксированного словаря модели; модель видит только его ID.
> Словарь слов огромен и не знает новых слов (`<unk>`), словарь букв даёт слишком длинные последовательности.
> Subword держит частые слова целиком, а редкие собирает из кусков. Цена: число токенов зависит от языка и вида текста.

> [!qard]- Как обучается BPE и как он потом кодирует новый текст? Что меняет byte-level BPE?
> Обучение: начать с символов, найти самую частую соседнюю пару, склеить её и записать merge; повторять до заданного размера словаря.
> Кодирование: разбить на символы и применять merges в порядке их выучивания (по rank), поэтому результат детерминирован.
> Byte-level BPE берёт за основу 256 байтов, поэтому `<unk>` нет: незнакомый символ станет несколькими байтовыми токенами. Перед merges regex режет текст на слова, числа и пунктуацию.

> [!qard]- Почему один и тот же текст занимает разное число токенов в разных моделях и на разных языках?
> У каждой модели свой словарь merges, и выучен он на частых сочетаниях своего корпуса.
> Кириллица в UTF-8 занимает 2 байта на букву, и если длинных кусков для языка выучено мало, текст режется мельче. По данным Petrov et al., разрыв между языками доходит до 15 раз; у GPT-4o русский пример стал в 1.7 раза короче, чем у прежнего tokenizer-а.
> Поэтому цены за MTok сравнивают только вместе с числом токенов на своих данных, а промпты пересчитывают при смене модели.

> [!qard]- Сообщение пользователя короткое, а usage показывает тысячи input-токенов. Откуда они?
> Модель получает не текст пользователя, а весь шаблон чата: system prompt, schema ответа, определения tools и служебные маркеры ролей.
> У Anthropic при tool use API ещё сам добавляет системный промпт для tools: у Haiku 5.5 это 286 или 406 токенов.
> Вывод: лимиты и бюджет проверяют на всём запросе, а сокращать стоит промпт и schema, а не ввод пользователя.

> [!qard]- Как посчитать токены в .NET для OpenAI-модели и для Claude, и когда достаточно оценки?
> Для OpenAI — `Microsoft.ML.Tokenizers`: `TiktokenTokenizer.CreateForModel` плюс пакет данных словаря, затем `CountTokens`. Это точно для текста, но без шаблона чата.
> Для Claude — Anthropic `count_tokens`: весь запрос, бесплатно, но это оценка и сетевой вызов. Факт, по которому платим, приходит в usage.
> Оценки хватает для порядка величин; решения до вызова (обрезка, отказ) требуют tokenizer или `count_tokens`, бюджет сверяют по usage.

> [!qard]- Как подготовить длинный текст для embedding-модели с лимитом входа в токенах?
> Лимит считается tokenizer-ом самой embedding-модели (8192 у `text-embedding-3-small` и у bge-m3), а не символами.
> Режут через `GetIndexByTokenCount` по границе последнего влезающего токена, учитывая нормализованный текст.
> Компромисс: обрезка теряет хвост, chunking хранит всё, но даёт больше векторов и не всегда лучший поиск. Выбор делают по eval.

## Related

- [[LLM Fundamentals]] — hub: токены, context window, стоимость.
- [[How LLMs Work]] — как token ID превращаются в векторы внутри transformer.
- [[Embeddings and Vector Search]] — embeddings и chunking.
- [[LLM in Production]] — бюджеты, prompt caching, метрики usage.
- [[LLM Security]] — prompt injection и служебные токены.
- [[Sampling Parameters]] — logprobs по токенам и stop sequences.
- [[AI Agents and Tool Calling]] — tools и их цена в токенах.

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
- The Llama 3 Herd of Models: https://arxiv.org/abs/2407.21783
- Llama 2: Open Foundation and Fine-Tuned Chat Models: https://arxiv.org/abs/2307.09288
- Meta — Llama 3 prompt format: https://llama.meta.com/docs/model-cards-and-prompt-formats/meta-llama-3/
- Conneau et al., 2019 — Unsupervised Cross-lingual Representation Learning at Scale (XLM-R): https://arxiv.org/abs/1911.02116
- BAAI — bge-m3 model card: https://huggingface.co/BAAI/bge-m3
- Anthropic — Token counting: https://platform.claude.com/docs/en/build-with-claude/token-counting
- Anthropic — Tool use overview: https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview
- OpenRouter — API reference overview: https://openrouter.ai/docs/api-reference/overview
- OpenRouter — Create embeddings: https://openrouter.ai/docs/api-reference/embeddings/create-embeddings
- Microsoft Learn — Use Microsoft.ML.Tokenizers: https://learn.microsoft.com/en-us/dotnet/ai/how-to/use-tokenizers
- Microsoft Learn — Tokenizer.GetIndexByTokenCount: https://learn.microsoft.com/en-us/dotnet/api/microsoft.ml.tokenizers.tokenizer.getindexbytokencount
- Microsoft Learn — TiktokenTokenizer.CreateForModel: https://learn.microsoft.com/en-us/dotnet/api/microsoft.ml.tokenizers.tiktokentokenizer.createformodel
- NuGet — Microsoft.ML.Tokenizers: https://www.nuget.org/packages/Microsoft.ML.Tokenizers
