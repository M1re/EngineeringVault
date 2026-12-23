# Bad → Good Examples

Real places the author rejected, each with the fix. Everyone in the pipeline reads them. New author
feedback becomes a pair here, not a rule in the standard. At most 6 pairs: a new one goes at the end, the
weakest one leaves. They show the kind of mistake; do not reuse their wording.

## 1. A term explained through other terms, numbers that decide nothing (Indexes v3)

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

## 2. The term before the question, an example too big, one fact three times (Dependency Injection v4)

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

## 3. Internals piled up for one small conclusion (Value vs Reference Types)

Bad: «К медленному сравнению добавляется вторая проблема. Стандартный `GetHashCode` у такого struct
считает hash code только по одному полю, здесь это `Region`. Словарь по hash code решает, где искать
ключ. У всех заказов одного региона получается одинаковый hash code, и словарь перебирает их
подряд.» and then `IEquatable<T>`, boxing and reflection on top. Five mechanisms in two paragraphs, and
all the reader needs is how to write the key. The author: "a jumble and nerdy detail; how do I prepare
for an interview with this?" The same note told class-by-value in prose, code, prose and a
diagram, and squeezed the question asked most, struct or class, into a table.

Good: the conclusion, one reason, stop: which type to write for the key and what goes wrong
otherwise. The deeper detail is one sentence that says what it is and why it exists. The room goes to the question
asked most, told on one example. A mechanism that matters, like the hash table in the
Collections exemplar, gets a section of its own, and then it reads easily.

## 4. More than the title promises (Joins, Value vs Reference Types, v4.3)

Bad: a note on Joins with sections on duplicated rows and on finding rows without a match, a note on value and
reference types with a section on `string`. The author: "we have inner, left, right, full and cross, and that is all;
the note is about joins. If we talk about a topic, the note holds only what belongs to it. Do not inflate."

Good: one section per join type. Anything next to the topic is one sentence or absent.

## 5. A story instead of an explanation (Value vs Reference Types, v4.3)

Bad: «Допустим, цены лежат в `List<Money>`, и первую нужно снизить до 80», code, then «Список вернул копию, и
скидка досталась ей. Код компилируется, исключения нет, а покупатель платит старую цену.» The reader keeps prices,
discounts and a buyer in mind to get one fact, and ten lines of code for two assignments. The author: "strange
delivery and a pile of details in the examples; code must be very small". A chatty voice («Runtime
выкручивается») was rejected too.

Good, calm and direct like the exemplars: «Элемент списка, свойство и переменная `foreach` отдают копию struct. Изменение
достаётся ей, а оригинал остаётся прежним, и ошибки при этом нет. Поэтому struct делают неизменяемым.»
And if code is needed, two lines: `var b = a; // struct: копия значения` / `var y = x; // class: копия ссылки`.

## 6. An unfinished thought and a change told only in words (Value vs Reference Types, v4.3)

Bad: «переменная reference type — ссылку на объект». Which object, where? And five thoughts in a row with nothing to
see: «Свойство и элемент `List<T>` отдают его копию, и изменение достаётся ей, а оригинал остаётся прежним.
Поэтому struct делают неизменяемым и объявляют как `readonly struct`: компилятор не даст менять его поля. Нужно
другое значение — создают новое, как `DateTime.AddDays`.» The author: "very complex and compressed, I cannot picture it".

Good: «ссылку на объект в куче». And the change step by step: «С изменяемым struct легко ошибиться: меняешь копию, а
думаешь, что оригинал.», two lines of code (`var p = points[0];`, `p.X = 5;`) with a small drawing of the
same two steps, then the conclusion: «Ошибки при этом не будет, изменение просто потеряется.»
