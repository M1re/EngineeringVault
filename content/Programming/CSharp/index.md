---
publish: true
aliases:
  - Programming/CSharp/CSharp Fundamentals
  - Programming/CSharp/CSharp Type System
  - Programming/CSharp/CSharp Language Features
title: C#
created: 2026-12-11T09:01:06.217Z
modified: 2026-12-13T14:49:53.824Z
published: 2026-12-13T14:49:53.824Z
tags:
  - FolderNote
banner: https://media1.giphy.com/media/v1.Y2lkPTc5MGI3NjExNTQxdTBib2JiZm05dWoxNnBiZzdsZnkyaW5pN3dvc3Uza3NoYjRmZSZlcD12MV9pbnRlcm5hbF9naWZfYnlfaWQmY3Q9Zw/wkXjVGhDMLMRkFmd6E/giphy.gif
color: "#8b5cf6"
order: 1
banner_y: 0.48
---

> [!abstract] Overview
> C# — язык всего .NET-кода в этом vault. Сквозной вопрос топика: что решает компилятор при сборке, а что runtime при выполнении. Сначала основы: встроенные типы, преобразования, строки, enum, параметры, массивы и итераторы. Затем моделирование: свойства, classes и structs, const и readonly, наследование, интерфейсы, records, равенство и hashing. Потом надёжность и абстракции: исключения, nullable reference types, generics. В конце — функциональный C#: делегаты, extension methods, LINQ, pattern matching, лямбды, коллекции и source generators. Порядок списка ниже — порядок чтения.

## Contents

<div class="fd"><div class="fd-total" style="--fd-rgb: 63, 182, 168;"><div class="fd-cap"><span>2/30 done</span><span>7%</span></div><div class="fd-bar"><div class="fd-fill" style="width: 6.67%;"></div><div class="fd-fill-wip" style="width: 73.33%;"></div></div><div class="fd-legend"><span class="fd-lg done">2 done</span><span class="fd-lg wip">22 in progress</span><span class="fd-lg new">6 new</span></div></div><ul class="fd-list"><li class="fd-item"><a aria-label="Variables and Built-in Types" data-tooltip-position="top" href="Programming/CSharp/Variables and Built-in Types.md" class="internal-link">Variables and Built-in Types</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Type Conversions" data-tooltip-position="top" href="Programming/CSharp/Type Conversions.md" class="internal-link">Type Conversions</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Strings and StringBuilder" data-tooltip-position="top" href="Programming/CSharp/Strings and StringBuilder.md" class="internal-link">Strings and StringBuilder</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Arrays and Iterators" data-tooltip-position="top" href="Programming/CSharp/Arrays and Iterators.md" class="internal-link">Arrays and Iterators</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Parameters" data-tooltip-position="top" href="Programming/CSharp/Parameters.md" class="internal-link">Parameters</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Enums" data-tooltip-position="top" href="Programming/CSharp/Enums.md" class="internal-link">Enums</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Classes and Structs" data-tooltip-position="top" href="Programming/CSharp/Classes and Structs.md" class="internal-link">Classes and Structs</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Properties and Access Modifiers" data-tooltip-position="top" href="Programming/CSharp/Properties and Access Modifiers.md" class="internal-link">Properties and Access Modifiers</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Const vs Readonly" data-tooltip-position="top" href="Programming/CSharp/Const vs Readonly.md" class="internal-link">Const vs Readonly</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Inheritance and Polymorphism" data-tooltip-position="top" href="Programming/CSharp/Inheritance and Polymorphism.md" class="internal-link">Inheritance and Polymorphism</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Interfaces vs Abstract Classes" data-tooltip-position="top" href="Programming/CSharp/Interfaces vs Abstract Classes.md" class="internal-link">Interfaces vs Abstract Classes</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Records" data-tooltip-position="top" href="Programming/CSharp/Records.md" class="internal-link">Records</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Equality and Hashing" data-tooltip-position="top" href="Programming/CSharp/Equality and Hashing.md" class="internal-link">Equality and Hashing</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Exceptions" data-tooltip-position="top" href="Programming/CSharp/Exceptions.md" class="internal-link">Exceptions</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Nullable Reference Types" data-tooltip-position="top" href="Programming/CSharp/Nullable Reference Types.md" class="internal-link">Nullable Reference Types</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Generics" data-tooltip-position="top" href="Programming/CSharp/Generics.md" class="internal-link">Generics</a><span class="fd-pill done">Done</span></li><li class="fd-item"><a aria-label="Delegates and Events" data-tooltip-position="top" href="Programming/CSharp/Delegates and Events.md" class="internal-link">Delegates and Events</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Extension Methods" data-tooltip-position="top" href="Programming/CSharp/Extension Methods.md" class="internal-link">Extension Methods</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="LINQ" data-tooltip-position="top" href="Programming/CSharp/LINQ.md" class="internal-link">LINQ</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Pattern Matching" data-tooltip-position="top" href="Programming/CSharp/Pattern Matching.md" class="internal-link">Pattern Matching</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Lambdas and Closures" data-tooltip-position="top" href="Programming/CSharp/Lambdas and Closures.md" class="internal-link">Lambdas and Closures</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Collections Internals" data-tooltip-position="top" href="Programming/CSharp/Collections Internals.md" class="internal-link">Collections Internals</a><span class="fd-pill done">Done</span></li><li class="fd-item"><a aria-label="Immutable Collections" data-tooltip-position="top" href="Programming/CSharp/Immutable Collections.md" class="internal-link">Immutable Collections</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Source Generators" data-tooltip-position="top" href="Programming/CSharp/Source Generators.md" class="internal-link">Source Generators</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Globalization and ICU" data-tooltip-position="top" href="Programming/CSharp/Globalization and ICU.md" class="internal-link">Globalization and ICU</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Text Encoding" data-tooltip-position="top" href="Programming/CSharp/Text Encoding.md" class="internal-link">Text Encoding</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Generic Math" data-tooltip-position="top" href="Programming/CSharp/Generic Math.md" class="internal-link">Generic Math</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Expression Trees" data-tooltip-position="top" href="Programming/CSharp/Expression Trees.md" class="internal-link">Expression Trees</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Specialized Collections" data-tooltip-position="top" href="Programming/CSharp/Specialized Collections.md" class="internal-link">Specialized Collections</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="High-Performance Collection APIs" data-tooltip-position="top" href="Programming/CSharp/High-Performance Collection APIs.md" class="internal-link">High-Performance Collection APIs</a><span class="fd-pill new">New</span></li></ul><style>
.fd { margin: 0.5rem 0 1rem; }
.fd-total { margin-bottom: 1rem; }
.fd-cap { display: flex; justify-content: space-between; font-size: 0.76rem; color: var(--text-muted, #9ca3af); margin-bottom: 6px; }
.fd-bar { height: 8px; background: rgba(128, 128, 128, 0.22); border-radius: 999px; overflow: hidden; display: flex; }
.fd-fill { height: 100%; background: rgb(var(--fd-rgb, 63,182,168)); }
.fd-fill-wip { height: 100%; background: rgba(var(--fd-rgb, 63,182,168), 0.4); }
.fd-legend { display: flex; flex-wrap: wrap; gap: 0.9rem; margin-top: 6px; font-size: 0.72rem; color: var(--text-muted, #9ca3af); }
.fd-lg { display: inline-flex; align-items: center; gap: 0.4em; }
.fd-lg::before { content: ""; width: 8px; height: 8px; border-radius: 999px; background: var(--dot, currentColor); }
.fd-lg.done { --dot: rgb(63, 182, 168); }
.fd-lg.wip { --dot: rgba(63, 182, 168, 0.45); }
.fd-lg.new { --dot: rgba(128, 128, 128, 0.5); }
.fd-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 0.75rem; }
.fd-card { position: relative; border: 1px solid rgba(128, 128, 128, 0.22) !important; border-radius: 8px; padding: 0.8rem 0.9rem; background: transparent !important; transition: border-color 120ms, background-color 120ms; }
.fd-card:hover { border-color: rgba(var(--fd-rgb), 0.55) !important; background: rgba(var(--fd-rgb), 0.08) !important; }
.fd-card-head { display: flex; align-items: center; gap: 0.5rem; }
.fd-icon { display: flex; color: rgb(var(--fd-rgb)); }
.fd-icon svg { width: 20px; height: 20px; }
.fd-name { font-weight: 600; font-size: 0.92rem; color: rgb(var(--fd-rgb)); }
.fd-card-cap { display: flex; justify-content: space-between; font-size: 0.72rem; color: var(--text-muted, #9ca3af); margin: 0.55rem 0 0.3rem; }
.fd-card .fd-fill { background: rgb(var(--fd-rgb)); }
.fd-card .fd-fill-wip { background: rgba(var(--fd-rgb), 0.4); }
.fd-link { position: absolute; inset: 0; }
.fd-link a { position: absolute; inset: 0; font-size: 0; background: none !important; }
.fd-list { list-style: none; margin: 1rem 0 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.fd-item { display: flex; align-items: center; justify-content: space-between; gap: 0.6rem; padding: 0.35rem 0.5rem; border-radius: 6px; }
.fd-item:hover { background: rgba(128, 128, 128, 0.08); }
.fd-pill { font-size: 0.68rem; padding: 0.12em 0.6em; border-radius: 999px; white-space: nowrap; }
.fd-pill.done { background: rgba(63, 182, 168, 0.18); color: #3fb6a8; }
.fd-pill.wip { background: rgba(63, 182, 168, 0.10); color: #7fd0c6; }
.fd-pill.new { background: rgba(128, 128, 128, 0.15); color: var(--text-muted, #9ca3af); }
.fd-empty { opacity: 0.6; font-size: 0.9rem; }
</style></div>
