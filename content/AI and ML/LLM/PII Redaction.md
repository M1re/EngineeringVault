---
publish: true
title: PII Redaction
created: 2026-12-07
modified: 2026-12-08T14:13:58.359Z
published: 2026-12-08T14:13:58.359Z
tags:
  - llm
  - pii
  - data-privacy
  - ai-security
summary: Как детекторы PII находят и пропускают данные, Presidio из .NET, обратимые токены вместо имён, redaction в логах .NET и термины GDPR, которые инженер должен называть точно.
status: done
order: 14
prereqs:
  - "[[LLM Security]]"
---

> [!summary]
> Детекторы PII сочетают regex с checksum, контекстные слова и NER, и ни один не находит всё. Поэтому redaction — снижение риска, а не гарантия: сначала минимизация данных, потом детектор, обратимые токены и классификация в логах.
> База (минимизация, блокировка против плейсхолдеров, middleware) — в [[LLM Security]].

## Detection Techniques

Regex на номер карты уже стоит. Почему он пропускает имя клиента и при этом прячет номер заказа?

Regex видит только форму текста: 16 цифр подряд. У имени формы нет. А номер заказа из 16 цифр выглядит в точности как карта. Поэтому детекторы собирают из трёх техник, от дешёвой к дорогой:

- **Pattern + validation.** Regex находит кандидата, checksum отсеивает случайные числа: Luhn для карт, mod-97 для IBAN. Card recognizer в Presidio работает так же.
- **Context words.** Слово рядом с находкой («card», «паспорт», «тел.») повышает её score.
- **NER.** `Named entity recognition` — модель, которая размечает отрезки текста как PERSON, LOCATION, ORGANIZATION. Только так находятся имена и адреса.

Каждая находка — span (`start`, `end`), тип сущности и `score`. Порог превращает score в решение. Низкий порог ловит больше PII, но прячет и полезный текст.

Пример на всю заметку — чат бронирования туров. Клиент пишет: «Меня зовут Анна Смирнова, карта 4111 1111 1111 1111, заказ 1234567812345678». Regex совпадает с обоими числами, и номер заказа отсекает только Luhn.

```csharp
public static partial class CardNumberDetector
{
    [GeneratedRegex(@"\b(?:\d[ -]?){12,18}\d\b")] // 13–19 цифр, допускаем пробелы и дефисы
    private static partial Regex CardCandidate();

    public static IEnumerable<string> FindCards(string text) =>
        CardCandidate().Matches(text)
            .Select(m => new string(m.Value.Where(char.IsDigit).ToArray()))
            .Where(PassesLuhn); // Luhn — контрольная сумма, её считает библиотека/Presidio; у номера заказа не сходится
}
```

Имя «Анна Смирнова» этот код не найдёт: нужен NER. А NER хорошо работает только на языке и домене, на которых модель обучали. Presidio из коробки поддерживает только английский; для русского нужны своя модель и свои recognizers.

## Presidio and Managed Detectors

Presidio написан на Python. Как подключить его к .NET-сервису, и когда проще взять облачный detector?

У Presidio две части. **Analyzer** прогоняет recognizers и NLP-движок (по умолчанию spaCy с английской моделью) и возвращает находки. **Anonymizer** применяет к каждому типу сущности свой operator: заменить, вырезать, замаскировать.

Из .NET Presidio вызывают по HTTP: оба компонента есть в виде Docker-образов, маршруты `POST /analyze` и `POST /anonymize`.

```csharp
var http = new HttpClient { BaseAddress = new Uri("http://localhost:5002") }; // контейнер presidio-analyzer
string text = "My name is Anna Smirnova, card 4111 1111 1111 1111";
using HttpResponseMessage response = await http.PostAsJsonAsync(
    "/analyze", new { text, language = "en", score_threshold = 0.5 }); // .NET шлёт только HTTP, модель живёт в контейнере
response.EnsureSuccessStatusCode();
string findingsJson = await response.Content.ReadAsStringAsync(); // массив находок: тип, span, score
```

Цена — лишний сетевой hop и ещё один сервис в эксплуатации. Зато текст не покидает вашу сеть.

Облачный вариант — Azure AI Language PII detection (`TextAnalyticsClient.RecognizePiiEntitiesAsync`): возвращает сущности со score и уже вычищенный текст. Модель держать не нужно, но текст уходит ещё одному обработчику данных. Ему нужны тот же договор (DPA) и та же проверка региона, что и LLM-провайдеру.

Качество детектора мерят на своём размеченном наборе, по каждому типу сущности. Первым смотрят **recall** — долю настоящих PII, которые нашлись: пропуск — это утечка. Затем **precision** — долю находок, которые действительно PII: ложная находка портит ответ модели. Подробнее — в [[LLM Evaluation]].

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

Первые пять — встроенные operators Presidio. Ловушка `hash` (Presidio 2.2.361+): без заданной соли одно и то же имя даёт разные хеши.

Два термина часто путают. `Anonymization` — связь с человеком восстановить нельзя. `Pseudonymization` — можно, но только с дополнительной информацией, которая хранится отдельно. По GDPR псевдонимизированные данные остаются персональными.

Письмо по имени решает обратимая псевдонимизация через карту токенов (наш дизайн, а не функция Presidio):

1. Перед вызовом каждое значение заменяется на нумерованный токен: «Анна Смирнова» → `<PERSON_1>`. То же значение — тот же токен, поэтому модель различает людей.
2. Карта «токен → значение» живёт в памяти только на время запроса.
3. Провайдер получает и возвращает только токены.
4. Код подставляет значения обратно в ответ.

```csharp
public sealed class PiiTokenMap // живёт один запрос; не логировать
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

Карта живёт в middleware на `DelegatingChatClient`: на входе `Tokenize` для каждой находки детектора, на выходе `Restore` для каждого сообщения ответа. Саму карту не логируют: в ней та самая связка «токен → имя».

Два ограничения дизайна. Русские падежи («Анна Смирнова» и «Анне Смирновой») дают два разных токена. И `Restore` чинит только текст: если модель вызовет tool с `<PERSON_1>`, токен придёт в аргументы, поэтому заранее решите, получают ли tools реальные значения.

## Redaction in Logs

Провайдер получил чистый промпт. Где ещё лежит телефон клиента?

Типичная утечка — `logger.LogInformation("Booking created for {Phone}", phone)`. Маскировать вручную в каждом вызове ненадёжно: одно место забудут. Содержимое GenAI-трейсов разобрано в [[LLM Observability]].

В .NET это решает `Microsoft.Extensions.Compliance.Redaction`: классификация-атрибут на параметре метода `[LoggerMessage]`, `AddRedaction` связывает классификацию с redactor, `EnableRedaction()` пропускает значения через него перед записью (код ниже).

`ErasingRedactor` стирает значение; он же fallback для классификации без настроенного redactor. `HmacRedactor` — хеш с секретным ключом. Простой SHA-256 телефона обращается перебором: номеров мало. Без ключа перебор не работает, а одно значение даёт один выход, поэтому строки лога одного клиента связываются, не раскрывая номер. Цена — управление ключом: ротация рвёт связь со старыми логами.

```csharp
public static class BookingTaxonomy
{
    public static DataClassification CustomerContact => new("BookingTaxonomy", nameof(CustomerContact));
}
public sealed class CustomerPhoneAttribute() : DataClassificationAttribute(BookingTaxonomy.CustomerContact);

public static partial class BookingLog
{
    // ❌ BAD: logger.LogInformation("Booking created for {Phone}", phone); — без классификации redactor не тронет
    // ✅ GOOD: классификация на параметре, значение подменит redactor
    [LoggerMessage(EventId = 1, Level = LogLevel.Information, Message = "Booking created for {Phone}")]
    public static partial void BookingCreated(this ILogger logger, [CustomerPhone] string phone);
}

// Program.cs: Key и KeyId — из хранилища секретов
builder.Services.AddLogging(logging => logging.EnableRedaction());
builder.Services.AddRedaction(redaction => redaction.SetHmacRedactor(
    builder.Configuration.GetSection("Redaction:Hmac"), new DataClassificationSet(BookingTaxonomy.CustomerContact)));
```

## GDPR Basics for Engineers

Клиент попросил удалить его данные. Где в LLM-системе они лежат, и что вы обязаны удалить?

> [!note]
> Ориентир для инженера, а не юридическая консультация. Решения принимают вместе с юристом и DPO.

- **Personal data** (Art. 4(1)) шире американского «PII»: любая информация об идентифицируемом человеке, прямо или косвенно. Поэтому «мы хешируем email» не выводит данные из-под GDPR.
- **Storage limitation** (Art. 5(1)(e)) — хранить не дольше нужного. На практике это TTL для логов, кэша и истории чата.
- **Lawful basis** (Art. 6) — нужно хотя бы одно основание: согласие, договор, юридическая обязанность и другие.
- **Right to erasure** (Art. 17) действует по перечисленным основаниям и с исключениями. Если удалять нужно, данные лежат в БД и истории чата, логах и трейсах, кэше ответов ([[Semantic Caching]]), векторном индексе, eval-наборах и у processors. Если ключ псевдонимизации свой у каждого клиента, удаление этого ключа отвязывает его записи в логах (crypto-shredding); общий HMAC-ключ так не работает.
- **Processors и transfers.** LLM-провайдер и облачный детектор обычно processors: нужен договор (Art. 28). Передача за пределы ЕЭЗ требует правового механизма из Chapter V.

## Pitfalls & Trade-offs

1. **Fail-open детектор.** Контейнер Presidio упал, код ловит исключение и отправляет сырой текст. Fail-open сохраняет фичу, но утечка идёт молча. Fail-closed ничего не пропускает, но чат лежит вместе с детектором. Решите явно и поставьте alert.
2. **Чистят только сообщение пользователя.** PII приходит и через результаты tools, документы RAG и историю. Проверяйте каждый канал к провайдеру.
3. **Over-redaction.** NER пометил город из названия тура как LOCATION, и тур пропал из поиска. Помогают allow-list терминов каталога и свой порог на каждый тип. Строгий порог — меньше утечек, но хуже ответы.
4. **Token drift.** Модель пишет «Person 1», или streaming режет токен на `<PERS` и `ON_1>`. Помогают строгий формат токена в промпте, буфер в streaming до `>` и проверка, что каждый токен ответа есть в карте.

## In Production

Типичная ошибка: ассистент поддержки заменяет имена и телефоны токенами, провайдер видит только `<PERSON_1>`. Через месяц privacy review находит телефоны клиентов в хранилище логов.

Причина — порядок в `ChatClientBuilder`: первый `Use(...)` становится самым внешним клиентом. Middleware аудита зарегистрировали первым, и он записал промпт до замены.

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

Правило: всё, что пишет данные, стоит внутри redaction.

## Questions

> [!qard]- Как найти PII в свободном тексте: regex, NER или оба?
> Оба. Regex с checksum (Luhn, mod-97) дёшево ловит структурные данные и отсекает номер заказа той же длины. Имена и адреса формы не имеют, их находит только NER.
> Находка — span, тип и score; порог превращает score в решение. Качество мерят на своём наборе: сначала recall по типам (пропуск — утечка), потом precision. Всё не находит никто, поэтому сначала минимизация.

> [!qard]- Чем redaction отличается от pseudonymization и anonymization? Захешированный email — это ещё персональные данные?
> Redaction убирает значение без возврата. Pseudonymization позволяет вернуть его только с отдельно хранимой информацией. Anonymization не обратима.
> Хешированный email — да, персональные данные по GDPR. Простой хеш к тому же обращается перебором. Для логов берут HMAC с секретным ключом: перебор не работает, а записи одного клиента связываются. Цена — управление ключом.

> [!qard]- Как дать LLM обратиться к клиенту по имени, не отправляя имя провайдеру?
> Заменить имя на `<PERSON_1>`, держать карту «токен → значение» в памяти на один запрос, после ответа подставить значения обратно.
> Ломается на token drift, на streaming (нужен буфер) и на логах (карту не логируют). Middleware с картой должен быть самым внешним в `ChatClientBuilder`.

> [!qard]- Как не допустить PII в логах .NET-сервиса?
> Не маскировать вручную, а классифицировать: атрибут-наследник `DataClassificationAttribute` на параметре `[LoggerMessage]`, `AddRedaction` с redactor, `EnableRedaction()` в логировании.
> `ErasingRedactor` стирает значение. `HmacRedactor` даёт стабильный псевдоним для корреляции; ротация ключа рвёт связь со старыми логами.

> [!qard]- Пользователь требует удалить свои данные. Что это значит для LLM-фичи?
> Art. 17 действует по перечисленным основаниям и с исключениями, это решают с юристом. Если удалять нужно — БД, история чата, логи, трейсы, кэш, векторный индекс, eval-наборы и processors.
> Поэтому TTL закладывают заранее. Помогает ключ псевдонимизации на каждого клиента: удалили его ключ — его записи больше не связаны с ним.

## Related

- [[LLM Security]] — хаб: PII, минимизация, блокировка против плейсхолдеров, middleware, хранение у провайдеров.
- [[Prompt Injection]] — соседняя угроза для того же pipeline.
- [[LLM Observability]] — содержимое промптов в GenAI-трейсах.
- [[Semantic Caching]] — кэш хранит промпты и ответы.
- [[LLM Operations]] — pipeline `IChatClient` в эксплуатации.
- [[LLM Evaluation]] — precision, recall и размеченные наборы.
- [[Model Adaptation]] — своя модель, когда текст не должен уходить наружу.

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
- Microsoft Learn — Data redaction in .NET: https://learn.microsoft.com/en-us/dotnet/core/extensions/data-redaction
- Microsoft Learn — Data classification in .NET: https://learn.microsoft.com/en-us/dotnet/core/extensions/data-classification
- Microsoft Learn — Compile-time logging source generation: https://learn.microsoft.com/en-us/dotnet/core/extensions/logging/source-generation
- Microsoft Learn — HmacRedactor: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.compliance.redaction.hmacredactor
- Microsoft Learn — SetHmacRedactor: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.compliance.redaction.redactionextensions.sethmacredactor
- Microsoft Learn — DataClassificationAttribute: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.compliance.classification.dataclassificationattribute
- Microsoft Learn — IChatClient: https://learn.microsoft.com/en-us/dotnet/ai/ichatclient
- dotnet/extensions — ChatClientBuilder.cs: https://github.com/dotnet/extensions/blob/main/src/Libraries/Microsoft.Extensions.AI/ChatCompletion/ChatClientBuilder.cs
- GDPR Art. 4 (gdpr-info.eu): https://gdpr-info.eu/art-4-gdpr/
- GDPR Art. 5: https://gdpr-info.eu/art-5-gdpr/
- GDPR Art. 6: https://gdpr-info.eu/art-6-gdpr/
- GDPR Art. 17: https://gdpr-info.eu/art-17-gdpr/
- GDPR Art. 28: https://gdpr-info.eu/art-28-gdpr/
- GDPR Chapter V: https://gdpr-info.eu/chapter-5/
- GDPR Recital 26: https://gdpr-info.eu/recitals/no-26/
