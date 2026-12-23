# Bad → Good Examples

Real places the author could not read, each with the fix. The readability checker compares a note
against these; the writer does not read them. At most 5 pairs, oldest first: a new pair goes at the end and pair 1 is removed.

## 1. A claim-sentence heading and the point at the end (Async and Await, Transactions)

Bad: `## async Does Not Start a Thread`, then three paragraphs of a PDF-generator story before the
point, so three paragraphs of story come before the reader learns what the section is about.

Good (the exemplar): `## Escape Analysis`, then «Правило «всё, что создано через `new`, идёт в
кучу» больше не абсолютно. JIT умеет делать escape analysis — проверять, «убегает» ли объект из
метода…» The heading names the concept and the first sentences give the point.

## 2. Many terms at once (Transactions, Indexes — v1)

Bad: one section of Transactions names log buffer, fully durable, MARS, batch-scoped and `Sch-S`,
each with a correct meaning: «Записи лога сначала копятся в log buffer — буфере в памяти перед
диском.», «MARS — режим, в котором на одном соединении одновременно активны несколько
запросов.» None of them is needed for the section's point; together they bury it.

Good: one or two terms per section, the ones the point needs (commit waits for the log on disk).
The rest is not named at all. A table or diagram shows the mechanism instead of more terms.

## 3. A term explained through other terms, numbers that decide nothing (Indexes v3)

Bad: «Чтобы найти их без чтения всей таблицы, нужен nonclustered index — отдельное B+ tree по
выбранным колонкам. В его leaf лежат не строки таблицы, а ключ индекса и row locator — адрес, по
которому строку можно найти в таблице.» The meaning is built from more new terms; the reader never
sees the thing. And: «Он занимает 16 байт вместо 8 у `bigint`, и эти лишние байты повторяются в
каждом индексе» — the byte counts change no decision.

Good: the situation in one sentence, then the term at once, in plain words with values: «Нужно
найти заказы клиента 17, а таблица отсортирована по `OrderId`, и они в ней раскиданы. Поэтому рядом
заводят nonclustered index — вторую маленькую таблицу: только `CustomerId` и `OrderId`,
отсортированную по `CustomerId`. В ней заказы клиента 17 стоят подряд: находим их, берём `OrderId`
и по нему достаём полную строку.» And say the quality, not the number: «GUID широкий, поэтому раздувает каждый
индекс, и случайный, поэтому новые строки вставляются в середину и рвут страницы.»

## 4. An ambiguous word and a consequence with a hidden step (Indexes v4)

Bad: «Таблица отсортирована только по одной колонке, а искать по ней нужно и по другим.» — «по
ней» can mean the table or the column. And: «`FOREIGN KEY` индекса не создаёт. Поэтому колонку
`CustomerId` индексируют вручную, иначе поиск заказов клиента и удаление клиента сканируют всю
`Orders`.» Why would deleting a customer scan `Orders`? The step in between is missing.

Good: «Таблица хранится в порядке одной колонки, а искать в ней приходится и по другим.» And every
step of the consequence in its own sentence: «Перед удалением клиента SQL Server проверяет, не
осталось ли у него заказов. Без индекса по `CustomerId` эта проверка читает всю `Orders`.»

## 5. The term before the question, an example too big, one fact three times (Dependency Injection v4)

Bad: «Lifetime решает, как часто контейнер создаёт новый экземпляр сервиса. Каждое обращение к
контейнеру за сервисом называют resolve. Удобнее всего увидеть разницу на двух HTTP-запросах, где
`OrderService` и `AuditService` просят одни и те же три зависимости.» Then a table of three
dependencies × two services × two requests with seven instance numbers, then three bullets that say
the same, then a rule. The reader decodes the table before knowing what it answers, and gets the
same fact three times.

Good: the situation first, the term names it: «Когда класс просит зависимость в конструкторе,
контейнер решает: создать новый объект или отдать уже готовый. Это правило задают при регистрации,
и называется оно lifetime.» Then one case and the question the reader would ask: «В нём работают
`OrderService` и `AuditService`, и оба просят `AppDbContext`. Получат они один объект или два?»
Three bullets answer it, a small table (one dependency, two requests) only confirms, then one
paragraph on when to pick which.
