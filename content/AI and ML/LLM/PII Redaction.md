---
publish: true
title: PII Redaction
created: 2026-12-07
modified: 2026-12-07T14:44:31.043Z
published: 2026-12-07T14:44:31.043Z
tags:
  - llm
  - pii
  - data-privacy
  - ai-security
summary: Как детекторы PII находят и пропускают данные, Presidio из .NET, обратимые токены вместо имён, redaction в логах .NET и термины GDPR, которые инженер должен называть точно.
status: done
---

> [!summary]
> Базу (что такое PII, минимизация, блокировка против плейсхолдеров, middleware) даёт [[LLM Security]]. Здесь: как детекторы ошибаются, Presidio из .NET, обратимые токены, redaction в логах и термины GDPR.
> Ни один детектор не находит всё, поэтому senior проектирует redaction как снижение риска, а не как гарантию.

## Detection Techniques

Regex на номер карты уже стоит. Почему он пропускает имя клиента и при этом прячет номер заказа?

Regex видит только форму текста: 16 цифр подряд. У имени формы нет. А номер заказа из 16 цифр выглядит в точности как карта. Поэтому детекторы собирают из трёх техник, от дешёвой к дорогой:

- **Pattern + validation.** Regex находит кандидата, затем checksum отсеивает случайные числа: Luhn для карт, mod-97 для IBAN. Встроенный card recognizer в Presidio так и работает: regex с базовым score 0.3, потом проверка Luhn.
- **Context words.** Слово рядом с находкой («card», «паспорт», «тел.») повышает её score. В Presidio это по умолчанию делает `CompositeContextAwareEnhancer`.- **NER.** `Named entity recognition` — модель, которая размечает отрезки текста как PERSON, LOCATION, ORGANIZATION. Только так находятся имена и адреса.

Каждая находка — это span (`start`, `end`), тип сущности и `score`. Порог (threshold) превращает score в решение: ниже порога находка отбрасывается. Низкий порог ловит больше PII, но прячет и полезный текст.

Пример на всю заметку — чат бронирования туров. Клиент пишет: «Меня зовут Анна Смирнова, карта 4111 1111 1111 1111, заказ 1234567812345678». Здесь имя, карта и номер заказа, который не PII. Regex Presidio совпадает с обоими числами, и номер заказа отсекает только Luhn. Luhn работает так: справа налево удваиваем каждую вторую цифру, из результата больше 9 вычитаем 9, всё складываем. Номер валиден, если сумма делится на 10. У карты из примера сумма 30, у номера заказа 68.

```csharp
using System.Text.RegularExpressions;
public static partial class CardNumberDetector
{
    [GeneratedRegex(@"\b(?:\d[ -]?){12,18}\d\b")] // 13–19 цифр, допускаем пробелы и дефисы
    private static partial Regex CardCandidate();
    public static IEnumerable<string> FindCards(string text) =>
        CardCandidate().Matches(text)
            .Select(m => new string(m.Value.Where(char.IsDigit).ToArray()))
            .Where(PassesLuhn); // номер заказа: 16 цифр, но Luhn не сходится, поэтому отброшен
    private static bool PassesLuhn(string digits)
    {
        int sum = 0;
        for (int i = digits.Length - 1, pos = 0; i >= 0; i--, pos++)
        {
            int d = digits[i] - '0';
            if (pos % 2 == 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2; // каждая вторая цифра справа удваивается
            sum += d;
        }
        return sum % 10 == 0;
    }
}
```

Имя «Анна Смирнова» этот код не найдёт: для него нужен NER. А NER хорошо работает только на том языке и домене, на которых модель обучали. Из коробки Presidio поддерживает только английский. Для русского текста нужны своя модель и свои recognizers.

## Presidio and Managed Detectors

Presidio написан на Python. Как подключить его к .NET-сервису, и когда проще взять облачный detector?

У Presidio две части. **Analyzer** (`AnalyzerEngine`) прогоняет recognizers и NLP-движок и возвращает находки. NLP-движок по умолчанию — spaCy с английской моделью `en_core_web_lg`. Новый язык требует NLP-движка с моделью этого языка (spaCy, Stanza или transformers) и recognizers под этот язык. **Anonymizer** применяет к каждому типу сущности свой operator: заменить, вырезать, замаскировать.

Из .NET Presidio вызывают по HTTP. Официальные образы — `ghcr.io/data-privacy-stack/presidio-analyzer` и `presidio-anonymizer`; старые `mcr.microsoft.com/presidio-*` больше не обновляются. Маршруты: `POST /analyze` у analyzer и `POST /anonymize` у anonymizer.

```csharp
using System.Net.Http.Json;
// Контейнер: docker run -d -p 5002:3000 ghcr.io/data-privacy-stack/presidio-analyzer:<тег релиза>
var http = new HttpClient { BaseAddress = new Uri("http://localhost:5002") };
string text = "My name is Anna Smirnova, card 4111 1111 1111 1111";
using HttpResponseMessage response = await http.PostAsJsonAsync(
    "/analyze", new { text, language = "en", score_threshold = 0.5 }); // .NET шлёт только HTTP, модель живёт в контейнере
response.EnsureSuccessStatusCode();
string findingsJson = await response.Content.ReadAsStringAsync(); // массив находок: тип, span, score
```

Сервер читает из тела `text`, `language`, `score_threshold`, а также `entities` и `allow_list`. Документированной схемы ответа нет, поэтому разбор ответа сверяйте с исходниками своей версии. Цена варианта — лишний сетевой hop и ещё один сервис в эксплуатации. Зато текст не покидает вашу сеть.

Облачный вариант — Azure AI Language PII detection. Метод `TextAnalyticsClient.RecognizePiiEntitiesAsync` из пакета `Azure.AI.TextAnalytics` возвращает `PiiEntityCollection`. Это сама коллекция сущностей со score плюс свойство `RedactedText` с уже вычищенным текстом. Русский язык есть в Text PII, но не в Conversation PII. Модель держать не нужно, но текст уходит ещё одному обработчику данных. Ему нужны тот же договор (DPA) и та же проверка региона, что и LLM-провайдеру.

Качество детектора мерят на своём размеченном наборе, отдельно по каждому типу сущности. Первым смотрят **recall** — долю настоящих PII, которые детектор нашёл: пропуск — это утечка. Затем **precision** — долю находок, которые действительно PII: ложная находка портит ответ модели. Как считать метрики, разобрано в [[LLM Evaluation]]. Гарантии найти всё не даёт ни один детектор, включая Presidio, поэтому redaction не заменяет минимизацию данных и условия провайдера.

## Redaction vs Pseudonymization

Модель должна написать клиенту письмо по имени, но имя нельзя отправлять провайдеру. Как?

| Operator | Что видит модель | Можно вернуть значение? |
|---|---|---|
| `redact` | ничего: значение вырезано | нет |
| `replace` | `<PERSON>` для всех имён подряд | нет |
| `mask` | символы заменены на `*` | нет |
| `hash` | SHA-256 или SHA-512 | нет |
| `encrypt` | шифротекст | да, `decrypt` тем же ключом |
| карта токенов (свой код) | `<PERSON_1>`, `<PERSON_2>` | да, по карте в памяти |

Первые пять строк — встроенные operators Presidio. У `hash` есть ловушка: без заданной соли Presidio генерирует случайную соль на каждую сущность, и одно и то же имя даёт разные хеши. Одинаковый выход будет только с фиксированной солью.

Два термина часто путают. `Anonymization` — связь с человеком нельзя восстановить средствами, которые разумно могут быть использованы (Recital 26). `Pseudonymization` — восстановить можно, но только с дополнительной информацией, которая хранится отдельно и защищена. По GDPR псевдонимизированные данные остаются персональными.

Письмо по имени решает обратимая псевдонимизация через карту токенов. Это наш дизайн, а не функция Presidio:

1. Перед вызовом каждое найденное значение заменяется на нумерованный токен: «Анна Смирнова» → `<PERSON_1>`. То же значение получает тот же токен, поэтому модель различает двух людей.
2. Карта «токен → значение» живёт в памяти только на время этого запроса.
3. Провайдер получает промпт с токенами и отвечает тоже токенами.
4. Код подставляет значения обратно в ответ.

```csharp
public sealed class PiiTokenMap // живёт один запрос: создали перед вызовом модели, выбросили после ответа; не логировать
{
    private readonly Dictionary<string, string> _tokenByValue = new();
    private readonly Dictionary<string, string> _valueByToken = new();
    public string Tokenize(string value, string type)
    {
        if (_tokenByValue.TryGetValue(value, out string? existing))
            return existing; // та же «Анна Смирнова» во втором сообщении — тот же <PERSON_1>
        int number = _valueByToken.Keys.Count(t => t.StartsWith($"<{type}_")) + 1;
        string token = $"<{type}_{number}>";
        _tokenByValue[value] = token;
        _valueByToken[token] = value;
        return token;
    }
    public string Restore(string answer)
    {
        foreach ((string token, string original) in _valueByToken)
            answer = answer.Replace(token, original); // провайдер ни разу не видел имени
        return answer;
    }
}
```

Этот код живёт внутри middleware на `DelegatingChatClient` из [[LLM Security]]: на входе `Tokenize`, на выходе `Restore` для текста каждого сообщения в `ChatResponse.Messages`. Свойство `ChatResponse.Text` только склеивает эти тексты и доступно лишь для чтения, поэтому подменить ответ через него нельзя.

Саму карту нельзя логировать и держать дольше запроса: в ней та самая связка «токен → имя», которую прятали.

Два соображения по дизайну (наши, не из источников). Русские падежные формы («Анна Смирнова» и «Анне Смирновой») для карты разные строки: получится два токена, а `Restore` вернёт имя без нужного падежа. И `Restore` чинит только текст: если модель вызовет tool с `<PERSON_1>`, токен придёт в аргументы `FunctionCallContent`, поэтому заранее решите, получают ли tools реальные значения.

## Redaction in Logs

Провайдер получил чистый промпт. Где ещё лежит телефон клиента?

Каждый hop — ещё одна копия, полный список есть в [[LLM Security]]. Здесь речь о логах вашего приложения; содержимое GenAI-трейсов разобрано в [[LLM Observability]]. Типичная утечка — `logger.LogInformation("Booking created for {Phone}", phone)`. Маскировать вручную в каждом вызове ненадёжно: одно место забудут.

В .NET задачу решает пакет `Microsoft.Extensions.Compliance.Redaction` вместе с `Microsoft.Extensions.Telemetry`:

1. **Классификация.** Вы объявляете `DataClassification` (таксономия + значение) и атрибут-наследник `DataClassificationAttribute`. Атрибут ставят на параметр, свойство или поле.
2. **Redactor на классификацию.** `AddRedaction` связывает классификацию с redactor.
3. **Включение в логах.** `EnableRedaction()` в `AddLogging` расширяет pipeline логирования: классифицированные значения проходят через redactor перед записью.
4. **Метод `[LoggerMessage]`.** Атрибут стоит на параметре такого метода. Метод должен быть `partial` и возвращать `void`.

Встроенных redactors два. `ErasingRedactor` заменяет значение пустой строкой. Он же fallback: классифицированное значение без настроенного redactor просто стирается. `HmacRedactor` кодирует значение через HMAC SHA-256. Концептуальная страница Learn (2025) ещё называет его experimental (`EXTEXP0002`), но в текущих исходниках атрибута `[Experimental]` нет; в старых версиях пакета предупреждение подавляют.

Почему не простой SHA-256? Номеров телефонов мало, и посчитать хеш каждого дёшево. Значит, простой хеш телефона обращается перебором (это наш вывод; Presidio по той же причине по умолчанию солит хеш). HMAC — хеш с секретным ключом. Без ключа перебор не работает, а одно значение с одним ключом даёт один и тот же выход. Поэтому строки лога одного клиента можно связать между собой, не видя номера.

Цена HMAC — управление ключом. `Key` — base64 не короче 44 символов, свой для каждого крупного deployment, секретный и регулярно ротируемый. `KeyId` дописывается к каждому значению, и значения с разными `KeyId` связать нельзя. Значит, ротация ключа рвёт связь со старыми логами.

```csharp
using Microsoft.Extensions.Compliance.Classification;
using Microsoft.Extensions.Logging;
public static class BookingTaxonomy
{
    public static DataClassification CustomerContact => new("BookingTaxonomy", nameof(CustomerContact));
}
// Атрибутом может быть только класс, поэтому классификацию оборачиваем в наследника DataClassificationAttribute
public sealed class CustomerPhoneAttribute() : DataClassificationAttribute(BookingTaxonomy.CustomerContact);
public static partial class BookingLog
{
    // ❌ BAD: logger.LogInformation("Booking created for {Phone}", phone); — у аргумента нет классификации, EnableRedaction его не тронет
    // ✅ GOOD: классификация на параметре, значение подменит redactor
    [LoggerMessage(EventId = 1, Level = LogLevel.Information, Message = "Booking created for {Phone}")]
    public static partial void BookingCreated(this ILogger logger, [CustomerPhone] string phone);
}
```

```csharp
// Program.cs: секция конфигурации содержит Key и KeyId из хранилища секретов
builder.Services.AddLogging(logging => logging.EnableRedaction());
builder.Services.AddRedaction(redaction => redaction.SetHmacRedactor(
    builder.Configuration.GetSection("Redaction:Hmac"), new DataClassificationSet(BookingTaxonomy.CustomerContact)));
```

## GDPR Basics for Engineers

Клиент попросил удалить его данные. Где в LLM-системе они лежат, и что из этого вы обязаны удалить?

> [!note]
> Это ориентир для инженера, а не юридическая консультация. Формулировки статей пересказаны; решения принимают вместе с юристом и DPO.

**Personal data** в GDPR шире американского «PII». Это любая информация об идентифицированном или идентифицируемом человеке. Узнать его можно прямо или косвенно: по имени, номеру документа, геолокации, онлайн-идентификатору (Art. 4(1)).

**Pseudonymisation** (Art. 4(5)) — данные нельзя связать с человеком без дополнительной информации, которая хранится отдельно. Recital 26 говорит прямо: такие данные остаются информацией об идентифицируемом человеке, и только анонимные данные выпадают из-под GDPR. Поэтому «мы хешируем email» не выводит набор данных из-под закона. Подробный разбор — EDPB Guidelines 01/2025 on Pseudonymisation, версия для публичной консультации 2025 года.

Принципы, которые инженер встречает в коде:

- **Storage limitation** (Art. 5(1)(e)) — в виде, позволяющем узнать человека, данные хранят не дольше нужного. На практике это TTL для логов, кэша и истории чата.
- **Lawful basis** (Art. 6) — обработка законна, только если есть хотя бы одно основание: согласие, договор, юридическая обязанность и другие.

**Right to erasure** (Art. 17) действует не всегда. Удаления можно требовать только по одному из перечисленных в статье оснований, и у права есть исключения. Если основание есть, в LLM-фиче данные клиента лежат в основной БД и истории чата, в логах и трейсах, в кэше ответов ([[Semantic Caching]]), в векторном индексе (embeddings из текста пользователя), в eval-наборах из реальных диалогов и у обработчиков: LLM-провайдера и облачного детектора. Псевдонимизация с отдельным ключом здесь помогает: если удалить ключ или таблицу соответствий, токен в логах больше не связан с человеком. Остальные поля всё равно нужно проверить, человека могут выдать и они (это наш вывод, не норма закона).

**Processors и transfers.** LLM-провайдер и облачный детектор, как правило, processors. Использовать можно только тех, кто даёт достаточные гарантии защиты, а обработка идёт по договору (Art. 28). Передача данных за пределы ЕЭЗ требует правового механизма из Chapter V (Arts. 44–50): решения об адекватности, надлежащих гарантий или других.

## Pitfalls & Trade-offs

1. **Fail-open детектор.** Контейнер Presidio упал, код ловит исключение и отправляет сырой текст. Fail-open сохраняет фичу работающей, но утечка идёт молча. Fail-closed не пропускает ни одного значения, но чат лежит вместе с детектором. Решите это явно и поставьте alert на ошибки детектора.
2. **Чистят только сообщение пользователя.** PII приходит и через результаты tools, документы RAG и историю разговора. Ответ модели тоже может её содержать. Проверяйте каждый канал, который уходит провайдеру, и ответ, если его сохраняют или логируют.
3. **Over-redaction.** NER пометил город из названия тура как LOCATION, и тур пропал из запроса к поиску. Помогают allow-list терминов каталога (у `/analyze` есть поле `allow_list`) и свой порог на каждый тип. Строгий порог даёт меньше утечек, но ответы хуже.
4. **Token drift.** Модель пишет «Person 1» или `<PERSON_3>`, или streaming режет токен между кусками `ChatResponseUpdate` на `<PERS` и `ON_1>`. Помогают строгий формат токена в system prompt, буфер в streaming до закрывающей `>` и проверка, что каждый токен ответа есть в карте.
5. **Язык не тот.** Английская NER-модель на русском чате находит мало имён, и никакой ошибки при этом нет. Мерьте recall отдельно для каждого языка до запуска.

## In Production

Типичная ошибка, не код проекта. Ассистент поддержки туров заменяет имена и телефоны токенами, и провайдер видит только `<PERSON_1>` и `<PHONE_1>`. Через месяц privacy review находит телефоны клиентов в хранилище логов.

Причина — порядок в `ChatClientBuilder`. `Build` применяет фабрики в обратном порядке, поэтому первый `Use(...)` становится самым внешним клиентом. Свой middleware аудита промптов зарегистрировали первым: он оказался снаружи токенизатора и записал промпт до замены.

```csharp
// ❌ BAD: аудит снаружи — пишет в лог сырой промпт с именами и телефонами
IChatClient leakyClient = new ChatClientBuilder(providerClient)
    .Use(inner => new PromptAuditChatClient(inner, auditStore)) // свой DelegatingChatClient: пишет промпт в аудит
    .Use(inner => new PiiTokenizingChatClient(inner))           // PiiTokenMap: Tokenize на входе, Restore на выходе
    .Build();
// ✅ GOOD: токенизатор самый внешний — все внутренние клиенты видят только токены
IChatClient chatClient = new ChatClientBuilder(providerClient)
    .Use(inner => new PiiTokenizingChatClient(inner))
    .Use(inner => new PromptAuditChatClient(inner, auditStore))
    .Build();
```

Встроенный `LoggingChatClient` здесь ни при чём: содержимое сообщений он пишет только на уровне Trace, который в production включать нельзя. Правило выводится из порядка: всё, что пишет данные, должно стоять внутри redaction.

## Questions

> [!qard]- Как найти PII в свободном тексте: regex, NER или оба?
> Оба. Regex с checksum (Luhn для карт, mod-97 для IBAN) дёшево ловит структурные данные, а checksum отсекает номер заказа той же длины. Имена и адреса формы не имеют, их находит только NER.
> Каждая находка — span, тип и score; context words поднимают score, порог превращает его в решение. Качество мерят на своём наборе: сначала recall по типам (пропуск — утечка), потом precision. Всё не находит никто, поэтому сначала минимизация данных.

> [!qard]- Чем redaction отличается от pseudonymization и anonymization? Захешированный email — это ещё персональные данные?
> Redaction убирает или заменяет значение без возврата. Pseudonymization позволяет вернуть его только с отдельно хранимой информацией (Art. 4(5)). Anonymization не обратима ни для кого.
> Хешированный email — да, персональные данные: по Recital 26 псевдонимизированные данные остаются информацией об идентифицируемом человеке. Простой хеш к тому же обращается перебором. Для логов берут HMAC с секретным ключом: без ключа перебор не работает, а записи одного клиента связываются. Цена — управление ключом и разрыв связи при ротации.

> [!qard]- Как дать LLM обратиться к клиенту по имени, не отправляя имя провайдеру?
> Перед вызовом заменить имя на токен `<PERSON_1>`, держать карту «токен → значение» в памяти на один запрос, после ответа подставить значения обратно. Одно значение — один токен, так модель различает людей.
> Ломается это на token drift (модель пишет «Person 1»), на streaming (токен режется между кусками, нужен буфер) и на логах (карту не пишут в лог никогда). Middleware с картой должен быть самым внешним в `ChatClientBuilder`, иначе внешние клиенты видят сырой текст.

> [!qard]- Как не допустить PII в логах .NET-сервиса?
> Не маскировать вручную, а классифицировать: атрибут-наследник `DataClassificationAttribute` на параметре метода `[LoggerMessage]`, `AddRedaction` с redactor на классификацию, `EnableRedaction()` в логировании.
> `ErasingRedactor` стирает значение и служит fallback. `HmacRedactor` даёт стабильный псевдоним для корреляции; ключ секретный, ротация рвёт связь со старыми логами. Отдельно проверить порядок в pipeline `IChatClient`: клиент, который пишет промпт, должен стоять внутри redaction.

> [!qard]- Пользователь требует удалить свои данные. Что это значит для LLM-фичи?
> Art. 17 действует по перечисленным основаниям и с исключениями, это решают с юристом. Если удалять нужно, данные лежат в БД и истории чата, логах и трейсах, кэше ответов, векторном индексе, eval-наборах и у processors.
> Поэтому TTL под storage limitation закладывают заранее, а не в день запроса. Псевдонимизация с отдельным ключом помогает: удалили ключ — токены больше не связаны с человеком, но остальные поля надо проверить на идентифицируемость.

## Related

- [[LLM Security]] — хаб: PII, минимизация, блокировка против плейсхолдеров, middleware, хранение у провайдеров.
- [[Prompt Injection]] — соседняя угроза для того же pipeline.
- [[LLM Observability]] — содержимое промптов в GenAI-трейсах.
- [[Semantic Caching]] — кэш хранит промпты и ответы.
- [[LLM in Production]] — pipeline `IChatClient` в эксплуатации.
- [[LLM Evaluation]] — precision, recall и размеченные наборы.
- [[Model Adaptation and Self-Hosting]] — своя модель, когда текст не должен уходить наружу.

## References

- Presidio — Analyzer: https://presidio.dataprivacystack.org/analyzer/
- Presidio — Context enhancement tutorial: https://presidio.dataprivacystack.org/tutorial/06\_context/
- Presidio — Supported entities: https://presidio.dataprivacystack.org/supported\_entities/
- Presidio — Languages: https://presidio.dataprivacystack.org/analyzer/languages/
- Presidio — Installation: https://presidio.dataprivacystack.org/installation/
- Presidio — Anonymizer: https://presidio.dataprivacystack.org/anonymizer/
- Presidio source (credit card recognizer, analyzer app and request, RecognizerResult): https://github.com/microsoft/presidio
- Microsoft Learn — RecognizePiiEntitiesAsync: https://learn.microsoft.com/en-us/dotnet/api/azure.ai.textanalytics.textanalyticsclient.recognizepiientitiesasync
- Microsoft Learn — PiiEntityCollection: https://learn.microsoft.com/en-us/dotnet/api/azure.ai.textanalytics.piientitycollection
- Microsoft Learn — PII language support: https://learn.microsoft.com/en-us/azure/ai-services/language-service/personally-identifiable-information/language-support
- Microsoft Learn — Data redaction in .NET: https://learn.microsoft.com/en-us/dotnet/core/extensions/data-redaction
- Microsoft Learn — Data classification in .NET: https://learn.microsoft.com/en-us/dotnet/core/extensions/data-classification
- Microsoft Learn — Compile-time logging source generation: https://learn.microsoft.com/en-us/dotnet/core/extensions/logging/source-generation
- Microsoft Learn — HmacRedactor: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.compliance.redaction.hmacredactor
- Microsoft Learn — SetHmacRedactor: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.compliance.redaction.redactionextensions.sethmacredactor
- Microsoft Learn — DataClassificationAttribute: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.compliance.classification.dataclassificationattribute
- Microsoft Learn — IChatClient: https://learn.microsoft.com/en-us/dotnet/ai/ichatclient
- Microsoft Learn — LoggingChatClient: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.loggingchatclient
- dotnet/extensions — ChatClientBuilder.cs: https://github.com/dotnet/extensions/blob/main/src/Libraries/Microsoft.Extensions.AI/ChatCompletion/ChatClientBuilder.cs
- GDPR Art. 4 (gdpr-info.eu): https://gdpr-info.eu/art-4-gdpr/
- GDPR Art. 5: https://gdpr-info.eu/art-5-gdpr/
- GDPR Art. 6: https://gdpr-info.eu/art-6-gdpr/
- GDPR Art. 17: https://gdpr-info.eu/art-17-gdpr/
- GDPR Art. 28: https://gdpr-info.eu/art-28-gdpr/
- GDPR Chapter V: https://gdpr-info.eu/chapter-5/
- GDPR Recital 26: https://gdpr-info.eu/recitals/no-26/
- EDPB — Guidelines 01/2025 on Pseudonymisation (consultation): https://www.edpb.europa.eu/our-work-tools/documents/public-consultations/2025/guidelines-012025-pseudonymisation\_en
