# Terminology: say it the way .NET developers talk

The rule (author, 2026-12-14): a term is written the way a Russian-speaking .NET developer says it
at an interview or a stand-up. If people say the English term, the note writes the English term,
even when Russian Microsoft docs have a translation. A dictionary translation nobody says aloud
("кадр стека", "встраивание", "упаковка") is a defect.

Form:

- **Nouns in Latin script**, inflected by context or with a Russian helper word: `stack frame`,
  «во frame метода», `inlining`, `deadlock`, `bucket`, `boxing`.
- **Verbs**: use the established slang verb when there is one («JIT инлайнит», «значение
  боксится», «поток пинит буфер»); otherwise rephrase around the noun («делает compaction»).
- Stay Russian only where Russian is what people actually say: поток, исключение, куча, стек,
  сборка мусора, сборка (assembly), поколение, гонка, делегат, свойство, атрибут, интерфейс,
  блокировка, очередь, словарь, отмена, ссылка, указатель, наследование, замыкание, итератор,
  индексатор, подписчик, горячий путь, прогрев.
- When in doubt, ask "would a senior say this word in a call?" — not "is this word in the docs?".

## Checked by the validator

`npm run validate` (`scripts/validate-vault.mjs`) reads this table and fails a concept note whose
prose (outside code) matches a pattern. The check runs on every section of the vault. Patterns are case-insensitive JS regexes; keep them
narrow enough to have no false positives in other senses.

| Pattern | Write instead |
|---|---|
| `(?<![а-яё])кадр` | `frame`, `stack frame` |
| `встраива[а-яё]* (метод\|вызов\|тел)\|(JIT\|компилятор)[^.]{0,30}(встраива\|встро)\|встроил\|встроит(?!ел\|ь?ся)\|встроенн[а-яё]* (вызов\|метод)\|не встроенн` | `inlining`, «JIT инлайнит» |
| `издател` | `publisher` (тот, кто вызывает событие); `issuer` (кто выпустил токен или сертификат) |
| `(?<![а-яё])(не)?обобщ[её]нн` | `generic` / `non-generic` |
| `перечислител` | `enumerator` |
| `точк[а-яё]* продолжени` | точка `await` |
| `взаимн[а-яё]* блокировк` | `deadlock` |
| `ненаблюд[её]нн[а-яё]* исключ` | `unobserved` |
| `поднима[а-яё]* событи\|подня[а-яё]* событи` | «вызывает событие», `raise` |
| `квант[а-яё]* времени` | `time slice` |
| `шаблонн[а-яё]* код` | `boilerplate` |
| `тестов[а-яё]* двойник` | `test double`, fake / stub |
| `прокладк` | pass-through-обёртка |
| `(?<![а-яё])(рас)?упаков` | `boxing` / `unboxing`, «боксится» |
| `закрепл[её]нн[а-яё]* (объект\|буфер\|массив\|памят)\|закреп(ля\|и)[а-яё]* (объект\|буфер\|массив\|памят)` | `pinning`, «пинит», pinned |
| `запечата` | `sealed` |
| `(?<![а-яё])писател` | `writer` (в паре reader/writer) |
| `(?<![а-яё])сним(ок\|к)` | `snapshot` |
| `[её]мкост` | `capacity` |
| `промах[а-яё]* кэш\|попадани[а-яё]* в кэш` | cache miss / cache hit |
| `конвейер` | `pipeline` |
| `(?<![а-яё])зам(ок\|ка\|ке\|ком)(?![а-яё])` | `lock` |
| `арендатор` | «кто взял буфер из пула» |
| `лестниц[а-яё]* .?if` | цепочка `if` |
| `объект-перечислени` | `enumerable` |

## Prefer English, judged by the reviewer

These words also have a normal Russian sense, so the validator cannot catch them. In the
technical sense, write the English term:

| Russian (technical sense) | Write instead |
|---|---|
| продолжение (после `await`) | `continuation` |
| корзина (хеш-таблицы) | `bucket` |
| шаблон (= pattern; open generic type) | `pattern`; open generic |
| заглушка (stub-метод CLR, kick-off method) | `stub`; «заглушка» как placeholder или mock — нормально |
| обещание (`Task` как promise) | `promise` |
| вытеснение потока ОС | `preemption`, «ОС сняла поток с ядра» |
| сжатие (кучи GC) | `compaction` |
| срез (`Span`) | `slice` |
| потребитель (API, библиотеки) | вызывающий код, клиент; consumer — только в producer/consumer |
| производитель / потребитель (очереди, канала) | `producer` / `consumer` |
| читатель / писатель (lock) | `reader` / `writer` |
| кража работы | `work stealing` |
| разбиение данных | `partitioning` |
| разворачивать задачу (`Unwrap`) | unwrap |
| исполнитель job-а | инстанс, worker |
| закрытый generic-тип | closed generic type |
| псевдоним типа | alias |
| поднимать чтение из цикла | hoisting |
| шов (DI) | seam |
| строить «в стороне» | строить отдельно, потом подменить ссылку |
