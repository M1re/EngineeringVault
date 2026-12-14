---
publish: true
title: RAG
created: 2026-12-07
modified: 2026-12-14T16:30:47.428Z
published: 2026-12-14T16:30:47.428Z
tags:
  - rag
  - grounding
  - llm
  - ai-engineering
summary: RAG кладёт найденные факты в промпт, grounding требует, чтобы каждое утверждение ответа опиралось на эти факты, а проверки в коде решают, можно ли показать ответ пользователю.
status: done
order: 1
prereqs:
  - "[[LLM Fundamentals]]"
  - "[[Prompt Engineering]]"
---

> [!summary]
> RAG (retrieval-augmented generation): код находит нужные документы, кладёт их в промпт, и модель отвечает по ним. Grounding — каждое утверждение ответа прослеживается до этих документов.
> Промпт только просит держаться фактов. Гарантию дают ссылки на факты и проверки в коде перед показом.

## RAG Pipeline

Почему модель уверенно называет цену тура, которого нет в каталоге?

Веса модели не знают ваш каталог. На вопрос о туре модель достраивает правдоподобный текст, включая цену. Веса нельзя обновлять на каждый запрос, а контекст можно.

RAG: перед вызовом модели код находит релевантные документы и кладёт их в промпт. Модель пишет ответ по ним, а не по памяти. Fine-tuning так не умеет: он меняет веса долгим циклом и не показывает источник факта ([[Model Adaptation]]).

Running example — AI-поиск по каталогу из 67 туров. Модель пишет 2–3 предложения над найденными турами.

```mermaid
flowchart LR
    Q[Запрос] --> R["Retrieve: до 5 туров"] --> C["Факты в JSON"] --> G[Generate] --> V{"Проверки в коде"}
    V -->|прошли| S[Показать]
    V -->|не прошли| F["Retry или шаблон"]
```

Retrieve разобран в [[Vector Search]] и [[Hybrid Search]]. Здесь — что происходит после.

RAG не чинит две вещи: промах поиска и ответ, который игнорирует контекст.

Весь путь от запроса до ответа — в интерактивной схеме. Переключите нарезку, hybrid, reranker и top-K и посмотрите, когда нужный факт не доходит до контекста.

```viz
scenario: rag
```

## Hallucination and Grounding

Модель добавила месяц, в который ни один найденный тур не едет. Галлюцинация или баг поиска?

- **Hallucination** — текст, не согласованный с данным источником.
- **Faithfulness** — ответ согласован с переданными фактами.
- **Correctness** — ответ согласован с реальностью.

Это разные оси. Faithful, но неверный: модель честно пересказала устаревшую цену. Верный, но unfaithful: модель взяла правду из памяти. В продукте второе тоже баг: такой факт нельзя проверить.

Диагностику начинают с собранного контекста, который ушёл в модель:

1. **Факта в контексте нет** — проблема recall. Чините поиск, а не промпт.
2. **Факт был, а модель его исказила** — проблема генерации. Чините промпт и проверки.

## Context Assembly

Все 67 туров влезают в context window. Зачем вообще поиск?

Весь корпус в каждом вызове стоит дороже и работает хуже. С ростом контекста точность модели падает (context rot). Факты из середины длинного контекста модель использует хуже всего (lost in the middle, Liu et al., 2023). Long context выигрывает только на маленьком стабильном корпусе.

Что кладут в контекст:

- только top-k (до 5 туров), лучший первым;
- только поля, нужные ответу;
- у каждого факта стабильный **id** — по нему код проверит ссылку;
- JSON, а не прозу: код точно знает, что отдал модели.

```csharp
var facts = tours.Take(MaxTours).Select(t => new
{
    id = t.Id, // по этому id код потом проверит ссылку
    title = t.Title,
    priceFrom = t.PriceFrom,
    openDepartureMonths = t.OpenDepartureMonths,
    highlights = t.Highlights,
});
return JsonSerializer.Serialize(new { tours = facts });
```

Правила идут в system prompt, факты — в user message как данные ([[LLM Security]]).

## Answer Only from Context

Тура в Антарктиду нет в каталоге. Как получить ответ «такого нет»?

Инструкция: «используй только эти факты; если их не хватает, скажи об этом». Anthropic советует явно разрешить модели сказать «I don't know», но признаёт, что это снижает галлюцинации, а не устраняет их.

Поэтому пустую выдачу решает код, до LLM. Ноль кандидатов — шаблон «ничего не подходит» без вызова модели. Дешевле, и выдумывать некому.

Обратный сбой — **ложное «нет»**: тур подходит, но нужный факт не попал в контекст. Меряют оба направления: запросы-ловушки и обычные запросы ([[LLM Evaluation]]).

## Citations and Quality Gates

Почему цены в ответе проверяет код, а не вторая модель?

Citation — ссылка в ответе на исходный факт. Модель возвращает `{ text, factIds }`, а код сверяет каждый id с тем, что ушло в контекст. Незнакомый id — модель придумала источник.

Альтернатива — native citations провайдера. У Anthropic их нельзя совместить со structured outputs (API вернёт 400), поэтому выбирают одно ([[Citations and Attribution]]).

**Quality gate** — детерминированная проверка вывода до показа:

1. JSON соответствует схеме ([[Prompt Engineering]]).
2. Каждый cited id есть среди найденных.
3. Каждое число, месяц, тур и страна есть в фактах или в запросе.
4. Нет фраз давления («hurry», «guaranteed»), длина в лимите.

Gate не прошёл — один retry с текстом ошибки, потом шаблон из фактов:

```csharp
for (var attempt = 1; attempt <= 2; attempt++)
{
    var response = await chat.GetResponseAsync(messages, options, ct);
    var errors = SearchAnswerChecks.Check(response.Text, tours, query);
    if (errors.Count == 0)
        return response.Text; // все проверки пройдены
    messages.AddMessages(response); // модель увидит свой ответ и причину отказа
    messages.Add(new ChatMessage(ChatRole.User,
        $"Your answer was rejected: {string.Join("; ", errors)}. Use only the given facts."));
}
return FallbackAnswer.Build(tours); // шаблон из фактов
```

Код ловит только формализуемое, зато бесплатно и детерминированно. LLM-judge понимает смысл, но сам ошибается и стоит вызова. Правило: факты проверяет код, стиль и смысл — judge в eval.

В проекте 90% ответов прошли gates с первой попытки.

Тот же приём для объяснений рекомендаций: код собирает до 4 причин с id, модель только формулирует. Дать модели весь профиль — она придумает причину («вы любите походы»), которую нечем проверить.

## Pitfalls & Trade-offs

1. **«Только по фактам» в промпте и ничего в коде.** Модель пишет «from \$3,999», такой цены нет. Узнаёте от клиента в поддержке.
2. **Винить модель за промах поиска.** Неделя правок промпта, а факта в контексте не было.
3. **Больше документов «на всякий случай».** Выигрыш: recall. Цена: деньги, latency, lost in the middle.
4. **Streaming плюс проверка после.** Выигрыш: быстрое первое слово. Цена: пользователь видит текст, который потом заменят шаблоном.
5. **Слишком строгие gates.** Модель превратила «3 grand» в «\$3,000», и gate отказал: числа нет в запросе. Следите за долей шаблонов.

## In Production

Симптом — ложное «нет». Пользователь спросил про Cliffs of Moher, а ответ советовал «проверить самому», хотя тур туда едет. Так заканчивались около 30% ответов. Причина: из маршрута в фактах были только highlights.

```csharp
// ❌ BAD: только highlights — остальные места маршрута модель не видела.
// ✅ GOOD: названия дней маршрута тоже в фактах.
var facts = tours.Take(MaxTours).Select(t => new
{
    id = t.Id,
    highlights = t.Highlights,
    itineraryDays = dayTitlesById.GetValueOrDefault(t.Id),
});
```

Вместе с правилом в промпте («нет» — только если места нет нигде) доля «проверьте сами» упала до 16%. Следующая правка про стиль подняла её до 25%. Вывод: каждую правку промпта прогоняют через тот же eval.

## Questions

> [!qard]- Что такое RAG, и какие проблемы он не решает?
> Код перед вызовом находит документы и кладёт их в промпт, модель отвечает по ним. Так модель получает свежие и приватные данные и может сослаться на источник.
> RAG не чинит промах поиска и не мешает модели проигнорировать контекст. Для этого нужны eval retrieval, citations и проверки в коде.

> [!qard]- Ответ неверный. Как понять, виноват retrieval или генерация?
> Открыть собранный контекст. Факта нет — чините поиск. Факт есть, а ответ другой — чините промпт и gates.
> Faithful (по фактам) и correct (по реальности) — разные оси. Верный, но unfaithful ответ — тоже баг: его нельзя проверить.

> [!qard]- Зачем RAG, если весь корпус влезает в context window?
> Весь корпус дороже и медленнее, а качество падает: context rot и lost in the middle.
> Короткий контекст даёт короткий список id для проверки ссылок. Long context выигрывает на маленьком стабильном корпусе — решает замер.

> [!qard]- Как проверять ответ LLM перед показом: код или LLM-judge?
> Факты (цены, даты, id) — кодом: детерминированно и бесплатно. Отказ — один retry с текстом ошибки, потом шаблон.
> Judge понимает смысл, но ошибается и стоит денег, поэтому ему остаются стиль и смысл в eval. Цена строгих gates — ложные отказы.

## Related

- [[LLM Fundamentals]] — context window, лимит вывода, lost in the middle.
- [[Vector Search]] — как retrieval находит кандидатов.
- [[Hybrid Search]] — full-text + vector, жёсткие фильтры, пустая выдача.
- [[Query Understanding]] — запрос в фильтры, HyDE.
- [[Reranking]] — порядок кандидатов.
- [[Chunking]] — как резать длинные документы.
- [[Prompt Engineering]] — JSON schema, валидация и retry.
- [[LLM Security]] — prompt injection через найденные документы.
- [[LLM Evaluation]] — ловушки, ложные «нет», LLM-as-judge, метрики RAG.
- [[LLM Operations]] — prompt caching, кэш ответов.
- [[Model Adaptation]] — RAG vs fine-tuning.
- [[AI Agents]] — результаты tools как grounding.
- [[Recommender Systems]] — как выбираются рекомендации.
- [[Quality Gates for LLM Output]] — полный каталог проверок (roadmap).
- [[Citations and Attribution]] — citation API провайдеров и UI (roadmap).
- [[RAG Patterns]] — agentic и multi-hop RAG, Self-RAG, CRAG, GraphRAG.

## References

- Lewis et al. — Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks: https://arxiv.org/abs/2005.11401
- Ji et al. — Survey of Hallucination in Natural Language Generation: https://arxiv.org/abs/2202.03629
- Liu et al., 2023 — Lost in the Middle: How Language Models Use Long Contexts: https://arxiv.org/abs/2307.03172
- Anthropic — Reduce hallucinations: https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations
- Anthropic — Citations: https://platform.claude.com/docs/en/build-with-claude/citations
- Anthropic — Context windows: https://platform.claude.com/docs/en/build-with-claude/context-windows
- Microsoft Learn — IChatClient: https://learn.microsoft.com/en-us/dotnet/ai/ichatclient
