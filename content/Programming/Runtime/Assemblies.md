---
publish: true
title: Assemblies and Loading
created: 2026-07-09
modified: 2026-12-08T14:13:58.370Z
published: 2026-12-08T14:13:58.370Z
tags:
  - clr
  - assembly-loading
  - plugins
summary: Какие версии есть у сборки и какую видит runtime, зачем .NET Framework нужны binding redirects, как .NET ищет сборки через .deps.json и TPA, как AssemblyLoadContext изолирует плагины и почему выгрузка не происходит сразу.
status: done
order: 10
prereqs:
  - "[[CLR Execution]]"
---

> [!summary]
> Из всех номеров версии в identity сборки входит только `AssemblyVersion`. .NET Framework требует точную версию strong-named сборки и чинит расхождения binding redirects, а .NET принимает версию не ниже запрошенной.
> Default context ищет файлы по списку из `.deps.json`, а свой `AssemblyLoadContext` даёт плагину свои версии зависимостей и может быть выгружен.
> Главные вопросы: почему DLL в папке «не находится», как построить систему плагинов без конфликта типов и почему `Unload()` не освобождает память сразу.

Что такое сборка, когда она загружается и почему отсутствующая DLL падает не на старте — в хабе [[CLR Execution]]. Здесь то, что спрашивают дальше: версии, поиск файлов, свои контексты загрузки и плагины.

## Assembly Identity and Versions

Пакет `Orders.Contracts` обновили с 2.3.0 до 2.3.1, а `typeof(OrderDto).Assembly.GetName().Version` показывает 2.0.0.0. Какую версию видит runtime?

У проекта .NET несколько номеров версии. В identity сборки (имя, версия, culture, public key) входит только один:

- `AssemblyVersion` — часть identity. По ней runtime решает, какую сборку подставить по ссылке; две сборки, которые отличаются только версией, для него разные. Если её не задали, SDK берёт числовую часть `Version`: из `1.2.3-beta.4` получится `1.2.3`.
- `FileVersion` — версия файла, которую Windows показывает в свойствах `.dll`. По умолчанию это копия `AssemblyVersion`, а не `Version`.
- `InformationalVersion` — свободная строка для людей; runtime её не использует. По умолчанию это `Version`, а с .NET 8 SDK к ней через `+` добавляется commit hash: `2.3.1+<commit>`. Суффикс отключает `IncludeSourceRevisionInInformationalVersion=false`.
- `Version` в `.csproj` — версия NuGet-пакета.

Гайд Microsoft для авторов библиотек советует включать в `AssemblyVersion` только major: у 2.3.0 и 2.3.1 она `2.0.0.0`. В .NET Framework strong-named ссылка на 2.0.0.0 находит 2.3.1 без redirect: identity не изменилась. В .NET более новая версия загрузилась бы и так. Цена: `FileVersion` по умолчанию тоже станет 2.0.0.0. Чтобы патч был виден в файле, `FileVersion` задают явно:

```xml
<PropertyGroup>
  <Version>2.3.1</Version>                   <!-- версия NuGet-пакета -->
  <AssemblyVersion>2.0.0.0</AssemblyVersion> <!-- в identity: 2.0.0.0, патчи не ломают ссылки -->
  <FileVersion>2.3.1.0</FileVersion>         <!-- без этой строки FileVersion тоже был бы 2.0.0.0 -->
</PropertyGroup>
```

`Strong name` — identity сборки плюс public key и цифровая подпись.

- Это уникальная identity, не защита: документация прямо говорит не полагаться на strong name для security.
- В .NET (Core и 5+) runtime подпись не проверяет и для binding strong name не использует.
- В .NET Framework strong-named сборка может ссылаться только на strong-named сборки. Поэтому open-source авторам документация советует рассмотреть хранение private key в репозитории.

## Version Binding: .NET Framework vs .NET

Почему в .NET Framework нужен `bindingRedirect` в `web.config`, а в .NET 8 такой проблемы нет?

Сценарий в старом `Orders.Web` на .NET Framework:

1. `Orders.Web` ссылается на `System.Memory` 4.0.2.0. Библиотека, которую он использует, собрана против более старой версии `System.Memory`.
2. Для strong-named сборок binder .NET Framework (часть runtime, которая по ссылке находит файл сборки) по умолчанию ищет ровно ту версию, с которой собрана ссылка.
3. Binder находит в `bin` файл `System.Memory.dll` и останавливается на первом файле с подходящим простым именем. Версия не та, и библиотека получает `FileLoadException`: «The located assembly's manifest definition does not match the assembly reference» (HRESULT 0x80131040).
4. Исправление — `binding redirect`: запись в config-файле, которая отправляет диапазон старых версий на одну новую.

```xml
<!-- внутри <configuration><runtime> -->
<assemblyBinding xmlns="urn:schemas-microsoft-com:asm.v1">
  <dependentAssembly>
    <assemblyIdentity name="System.Memory" publicKeyToken="cc7b13ffcd2ddd51" culture="neutral" />
    <!-- любая версия от 0.0.0.0 до 4.0.2.0 загружается как 4.0.2.0 -->
    <bindingRedirect oldVersion="0.0.0.0-4.0.2.0" newVersion="4.0.2.0" />
  </dependentAssembly>
</assemblyBinding>
```

Без `xmlns` binder запись не применит. Кто пишет redirects:

- desktop-приложение (.NET Framework 4.5.1+): build сам добавляет их в выходной `app.config`, исходный файл не меняется; выключает это `AutoGenerateBindingRedirects`;
- web-приложение: в `web.config` они сами не попадают; Visual Studio показывает предупреждение о конфликте и предлагает их добавить.

`GAC` (global assembly cache) — общая на машину папка strong-named сборок в .NET Framework. Binder проверяет её раньше папки приложения и только для strong-named сборок.

В .NET правило другое. Один `AssemblyLoadContext` держит одну версию сборки на простое имя. Ссылка разрешается, если загруженная версия равна запрошенной или выше. Поэтому библиотека, собранная против старой версии, работает с новой, и redirects не нужны: их документация относится только к .NET Framework. Если загруженная версия ниже, загрузка падает; для `LoadFromAssemblyName` документация называет `FileLoadException`.

| | .NET Framework | .NET |
|---|---|---|
| Общие сборки | GAC | GAC нет; shared frameworks в `shared/` |
| Совпадение версии | точное для strong-named, иначе redirect | равная или выше |
| Изоляция наборов сборок | AppDomain | `AssemblyLoadContext`; AppDomain один |
| Откуда binding берёт данные | `app.config` / `web.config` | `.deps.json` + `.runtimeconfig.json` |

## Probing and .deps.json

DLL лежит в папке приложения, а runtime всё равно пишет «Could not load file or assembly». Где он ищет на самом деле?

`Probing` — поиск файла сборки по её имени. Что `dotnet publish` кладёт рядом с `OrdersApi.dll`:

- `OrdersApi.deps.json` — все зависимости проекта и относительные пути к их файлам;
- `OrdersApi.runtimeconfig.json` — какой shared runtime нужен приложению и опции runtime, например тип GC; roll-forward разобран в [[CLR and JIT]];
- DLL зависимостей, скопированные из NuGet cache.

`Shared framework` — набор библиотек, установленный на машину один раз для всех приложений. Это `shared/Microsoft.NETCore.App/<version>` (runtime и его библиотеки) и `shared/Microsoft.AspNetCore.App/<version>` (ASP.NET Core); разные версии стоят рядом.

- Framework-dependent приложение берёт `System.*` и ASP.NET Core оттуда, и на машине должен стоять подходящий runtime.
- Self-contained приложение несёт runtime в своей папке и ищет все сборки там.

Как строится список файлов при старте runtime:

1. Host (программа, которая запускает runtime: `dotnet` или apphost) читает `OrdersApi.deps.json` и `.deps.json` каждого shared framework. Без `.deps.json` host считает, что все зависимости лежат в папке приложения.
2. Из них он строит `TRUSTED_PLATFORM_ASSEMBLIES` (TPA, из хаба) — список полных путей к файлам сборок.
3. `APP_PATHS` — список папок для поиска. У большинства приложений он пуст.
4. Когда сборка нужна по имени, Default context ищет файл с этим именем сначала в TPA, потом в папках `APP_PATHS`.

```json
{
  "runtimeTarget": { "name": ".NETCoreApp,Version=v8.0" },
  "targets": {
    ".NETCoreApp,Version=v8.0": {
      "Orders.Contracts/2.3.1": { "runtime": { "Orders.Contracts.dll": {} } }
    }
  },
  "libraries": { "Orders.Contracts/2.3.1": { "type": "project" } }
}
```

Блок `runtime` перечисляет managed-сборки зависимости, а `"type": "project"` значит ссылку на проект, а не на NuGet-пакет. Из таких записей host и строит TPA.

Отсюда баг из вопроса. `CardPaymentPlugin.dll` скопировали в папку приложения руками и грузят через `Assembly.Load("CardPaymentPlugin")`. В `.deps.json` его нет, значит, нет и в TPA, а `APP_PATHS` пуст. Поэтому default probing этот файл не видит.

API загрузки в .NET ведут себя по-разному:

- `Assembly.Load(name)` ищет по имени в контексте вызывающего кода, то есть через тот же probing.
- `Assembly.LoadFrom(path)` грузит файл в Default и добавляет обработчик `AppDomain.AssemblyResolve`, который ищет зависимости в папке файла.
- `Assembly.LoadFile(path)` грузит файл в новый ALC, созданный для этой загрузки. API оставлен для совместимости; документация советует методы `AssemblyLoadContext`.

Решение: сослаться на сборку из проекта или грузить плагин через свой ALC (ниже).

## AssemblyLoadContext and Plugins

Как загрузить плагин, которому нужна другая версия `Newtonsoft.Json`, чем хосту?

`AssemblyLoadContext` (ALC, из хаба) — словарь «простое имя → загруженная `Assembly`».

- `AssemblyLoadContext.Default` держит приложение и всё из TPA.
- Свой ALC — второй такой словарь. Под тем же именем `Newtonsoft.Json` в нём может лежать другая версия.
- Изоляция только по имени: контексты не находят сборки друг друга, но бинарной изоляции нет.
- В Native AOT ничего из этого раздела нет: динамическая загрузка сборок там запрещена.

Когда код `CardPaymentPlugin` впервые использует тип из другой сборки, runtime грузит её по имени в том контексте, который загрузил плагин. Контекст плагина ищет её так:

1. свой cache по имени;
2. override метода `Load`;
3. Default: его cache и default probing по TPA;
4. событие `Resolving` контекста плагина;
5. событие `AppDomain.AssemblyResolve`.

Первый ненулевой результат останавливает поиск. `Load` может загрузить и вернуть сборку или вернуть `null`, и тогда поиск идёт дальше. Значит, `null` из `Load` отдаёт зависимость в Default.

`AssemblyDependencyResolver` (.NET Core 3.0+) читает `.deps.json` плагина. По имени сборки он возвращает путь к её файлу или `null`, если в `.deps.json` её нет. Так папка плагина работает как маленькая папка приложения. Схема из документации, `isCollectible: true` нужен для выгрузки:

```csharp
public sealed class PluginLoadContext(string pluginPath)
    : AssemblyLoadContext(Path.GetFileNameWithoutExtension(pluginPath), isCollectible: true)
{
    private readonly AssemblyDependencyResolver _resolver = new(pluginPath);

    protected override Assembly? Load(AssemblyName assemblyName)
    {
        string? path = _resolver.ResolveAssemblyToPath(assemblyName);
        if (path is not null)
            return LoadFromAssemblyPath(path); // своя версия Newtonsoft.Json из папки плагина
        return null; // не нашли у плагина → Default
    }
}
```

Главное правило: контракт `Orders.Plugins.Abstractions` с `IPaymentProvider` грузится только в Default. Два типа с одним полным именем из разных контекстов — разные типы. Тип один, только если он пришёл из одного экземпляра `Assembly`. Документация советует держать общие зависимости в Default, а сборки runtime и ASP.NET Core могут жить только там.

## Unloading

Почему после `Unload()` сборка плагина всё ещё в памяти?

Выгрузка нужна для hot reload платёжных плагинов без рестарта `OrdersApi`. `Collectible context` — контекст, созданный с `isCollectible: true` (.NET Core 3.0+). Выгрузить можно только его; у обычного `Unload()` бросает `InvalidOperationException`. По умолчанию флаг `false`, потому что выгрузка стоит производительности.

Как идёт выгрузка:

1. `Unload()` только запускает выгрузку и сразу возвращается.
2. Пока на контекст, его сборки, типы или объекты есть ссылки, выгрузка ждёт.
3. Когда ссылок нет и ни один поток не выполняет код плагина, GC собирает контекст.

Выгрузка кооперативная: AppDomain в .NET Framework выгружали принудительно, обрывая его потоки. Что держит контекст живым, по списку документации:

- обычная ссылка снаружи на сборку, тип или объект из контекста: локальная переменная (в том числе созданная JIT), static поле, strong GC handle (`Normal` или `Pinned`, созданный внутри или снаружи). Пример: singleton хоста держит в своём событии обработчик из плагина;
- поток, который выполняет код из контекста;
- экземпляр обычного, не collectible, ALC, созданный внутри контекста;
- ожидающий `RegisteredWaitHandle` с callback в код контекста;
- поля вашего наследника ALC, которые указывают на его сборки или объекты. Пока идёт выгрузка, runtime держит strong GC handle на сам контекст, поэтому такие поля надо обнулить.

Проверить, что выгрузка прошла, можно через `WeakReference` — ссылку, которая не мешает GC (см. [[Memory Leaks]]):

```csharp
[MethodImpl(MethodImplOptions.NoInlining)]
static WeakReference RunAndUnload(string pluginPath)
{
    var context = new PluginLoadContext(pluginPath);
    Assembly plugin = context.LoadFromAssemblyPath(pluginPath);
    Type providerType = plugin.GetTypes().First(t => typeof(IPaymentProvider).IsAssignableFrom(t));
    context.Unload(); // только запускает выгрузку
    return new WeakReference(context, trackResurrection: true);
}
WeakReference contextRef = RunAndUnload("plugins/CardPaymentPlugin/CardPaymentPlugin.dll");
for (int i = 0; contextRef.IsAlive && i < 10; i++)
{
    // выгрузка закончится, только когда на контекст не останется ссылок
    GC.Collect();
    GC.WaitForPendingFinalizers();
}
```

`NoInlining` держит загрузку в отдельном методе, чтобы контекст и `Assembly` не остались живы через ссылки на стеке, в том числе созданные JIT. Обычно циклу хватает одного прохода; больше нужно, если у объектов плагина есть finalizers. Ждать конца выгрузки в проде обычно не нужно; нужно, например, чтобы удалить старый файл плагина с диска.

## Pitfalls & Trade-offs

1. **Плагин собран против более нового контракта.** В `Orders.Plugins.Abstractions` `AssemblyVersion` не задана, поэтому SDK берёт её из `Version`, и она меняется с каждым minor-релизом. `CardPaymentPlugin` собран против 2.1.0.0, а хост поставляет 2.0.0.0. Контекст плагина отдаёт имя в Default, там версия ниже, и загрузка падает. Какое исключение получит статическая ссылка, документация не пишет; для `LoadFromAssemblyName` это `FileLoadException`. Решение: плагины собирают против контракта не новее, чем у хоста. Trade-off: если оставить в `AssemblyVersion` только major, плагин загрузится и на другой minor-версии. Платите тем, что плагин, вызвавший член, которого нет в копии хоста, получит `MissingMethodException` уже в работе.

2. **Выгрузка, которая не происходит.** Хост кэширует типы провайдеров в static словаре:
   ```csharp
   private static readonly Dictionary<string, Type> ProviderTypes = new(); // ❌ Type из плагина держит весь контекст
   ```
   Static поле, которое ведёт к типу из контекста, — первый пункт списка блокеров. Каждый hot reload создаёт новый контекст, старый не уходит, и память растёт на целый набор сборок за перезагрузку. Решение: не держать типы плагина в static-полях хоста, перед `Unload()` чистить кэши и отписываться от событий, а выгрузку проверять тестом с `WeakReference`.

3. **Изоляция не бесплатна.** Выигрыш: каждый плагин приносит свои версии зависимостей. Цена: каждый контекст грузит свои копии сборок, это память и время старта. Типы из двух контекстов не совпадают, поэтому границу пересекают только контракты из Default. Защиты нет ни от падения, ни от враждебного кода: ALC — не граница безопасности и надёжности. Для настоящей изоляции плагин запускают в отдельном процессе или контейнере.

## In Production

`OrdersApi` грузит платёжные плагины из папки `plugins/`. Проект `CardPaymentPlugin` ссылается на `Orders.Plugins.Abstractions` обычной project reference.

1. Build копирует `Orders.Plugins.Abstractions.dll` в папку плагина и записывает его в `.deps.json` плагина.
2. `AssemblyDependencyResolver` находит эту копию, и `PluginLoadContext.Load` грузит её в контекст плагина.
3. `CardPaymentProvider` теперь реализует `IPaymentProvider` из копии, а не тот, что лежит в Default.
4. Хост ищет провайдеров через `typeof(IPaymentProvider).IsAssignableFrom(t)` и не находит ни одного: для runtime это два разных типа.

Симптом: оплата картой не появляется среди способов оплаты, исключения при загрузке нет. Если такие объекты всё же встретятся в одном вызове, документация описывает типичное сообщение `Object of type 'X' cannot be converted to type 'X'`: оба типа названы одинаково.

Исправление — в `.csproj` плагина, как в tutorial по плагинам:

```xml
<PropertyGroup>
  <EnableDynamicLoading>true</EnableDynamicLoading>
</PropertyGroup>
<ItemGroup>
  <!-- ❌ BAD: <ProjectReference Include="..\Orders.Plugins.Abstractions\Orders.Plugins.Abstractions.csproj" /> -->
  <!-- ✅ GOOD: контракт не копируется в папку плагина -->
  <ProjectReference Include="..\Orders.Plugins.Abstractions\Orders.Plugins.Abstractions.csproj">
    <Private>false</Private>
    <ExcludeAssets>runtime</ExcludeAssets>
  </ProjectReference>
</ItemGroup>
```

`<Private>false</Private>` не даёт MSBuild скопировать DLL контракта, а `ExcludeAssets=runtime` делает то же для пакетов, на которые ссылается контракт. Копии в папке плагина нет, `Load` возвращает `null`, и `IPaymentProvider` приходит из Default. `EnableDynamicLoading` генерирует `.runtimeconfig.json` плагина и копирует NuGet-зависимости в его папку.

## Questions

> [!qard]- Чем `AssemblyVersion` отличается от `FileVersion` и версии NuGet-пакета, и почему в `AssemblyVersion` часто оставляют только major?
> В identity входит только `AssemblyVersion`, по ней runtime разрешает ссылки. `FileVersion` — версия файла для людей, `Version` — версия NuGet-пакета, `InformationalVersion` runtime не использует.
> Если `AssemblyVersion` не задана, SDK выводит её из `Version`, а `FileVersion` копирует из `AssemblyVersion`. С `AssemblyVersion` = `2.0.0.0` патч не меняет identity, и потребителю на .NET Framework не нужен redirect. В .NET это помогает в обратную сторону: плагин, собранный против 2.3.1, загрузится и с 2.3.0 у хоста.
> Цена: identity больше не показывает патч, поэтому `FileVersion` задают явно, а новый член из minor-версии может дать `MissingMethodException` у того, кто запустился со старой копией.

> [!qard]- Что такое binding redirect, и почему в .NET (Core) он не нужен?
> Это запись в `app.config`/`web.config` .NET Framework, которая отправляет диапазон старых версий strong-named сборки на одну новую.
> Framework по умолчанию требует точную версию, с которой собрана ссылка, иначе `FileLoadException` «manifest definition does not match». Desktop-сборки пишут redirects в выходной `app.config` сами, web-приложения получают только предупреждение.
> В .NET ALC держит одну версию на имя и принимает её, если она не ниже запрошенной. Redirects не нужны, но более низкая версия всё равно не загрузится.

> [!qard]- Где .NET ищет сборку при загрузке по имени, и почему DLL, скопированная в папку приложения, может не найтись?
> Default context ищет файл с этим именем в TPA, потом в `APP_PATHS`. TPA host строит при старте из `.deps.json` приложения и shared frameworks.
> `APP_PATHS` у большинства приложений пуст. Поэтому DLL, которой нет в `.deps.json`, не попадает в TPA, и default probing её не видит.
> Решение: ссылка в проекте или загрузка через свой ALC с `AssemblyDependencyResolver`.

> [!qard]- Как сделать систему плагинов, где у плагина своя версия зависимости, и как не сломать общий интерфейс?
> Каждый плагин грузится в свой `AssemblyLoadContext`. Его `Load` ищет зависимость через `AssemblyDependencyResolver` в `.deps.json` плагина, а если не нашёл, возвращает `null`, и сборка приходит из Default.
> Контракт должен приходить только из Default: тип из двух контекстов — два разных типа. Если DLL контракта лежит в папке плагина, хост не найдёт реализаций интерфейса. Поэтому в `.csproj` плагина у ссылки на контракт `Private=false` и `ExcludeAssets=runtime`.
> Цена: копии зависимостей в памяти, и это не граница безопасности: для чужого кода нужен отдельный процесс.

## Related

- [[CLR Execution]] — хаб: что такое сборка, ленивая загрузка, NU1605 и `MissingMethodException`, AppDomain.
- [[Programming/Runtime/index|Runtime & Memory]] — раздел с соседними заметками.
- [[CLR and JIT]] — host, `runtimeconfig.json` и roll-forward, Native AOT и trimming.
- [[Reflection]] — `Type`, `Activator.CreateInstance`.
- [[Memory Leaks]] — `WeakReference`, retention paths, поиск того, кто держит объект.
- [[Garbage Collection]] — как GC находит недостижимые объекты.

## References

- Microsoft Learn — Versioning and .NET libraries: https://learn.microsoft.com/en-us/dotnet/standard/library-guidance/versioning
- Microsoft Learn — Assembly versioning: https://learn.microsoft.com/en-us/dotnet/standard/assembly/versioning
- Microsoft Learn — Strong-named assemblies: https://learn.microsoft.com/en-us/dotnet/standard/assembly/strong-named
- dotnet/sdk — Microsoft.NET.GenerateAssemblyInfo.targets: https://github.com/dotnet/sdk/blob/main/src/Tasks/Microsoft.NET.Build.Tasks/targets/Microsoft.NET.GenerateAssemblyInfo.targets
- Microsoft Learn — Source Link included in the .NET SDK (.NET 8 breaking change): https://learn.microsoft.com/en-us/dotnet/core/compatibility/sdk/8.0/source-link
- Microsoft Learn — MSBuild reference for .NET SDK projects: https://learn.microsoft.com/en-us/dotnet/core/project-sdk/msbuild-props
- Microsoft Learn — NuGet pack and restore as MSBuild targets: https://learn.microsoft.com/en-us/nuget/reference/msbuild-targets
- Microsoft Learn — How the runtime locates assemblies (.NET Framework): https://learn.microsoft.com/en-us/dotnet/framework/deployment/how-the-runtime-locates-assemblies
- Microsoft Learn — Redirecting assembly versions: https://learn.microsoft.com/en-us/dotnet/framework/configure-apps/redirect-assembly-versions
- Microsoft Learn — Enable or disable autogenerated binding redirects: https://learn.microsoft.com/en-us/dotnet/framework/configure-apps/how-to-enable-and-disable-automatic-binding-redirection
- Microsoft Learn — Manifest definition does not match the assembly reference: https://learn.microsoft.com/en-us/previous-versions/troubleshoot/dotnet/framework/manifest-definitions-do-not-match-reference
- Microsoft Learn (archive) — The located assembly's manifest definition does not match the assembly reference: https://learn.microsoft.com/en-us/archive/blogs/junfeng/the-located-assemblys-manifest-definition-with-name-xxx-dll-does-not-match-the-assembly-reference
- Microsoft Learn — SYSLIB0005: https://learn.microsoft.com/en-us/dotnet/fundamentals/syslib-diagnostics/syslib0005
- Microsoft Learn — FileLoadException: https://learn.microsoft.com/en-us/dotnet/api/system.io.fileloadexception
- Microsoft Learn — dotnet publish: https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-publish
- Microsoft Learn — Default probing: https://learn.microsoft.com/en-us/dotnet/core/dependency-loading/default-probing
- dotnet/sdk — Runtime configuration files spec: https://github.com/dotnet/sdk/blob/main/documentation/specs/runtime-configuration-file.md
- Microsoft Learn — .NET distribution packaging: https://learn.microsoft.com/en-us/dotnet/core/distribution-packaging
- Microsoft Learn — .NET application publishing overview: https://learn.microsoft.com/en-us/dotnet/core/deploying/
- dotnet/runtime — Host probing design: https://github.com/dotnet/runtime/blob/main/docs/design/features/host-probing.md
- Microsoft Learn — Managed assembly loading algorithm: https://learn.microsoft.com/en-us/dotnet/core/dependency-loading/loading-managed
- Microsoft Learn — About AssemblyLoadContext: https://learn.microsoft.com/en-us/dotnet/core/dependency-loading/understanding-assemblyloadcontext
- Microsoft Learn — AssemblyLoadContext.Load: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.loader.assemblyloadcontext.load
- Microsoft Learn — AssemblyLoadContext.LoadFromAssemblyName: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.loader.assemblyloadcontext.loadfromassemblyname
- Microsoft Learn — AssemblyLoadContext constructors: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.loader.assemblyloadcontext.-ctor
- Microsoft Learn — AssemblyLoadContext.Unload: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.loader.assemblyloadcontext.unload
- Microsoft Learn — AssemblyDependencyResolver.ResolveAssemblyToPath: https://learn.microsoft.com/en-us/dotnet/api/system.runtime.loader.assemblydependencyresolver.resolveassemblytopath
- Microsoft Learn — Create a .NET application with plugins: https://learn.microsoft.com/en-us/dotnet/core/tutorials/creating-app-with-plugin-support
- Microsoft Learn — How to use and debug assembly unloadability: https://learn.microsoft.com/en-us/dotnet/standard/assembly/unloadability
- Microsoft Learn — Native AOT deployment: https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/
