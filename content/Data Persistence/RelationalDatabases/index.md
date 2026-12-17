---
publish: true
aliases:
  - Data Persistence/RelationalDatabases/Relational Databases
title: Relational Databases
created: 2026-12-10T15:20:01.151Z
modified: 2026-12-14T13:45:19.375Z
published: 2026-12-14T13:45:19.375Z
tags:
  - FolderNote
banner: attachments/banners/aurora.svg
color: "#14b8a6"
icon: database
order: 1
---

> [!abstract] Scope
> _Sub-topic of [[Data Persistence/index|Data Persistence]]. Overview coming._

## Contents

<div class="fd"><div class="fd-total" style="--fd-rgb: 63, 182, 168;"><div class="fd-cap"><span>2/18 done</span><span>11%</span></div><div class="fd-bar"><div class="fd-fill" style="width: 11.11%;"></div><div class="fd-fill-wip" style="width: 0%;"></div></div><div class="fd-legend"><span class="fd-lg done">2 done</span><span class="fd-lg wip">0 in progress</span><span class="fd-lg new">16 new</span></div></div><ul class="fd-list"><li class="fd-item"><a aria-label="SQL Basics" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/SQL Basics.md" class="internal-link">SQL Basics</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Aggregation" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Aggregation.md" class="internal-link">Aggregation</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Joins" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Joins.md" class="internal-link">Joins</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Subqueries" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Subqueries.md" class="internal-link">Subqueries</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Window Functions and CTE" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Window Functions and CTE.md" class="internal-link">Window Functions and CTE</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Data Modification" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Data Modification.md" class="internal-link">Data Modification</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Constraints" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Constraints.md" class="internal-link">Constraints</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Normalization" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Normalization.md" class="internal-link">Normalization</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Indexes" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Indexes.md" class="internal-link">Indexes</a><span class="fd-pill done">Done</span></li><li class="fd-item"><a aria-label="Query Plans" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Query Plans.md" class="internal-link">Query Plans</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Transactions and Isolation Levels" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Transactions and Isolation Levels.md" class="internal-link">Transactions and Isolation Levels</a><span class="fd-pill done">Done</span></li><li class="fd-item"><a aria-label="Locking and MVCC" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Locking and MVCC.md" class="internal-link">Locking and MVCC</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Schema Changes" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Schema Changes.md" class="internal-link">Schema Changes</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Special Indexes" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Special Indexes.md" class="internal-link">Special Indexes</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Columnstore Indexes" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Columnstore Indexes.md" class="internal-link">Columnstore Indexes</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Heaps" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Heaps.md" class="internal-link">Heaps</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Index Maintenance" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Index Maintenance.md" class="internal-link">Index Maintenance</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Distributed Transactions" data-tooltip-position="top" href="Data Persistence/RelationalDatabases/Distributed Transactions.md" class="internal-link">Distributed Transactions</a><span class="fd-pill new">New</span></li></ul><style>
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
