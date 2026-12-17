# Bad → Good Examples

Real places the author could not read, each with the fix. The readability checker compares a note
against these; the writer does not read them. At most 5 pairs, oldest first: a new pair goes at the end and pair 1 is removed.

## 1. Too many details in one sentence (Transactions, Async — third versions)

Bad: «Уровень изоляции решает, что читающая транзакция может увидеть из чужих параллельных
изменений: dirty read (незакоммиченные данные), nonrepeatable read (строка изменилась между двумя
чтениями в одной транзакции) и phantom read (при повторе того же запроса появились новые строки).»
Every detail is right, but they arrive together, in brackets; the text reads like a paper.

Good: details one at a time, for example: «Ошибка внутри транзакции по умолчанию откатывает только
упавший оператор. Например, INSERT нарушил FK — откатится только он. Но не каждая ошибка такая:
тяжёлые откатывают всю транзакцию.» Three anomalies get three sentences or three table rows.

## 2. A claim-sentence heading and the point at the end (Async and Await, Transactions)

Bad: `## async Does Not Start a Thread`, then three paragraphs of a PDF-generator story before the
point, so three paragraphs of story come before the reader learns what the section is about.

Good (the exemplar): `## Escape Analysis`, then «Правило «всё, что создано через `new`, идёт в
кучу» больше не абсолютно. JIT умеет делать escape analysis — проверять, «убегает» ли объект из
метода…» The heading names the concept, the first sentences give the point, then the example.

## 3. Many terms at once (Transactions, Indexes — v1)

Bad: one section of Transactions names log buffer, fully durable, MARS, batch-scoped and `Sch-S`,
each with a correct meaning: «Записи лога сначала копятся в log buffer — буфере в памяти перед
диском.», «MARS — режим, в котором на одном соединении одновременно активны несколько
запросов.» None of them is needed for the section's point; together they bury it.

Good: one or two terms per section, the ones the point needs (commit waits for the log on disk).
The rest is not named at all. A table or diagram shows the mechanism instead of more terms.
## 4. A term explained through other terms, numbers that decide nothing (Indexes v3)

Bad: «Чтобы найти их без чтения всей таблицы, нужен nonclustered index — отдельное B+ tree по
выбранным колонкам. В его leaf лежат не строки таблицы, а ключ индекса и row locator — адрес, по
которому строку можно найти в таблице.» The meaning is built from more new terms; the reader never
sees the thing. And: «Он занимает 16 байт вместо 8 у `bigint`, и эти лишние байты повторяются в
каждом индексе» — the byte counts change no decision.

Good: show it with values first, name it last: «Нужно найти заказы клиента 17. Таблица
отсортирована по `OrderId`, и они в ней раскиданы. Поэтому рядом заводят вторую маленькую таблицу:
только `CustomerId` и `OrderId`, отсортированную по `CustomerId`. В ней заказы клиента 17 стоят
подряд: находим их, берём `OrderId` и по нему достаём полную строку. Эта вторая таблица и есть
nonclustered index.» And say the quality, not the number: «GUID широкий, поэтому раздувает каждый
индекс, и случайный, поэтому новые строки вставляются в середину и рвут страницы.»

## 5. An ambiguous word and a consequence with a hidden step (Indexes v4)

Bad: «Таблица отсортирована только по одной колонке, а искать по ней нужно и по другим.» — «по
ней» can mean the table or the column. And: «`FOREIGN KEY` индекса не создаёт. Поэтому колонку
`CustomerId` индексируют вручную, иначе поиск заказов клиента и удаление клиента сканируют всю
`Orders`.» Why would deleting a customer scan `Orders`? The step in between is missing.

Good: «Таблица хранится в порядке одной колонки, а искать в ней приходится и по другим.» And every
step of the consequence in its own sentence: «Перед удалением клиента SQL Server проверяет, не
осталось ли у него заказов. Без индекса по `CustomerId` эта проверка читает всю `Orders`.»

