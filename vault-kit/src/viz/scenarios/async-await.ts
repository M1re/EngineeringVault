import type { Cell, Params, Scenario, Step } from "../types"

// Async method from call to result. Every statement is backed by .notes-work/viz-async/facts-raw.md
// (V1–V10: Toub "How async/await really works", "ConfigureAwait FAQ", dotnet/runtime sources,
// Learn TAP) and agrees with Vault/Programming/Concurrency/Async and Await.md.

export const asyncScenario: Scenario = {
  id: "async-await",
  title: "async/await по шагам: от вызова до результата",
  intro:
    "Что происходит с потоком, state machine и Task, пока метод ждёт ответ сервера. Меняйте контекст, ConfigureAwait, готовность ответа и исход — шаги перестроятся.",
  disclaimer:
    "Упрощено: компилятор генерирует больше кода (try/catch, поля, builder). Имена потоков условные; детали — в заметке и у Stephen Toub.",
  code: {
    lang: "csharp",
    lines: (p: Params) => [
      "public async " + (p.valueTask ? "ValueTask<Tour>" : "Task<Tour>") + " LoadTourAsync(int id)",
      "{",
      '    logger.LogInformation("Loading tour {Id}", id);',
      "    string json = await tourClient.GetJsonAsync(id)" + (p.configureAwait ? ".ConfigureAwait(false);" : ";"),
      "    return JsonSerializer.Deserialize<Tour>(json)!;",
      "}",
    ],
  },
  params: [
    {
      id: "context",
      label: "Кто вызывает",
      type: "select",
      default: "none",
      options: [
        { value: "none", label: "ASP.NET Core / консоль (без SynchronizationContext)" },
        { value: "ui", label: "UI-поток (WPF/WinForms, есть SynchronizationContext)" },
      ],
    },
    { id: "configureAwait", label: "ConfigureAwait(false)", type: "toggle", default: false },
    {
      id: "completed",
      label: "Ответ уже готов (кэш)",
      type: "toggle",
      default: false,
      hint: "GetJsonAsync вернул уже завершённый Task — например, из кэша",
    },
    {
      id: "outcome",
      label: "Исход",
      type: "select",
      default: "ok",
      options: [
        { value: "ok", label: "успех" },
        { value: "error", label: "сервер вернул 500 → HttpRequestException" },
      ],
      hint: "GetJsonAsync вызывает EnsureSuccessStatusCode: ответ 500 превращается в HttpRequestException",
    },
    { id: "valueTask", label: "Возвращать ValueTask<Tour>", type: "toggle", default: false },
  ],
  panels: [
    { id: "thread", label: "Поток" },
    { id: "machine", label: "State machine" },
    { id: "task", label: "Task, который получил вызывающий" },
    { id: "io", label: "Ввод-вывод" },
  ],
  build(p: Params): Step[] {
    const ui = p.context === "ui"
    const ca = Boolean(p.configureAwait)
    const done = Boolean(p.completed)
    const fail = p.outcome === "error"
    const vt = Boolean(p.valueTask)
    const caller = ui ? "UI-поток" : "поток запроса (из пула)"
    const ret = vt ? "ValueTask<Tour>" : "Task<Tour>"

    const steps: Step[] = []
    const panels: Record<string, (Cell | string)[]> = {}
    const push = (title: string, text: string, line: number) =>
      steps.push({ title, text, line, panels: JSON.parse(JSON.stringify(panels)) })

    panels.thread = [{ text: `${caller}: выполняет LoadTourAsync`, tone: "accent" }]
    panels.machine = ["struct на стеке (в Release; в Debug — class)", "state = -1 (выполняется)"]
    panels.task = ["ещё не возвращён"]
    panels.io = ["—"]
    push(
      "Вызов: заглушка создаёт state machine",
      "Компилятор переписал метод в state machine. Заглушка (stub — метод с исходной сигнатурой) создаёт её, ставит state = -1 и вызывает builder.Start (builder — служебный объект, который создаёт и завершает Task) — тот синхронно вызывает MoveNext на этом же потоке. async сам по себе не уводит метод на другой поток.",
      1,
    )

    push("Код до await — синхронно", "Всё до первого незавершённого await идёт как обычный метод, на потоке вызывающего.", 3)

    if (done) {
      panels.io = [
        fail
          ? { text: "GetJsonAsync вернул уже завершённый с ошибкой Task", tone: "bad" }
          : { text: "GetJsonAsync вернул готовый Task (из кэша)", tone: "ok" },
      ]
      panels.machine = ["struct на стеке", "state = -1", { text: "IsCompleted = true → без паузы", tone: "ok" }]
      push(
        "await на готовом Task: быстрый путь",
        "GetAwaiter().IsCompleted = true — подписываться не нужно, метод продолжает синхронно и сразу вызывает GetResult(): без state = 0, без переезда в кучу, без захвата контекста." +
          (fail ? " GetResult() сразу бросает HttpRequestException." : "") +
          (ca ? " ConfigureAwait(false) здесь ничего не меняет: код остаётся на том же потоке." : ""),
        4,
      )
      return finish(true)
    }

    panels.io = [{ text: "HTTP-запрос отправлен, ждём ответ", tone: "accent" }]
    panels.machine = ["struct на стеке", "state = -1", { text: "IsCompleted = false", tone: "warn" }]
    push(
      "await на незавершённом Task",
      "GetJsonAsync начал запрос и вернул незавершённый Task. GetAwaiter().IsCompleted = false — значит, методу нужно приостановиться.",
      4,
    )

    const captured = ui && !ca
    panels.machine = [
      { text: "в куче: struct — поле AsyncStateMachineBox, он же Task (.NET Core+)", tone: "accent" },
      "state = 0 (пауза на первом await)",
      "awaiter сохранён в поле",
      captured
        ? { text: "захвачен SynchronizationContext UI-потока", tone: "warn" }
        : { text: ui ? "контекст не захвачен: ConfigureAwait(false)" : "контекста нет — захватывать нечего", tone: "muted" },
    ]
    panels.task = [{ text: `${ret}: не завершён`, tone: "warn" }]
    panels.thread = [{ text: `${caller}: свободен`, tone: "ok" }]
    push(
      "Пауза: state = 0, подписка, return",
      "MoveNext ставит state = 0, сохраняет awaiter в поле и вызывает builder.AwaitUnsafeOnCompleted (обёртка над OnCompleted/UnsafeOnCompleted awaiter-а). На первой настоящей паузе state machine переезжает со стека в кучу. MoveNext возвращается, вызывающий получает незавершённый " +
        ret +
        (vt ? " — ValueTask тут не экономит: метод завершится асинхронно, объект в куче всё равно нужен." : "."),
      4,
    )

    panels.thread = [
      { text: `${caller}: ${ui ? "обрабатывает другие события UI" : "вернулся в пул, обслуживает другие запросы"}`, tone: "ok" },
      { text: "ни один поток не занят этим запросом", tone: "ok" },
    ]
    push(
      "Ожидание: потока нет",
      "Пока сервер отвечает, ни один поток не занят этим запросом: асинхронный I/O не привязан к потоку на большую часть операции. Завершения всех операций сразу ждёт общий механизм ОС (на Windows — I/O completion port).",
      4,
    )

    panels.io = [{ text: fail ? "ответ 500 → Task завершён с ошибкой" : "ответ пришёл → Task завершён", tone: fail ? "bad" : "ok" }]
    panels.thread = [{ text: "поток пула: завершает Task запроса и запускает его продолжения", tone: "accent" }]
    push(
      "Ответ пришёл: Task завершается",
      "Операция ввода-вывода завершилась: поток пула завершает Task, который вернул GetJsonAsync, и запускает сохранённое продолжение — то, что вызовет MoveNext нашей state machine. Где именно его вызовут, зависит от захваченного контекста.",
      4,
    )

    if (captured) {
      panels.thread = [
        { text: "поток пула: Post в SynchronizationContext", tone: "muted" },
        { text: "UI-поток: выполнит MoveNext, когда освободится", tone: "accent" },
      ]
      push(
        "Продолжение — обратно в UI-поток",
        "Контекст был захвачен, поэтому продолжение не выполняется сразу: оно уходит через SynchronizationContext.Post в очередь UI-потока. Если UI-поток сейчас заблокирован (например, .Result на этой же задаче), получится deadlock.",
        4,
      )
    } else {
      panels.thread = [{ text: "поток пула (тот, что завершил Task): выполняет MoveNext", tone: "accent" }]
      push(
        "Продолжение — на завершившем потоке",
        (ui
          ? "ConfigureAwait(false) велел вести себя так, будто контекста нет. "
          : "Контекста нет (в ASP.NET Core нет своего SynchronizationContext). ") +
          "Продолжение выполняется прямо на потоке, который завершил Task, — обычно это поток пула, не тот, что начал метод. ExecutionContext (AsyncLocal) при этом передаётся всегда.",
        4,
      )
    }

    panels.machine = ["в куче", { text: "state = 0 → прыжок за await", tone: "accent" }, "state = -1 (снова выполняется)"]
    push(
      "MoveNext продолжает с места паузы",
      "По значению state MoveNext переходит сразу за await и вызывает awaiter.GetResult(): " +
        (fail ? "Task завершён с ошибкой — GetResult бросает исходное исключение (первое, не AggregateException)." : "он возвращает строку JSON."),
      4,
    )
    return finish(false)

    function finish(sync: boolean): Step[] {
      if (fail) {
        panels.machine = [sync ? "struct на стеке" : "в куче", { text: "HttpRequestException поймано сгенерированным try/catch", tone: "bad" }]
        panels.task = [{ text: `${ret}: Faulted (builder.SetException)`, tone: "bad" }]
        push(
          "Ошибка уходит в Task",
          "Исключение не летит вызывающему напрямую: builder.SetException кладёт его в Task — даже если метод упал синхронно. Тот, кто сделает await, получит исходный HttpRequestException; .Result обернул бы его в AggregateException.",
          4,
        )
      } else {
        panels.machine = [sync ? "struct на стеке — в кучу не переезжала" : "в куче", { text: "метод завершён", tone: "ok" }]
        panels.task = [
          {
            text: `${ret}: завершён, Result = Tour (builder.SetResult)`,
            tone: "ok",
          },
          sync
            ? vt
              ? { text: "ValueTask обернул результат — ни Task, ни state machine в куче", tone: "ok" }
              : { text: "Task<Tour> — лишний объект в куче на каждый вызов (ValueTask<Tour> обошёлся бы без него)", tone: "warn" }
            : { text: "дальше — продолжения того, кто ждал этот Task", tone: "muted" },
        ]
        push(
          sync ? "Return: метод завершился синхронно" : "Return: Task завершён",
          sync
            ? "Deserialize, return → builder.SetResult(tour) ещё до возврата из заглушки. Метод не приостанавливался ни разу: вызывающий получает уже завершённый " +
                ret +
                ", и его await тоже пройдёт быстрым путём."
            : "Deserialize, return → builder.SetResult(tour) завершает " +
                ret +
                " и запускает продолжения вызывающего. " +
                (ui && ca
                  ? "Код после await в LoadTourAsync шёл на потоке пула; но обработчик кнопки, который сделал await без ConfigureAwait(false), вернётся в UI-поток."
                  : ""),
          5,
        )
      }
      return steps
    }
  },
}
