---
publish: true
title: Messaging
created: 2026-12-10T15:20:01.154Z
modified: 2026-12-10T15:20:01.154Z
published: 2026-12-10T15:20:01.154Z
tags:
  - FolderNote
banner: attachments/banners/aurora.svg
color: "#f59e0b"
icon: building-2
order: 2
---

> [!abstract] Scope
> _Sub-topic of [[Architecture/index|Architecture]]. Overview coming._

## Contents

<div class="fd"><div class="fd-total" style="--fd-rgb: 63, 182, 168;"><div class="fd-cap"><span>0/11 done</span><span>0%</span></div><div class="fd-bar"><div class="fd-fill" style="width: 0%;"></div><div class="fd-fill-wip" style="width: 0%;"></div></div><div class="fd-legend"><span class="fd-lg done">0 done</span><span class="fd-lg wip">0 in progress</span><span class="fd-lg new">11 new</span></div></div><ul class="fd-list"><li class="fd-item"><a aria-label="Messaging" data-tooltip-position="top" href="Architecture/AsyncMessaging/Messaging.md" class="internal-link">Messaging</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Queues vs Topics" data-tooltip-position="top" href="Architecture/AsyncMessaging/Queues vs Topics.md" class="internal-link">Queues vs Topics</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Delivery Guarantees" data-tooltip-position="top" href="Architecture/AsyncMessaging/Delivery Guarantees.md" class="internal-link">Delivery Guarantees</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Message Ordering" data-tooltip-position="top" href="Architecture/AsyncMessaging/Message Ordering.md" class="internal-link">Message Ordering</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Dead Letter Queues" data-tooltip-position="top" href="Architecture/AsyncMessaging/Dead Letter Queues.md" class="internal-link">Dead Letter Queues</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Kafka" data-tooltip-position="top" href="Architecture/AsyncMessaging/Kafka.md" class="internal-link">Kafka</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Kafka Delivery" data-tooltip-position="top" href="Architecture/AsyncMessaging/Kafka Delivery.md" class="internal-link">Kafka Delivery</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="RabbitMQ" data-tooltip-position="top" href="Architecture/AsyncMessaging/RabbitMQ.md" class="internal-link">RabbitMQ</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Cloud Brokers" data-tooltip-position="top" href="Architecture/AsyncMessaging/Cloud Brokers.md" class="internal-link">Cloud Brokers</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="MassTransit" data-tooltip-position="top" href="Architecture/AsyncMessaging/MassTransit.md" class="internal-link">MassTransit</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Schema Evolution" data-tooltip-position="top" href="Architecture/AsyncMessaging/Schema Evolution.md" class="internal-link">Schema Evolution</a><span class="fd-pill new">New</span></li></ul><style>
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
