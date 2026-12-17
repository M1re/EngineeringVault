# Bad → Good Examples

Real places the author could not read, each with the fix. The readability checker compares a note
against these; the writer does not read them. At most 5 pairs: a new complaint replaces the oldest.

## 1. Too many details in one sentence (Transactions, Async — third versions)

Bad: «Уровень изоляции решает, что читающая транзакция может увидеть из чужих параллельных
изменений: dirty read (незакоммиченные данные), nonrepeatable read (строка изменилась между двумя
чтениями в одной транзакции) и phantom read (при повторе того же запроса появились новые строки).»
Every detail is right, but they arrive together, in brackets; the text reads like a paper.

Good: details one at a time, for example: «Ошибка внутри транзакции по умолчанию откатывает только
упавший оператор. Например, INSERT нарушил FK — откатится только он. Но не каждая ошибка такая:
тяжёлые откатывают всю транзакцию.» Three anomalies get three sentences or three table rows.
Nothing is cut.

## 2. A claim-sentence heading and the point at the end (Async and Await, Transactions)

Bad: `## async Does Not Start a Thread`, then three paragraphs of a PDF-generator story before the
point; or a transfer story that reaches the term (isolation level) in its last line.

Good (the exemplar): `## Escape Analysis`, then «Правило «всё, что создано через `new`, идёт в
кучу» больше не абсолютно. JIT умеет делать escape analysis — проверять, «убегает» ли объект из
метода…» The heading names the concept, the first sentences give the point, then the example.

## 3. One story threaded through the whole note (Transactions, Indexes, Async — first versions)

Bad: 13–15 small sections, each continuing the same running example (table `Orders`,
`GET /orders`); a section cannot be read without remembering the previous ones.

Good: one concept per section, each with its own short example. Sections link through what one
concept leads to, not through the state of a shared story.

## 4. A second structure appears without the reason it is needed (Indexes, nonclustered)

Bad: «Для поиска по `CustomerId` создают ещё одно дерево — nonclustered index.» plus a diagram of
names: `CustomerId = 312 → IX_Orders_CustomerId → clustered index → полные строки`. "Ещё одно" —
why is the first one not enough? The diagram shows nothing the text did not say.

Good: a nonclustered index is a second tree sorted by another column. Then, in its own sentence,
why: the table is sorted by `OrderId`, so the orders of customer 312 are scattered across it.
Then the diagram shows what lies in the leaves:

```text
1) индекс CustomerId                   2) Key Lookup по OrderId
   CustomerId   OrderId                   OrderId   CustomerId   Total   Status
   312          7001  ───────────────►    7001      312          1500    Paid
   312          7340  ───────────────►    7340      312           800    New
```

## 5. Many terms at once (Transactions, Indexes — v1)

Bad: one section of Transactions names log buffer, fully durable, MARS, batch-scoped and `Sch-S`,
each with a correct meaning: «Записи лога сначала копятся в log buffer — буфере в памяти перед
диском.», «MARS — режим, в котором на одном соединении одновременно активны несколько
запросов.» None of them is needed for the section's point; together they bury it.

Good: one or two terms per section, the ones the point needs (commit waits for the log on disk).
The rest is not named at all. A table or diagram shows the mechanism instead of more terms.
