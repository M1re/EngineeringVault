---
publish: true
title: System Design
created: 2026-12-10T15:20:01.155Z
modified: 2026-12-10T15:20:01.155Z
published: 2026-12-10T15:20:01.155Z
tags:
  - FolderNote
banner: attachments/banners/aurora.svg
color: "#f59e0b"
icon: building-2
order: 4
---

> [!abstract] Scope
> _Sub-topic of [[Architecture/index|Architecture]]. Overview coming._

## Contents

<div class="fd"><div class="fd-total" style="--fd-rgb: 63, 182, 168;"><div class="fd-cap"><span>0/10 done</span><span>0%</span></div><div class="fd-bar"><div class="fd-fill" style="width: 0%;"></div><div class="fd-fill-wip" style="width: 0%;"></div></div><div class="fd-legend"><span class="fd-lg done">0 done</span><span class="fd-lg wip">0 in progress</span><span class="fd-lg new">10 new</span></div></div><ul class="fd-list"><li class="fd-item"><a aria-label="System Design" data-tooltip-position="top" href="Architecture/SystemDesign/System Design.md" class="internal-link">System Design</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Back-of-the-Envelope Estimation" data-tooltip-position="top" href="Architecture/SystemDesign/Back-of-the-Envelope Estimation.md" class="internal-link">Back-of-the-Envelope Estimation</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Scaling and Load Balancing" data-tooltip-position="top" href="Architecture/SystemDesign/Scaling and Load Balancing.md" class="internal-link">Scaling and Load Balancing</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Sharding and Replication" data-tooltip-position="top" href="Architecture/SystemDesign/Sharding and Replication.md" class="internal-link">Sharding and Replication</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Consistent Hashing" data-tooltip-position="top" href="Architecture/SystemDesign/Consistent Hashing.md" class="internal-link">Consistent Hashing</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Rate Limiting" data-tooltip-position="top" href="Architecture/SystemDesign/Rate Limiting.md" class="internal-link">Rate Limiting</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="API Gateway" data-tooltip-position="top" href="Architecture/SystemDesign/API Gateway.md" class="internal-link">API Gateway</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Availability" data-tooltip-position="top" href="Architecture/SystemDesign/Availability.md" class="internal-link">Availability</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Multi-Tenancy" data-tooltip-position="top" href="Architecture/SystemDesign/Multi-Tenancy.md" class="internal-link">Multi-Tenancy</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="CDN" data-tooltip-position="top" href="Architecture/SystemDesign/CDN.md" class="internal-link">CDN</a><span class="fd-pill new">New</span></li></ul><style>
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
