---
banner: "https://media1.giphy.com/media/v1.Y2lkPTc5MGI3NjExNTQxdTBib2JiZm05dWoxNnBiZzdsZnkyaW5pN3dvc3Uza3NoYjRmZSZlcD12MV9pbnRlcm5hbF9naWZfYnlfaWQmY3Q9Zw/wkXjVGhDMLMRkFmd6E/giphy.gif"
title: C#
color: "#8b5cf6"
tags:
  - FolderNote
publish: true
order: 1
aliases:
  - Programming/CSharp/CSharp Fundamentals
  - Programming/CSharp/CSharp Type System
  - Programming/CSharp/CSharp Language Features
banner_y: 0.48
---

> [!abstract] Overview
> C# — язык всего .NET-кода в этом vault. Сквозной вопрос топика: что решает компилятор при сборке, а что runtime при выполнении. Сначала основы: встроенные типы, преобразования, строки, enum, параметры, массивы и итераторы. Затем моделирование: свойства, classes и structs, const и readonly, наследование, интерфейсы, records, равенство и hashing. Потом надёжность и абстракции: исключения, nullable reference types, generics. В конце — функциональный C#: делегаты, extension methods, LINQ, pattern matching, лямбды, коллекции и source generators. Порядок списка ниже — порядок чтения.

## Contents

```datacorejsx
return function FolderDashboard() {
  const cur = dc.useCurrentFile();
  const dir = (cur?.$path || "").split("/").slice(0, -1).join("/");
  const prefix = dir ? dir + "/" : "";

  const firstString = (v) =>
    Array.isArray(v) ? (v.length ? String(v[0]).trim() : "") : (v == null ? "" : String(v).trim());
  const hasTag = (p, t) => (p.$tags ?? []).some((x) => String(x).replace(/^#/, "") === t);
  const isMeta = (p) => hasTag(p, "MetricsIgnore");
  // Three-state status. Legacy "creation"/"created" and anything unknown fall back to "new".
  const statusOf = (p) => {
    const s = firstString(p.value("status")).toLowerCase();
    if (s === "done") return "done";
    if (s === "in-progress" || s === "in progress" || s === "wip") return "in-progress";
    return "new";
  };
  const hexToRgbTriple = (v) => {
    let h = firstString(v).replace(/^#/, "");
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
    const n = parseInt(h, 16);
    return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
  };
  const ICONS = {
    "code-2": `<path d="m18 16 4-4-4-4"/><path d="m6 8-4 4 4 4"/><path d="m14.5 4-5 16"/>`,
    "brain-circuit": `<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M9 13a4.5 4.5 0 0 0 3-4"/><path d="M12 13h4"/><path d="M12 18h6a2 2 0 0 1 2 2v1"/><path d="M12 8h8"/><path d="M16 8V5a2 2 0 0 1 2-2"/>`,
    network: `<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/><path d="M12 12V8"/>`,
    "flask-round": `<path d="M10 2v6.292a7 7 0 1 0 4 0V2"/><path d="M5 15h14"/><path d="M8.5 2h7"/>`,
    database: `<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5V19A9 3 0 0 0 21 19V5"/><path d="M3 12A9 3 0 0 0 21 12"/>`,
    "building-2": `<path d="M10 12h4"/><path d="M10 8h4"/><path d="M14 21v-3a2 2 0 0 0-4 0v3"/><path d="M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2"/><path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/>`,
    lock: `<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>`,
    cloud: `<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>`,
    "area-chart": `<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M7 11.207a.5.5 0 0 1 .146-.353l2-2a.5.5 0 0 1 .708 0l3.292 3.292a.5.5 0 0 0 .708 0l4.292-4.292a.5.5 0 0 1 .854.353V16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1z"/>`,
    folder: `<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>`,
  };
  const wrapSvg = (inner) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;

  const all = dc.useQuery("@page");
  const under = all.filter((p) => prefix && p.$path.startsWith(prefix) && p.$path !== cur?.$path && !isMeta(p));

  const r2 = (n) => Math.round(n * 100) / 100;
  const progress = (base) => {
    let total = 0, done = 0, wip = 0;
    for (const p of under) {
      if (!p.$path.startsWith(base + "/") || hasTag(p, "FolderNote")) continue;
      total++;
      const st = statusOf(p);
      if (st === "done") done++;
      else if (st === "in-progress") wip++;
    }
    const neu = total - done - wip;
    return {
      total, done, wip, neu,
      pct: total ? Math.round((done / total) * 100) : 0,
      donePct: total ? r2((done / total) * 100) : 0,
      wipPct: total ? r2((wip / total) * 100) : 0,
    };
  };

  const childFolders = [];
  const directNotes = [];
  for (const p of under) {
    const parts = p.$path.slice(prefix.length).split("/");
    if (hasTag(p, "FolderNote") && parts.length === 2 && /^index.md$/i.test(parts[1])) {
      childFolders.push(p);
    } else if (!hasTag(p, "FolderNote") && parts.length === 1) {
      directNotes.push(p);
    }
  }

  const cards = childFolders
    .map((fn) => {
      const childDir = prefix + fn.$path.slice(prefix.length).split("/")[0];
      return {
        fn,
        title: firstString(fn.value("title")) || childDir.split("/").pop(),
        order: (() => { const n = Number(firstString(fn.value("order"))); return Number.isFinite(n) ? n : 1e9; })(),
        rgb: hexToRgbTriple(fn.value("color")) || "125, 125, 125",
        iconSvg: wrapSvg(ICONS[firstString(fn.value("icon"))] ?? ICONS.folder),
        ...progress(childDir),
      };
    })
    .sort((a, b) => a.order - b.order || String(a.title).localeCompare(String(b.title)));

  // From simple to complex: sort by frontmatter `order`, then by name.
  const ordOf = (v) => { const n = Number(Array.isArray(v) ? v[0] : v); return Number.isFinite(n) ? n : 1e9; };
  const notes = [...directNotes].sort((a, b) => ordOf(a.value("order")) - ordOf(b.value("order")) || String(a.$name || "").localeCompare(String(b.$name || "")));

  let oTotal = 0, oDone = 0, oWip = 0;
  for (const p of under) {
    if (hasTag(p, "FolderNote")) continue;
    oTotal++;
    const st = statusOf(p);
    if (st === "done") oDone++;
    else if (st === "in-progress") oWip++;
  }
  const oNeu = oTotal - oDone - oWip;
  const oPct = oTotal ? Math.round((oDone / oTotal) * 100) : 0;
  const oDonePct = oTotal ? r2((oDone / oTotal) * 100) : 0;
  const oWipPct = oTotal ? r2((oWip / oTotal) * 100) : 0;

  const PILL = { done: ["done", "Done"], "in-progress": ["wip", "In progress"], "new": ["new", "New"] };

  const CSS = `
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
`;

  return (
    <div class="fd">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      {oTotal > 0 ? (
        <div class="fd-total" style={{ "--fd-rgb": "63, 182, 168" }}>
          <div class="fd-cap"><span>{oDone}/{oTotal} done</span><span>{oPct}%</span></div>
          <div class="fd-bar">
            <div class="fd-fill" style={{ width: `${oDonePct}%` }} />
            <div class="fd-fill-wip" style={{ width: `${oWipPct}%` }} />
          </div>
          <div class="fd-legend">
            <span class="fd-lg done">{oDone} done</span>
            <span class="fd-lg wip">{oWip} in progress</span>
            <span class="fd-lg new">{oNeu} new</span>
          </div>
        </div>
      ) : null}
      {cards.length ? (
        <div class="fd-grid">
          {cards.map((c) => (
            <div class="fd-card" style={{ "--fd-rgb": c.rgb }}>
              <div class="fd-card-head">
                <span class="fd-icon" dangerouslySetInnerHTML={{ __html: c.iconSvg }} />
                <span class="fd-name">{c.title}</span>
              </div>
              <div class="fd-card-cap"><span>{c.done}/{c.total} done</span><span>{c.pct}%</span></div>
              <div class="fd-bar">
                <div class="fd-fill" style={{ width: `${c.donePct}%` }} />
                <div class="fd-fill-wip" style={{ width: `${c.wipPct}%` }} />
              </div>
              <span class="fd-link"><dc.Link link={c.fn.$link} /></span>
            </div>
          ))}
        </div>
      ) : null}
      {notes.length ? (
        <ul class="fd-list">
          {notes.map((p) => {
            const [cls, label] = PILL[statusOf(p)];
            return (
              <li class="fd-item">
                <dc.Link link={p.$link} />
                <span class={`fd-pill ${cls}`}>{label}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {!cards.length && !notes.length ? <div class="fd-empty">Empty — add notes or sub-topics here.</div> : null}
    </div>
  );
}

```
