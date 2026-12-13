# Verification protocol (zero fabrication)

Read this whenever writing or reviewing a concept note. The bar: **a reader can trust every
sentence.** A confident-sounding wrong fact is worse than an admitted gap.

## The one rule

Every **specific factual claim** must be either (a) traceable to a primary source, or
(b) explicitly marked unverified. No exceptions, no "probably", no confident guessing.

Specific factual claims include: numbers and thresholds, default values, API/method/flag names and
signatures, config keys, protocol/standard behaviour, version-specific behaviour, complexity
figures, benchmark results, historical dates, "X was introduced in version Y".

## Sources, in order of trust

1. The **primary source**: the RFC, language/runtime spec, official library/API docs, the standard,
   or the canonical paper/book.
2. Well-established, uncontroversial knowledge you are certain of (e.g. "TCP is connection-oriented").
3. Nothing else. Blog posts, memory of a blog post, or "I think it's around…" are **not** sources.

If a claim is version-specific, niche, or you feel the faintest doubt → go to level 1 (fetch/read
the actual doc) or mark it unverified. Never upgrade a level-2 hunch into a stated fact.

## Never invent

- API signatures, method names, flags, config keys, or enum values you have not confirmed exist.
- Numbers: latencies, sizes, limits, percentages, Big-O, "N× faster".
- Version/date claims ("added in .NET 8", "since HTTP/2").
- Quotes, citations, or references to docs/sections that may not exist.

## When you can't verify

Prefer **omit** over guess. If the point matters, write it honestly:

```md
> [!warning] Unverified
> The exact default here is uncertain — confirm against <primary source> before relying on it.
```

## Pre-publish checklist (the `reviewer` subagent runs this)

Accuracy
- [ ] Every number / API / flag / version claim is traceable to a primary source, or flagged `Unverified`.
- [ ] No invented signatures, enum values, or config keys.
- [ ] Version-specific claims name the version and match the source.

Completeness & depth (the whole mechanism, not just each sentence)
- [ ] Multi-step mechanisms and lookup / precedence / fallback **orders** are verified **as a whole**
      against a primary source (docs or runtime/reference source), not step-by-step in isolation. An
      individually-true step can still be misplaced or have a step omitted between it and the next.
- [ ] No important mechanism, nuance, number, or edge case a **senior / tech lead** is expected to
      know is omitted or hand-waved. Naming a concept without explaining how it actually works is a gap.
- [ ] Nothing beyond that: details few tech leads know or get asked go to a deeper note. The note fits
      the length budget in the `note-writer` skill.
- [ ] Nothing reads as plausible-but-unconfirmed. Subtly wrong detail erodes trust more than an
      admitted gap — if you cannot confirm it, verify it or cut it.

Depth & honesty
- [ ] The topic is covered from the basics to advanced. Each section opens with its question or
      problem and explains the **mechanism** (what/when/who/on-failure), not a restated summary.
- [ ] "Pitfalls & Trade-offs" is numbered and states real **costs and failure modes** with a code
      snippet or scenario per item, not benefits only.
- [ ] "In Production" gives a working example from a real system: real domain code, bad version and
      fix, plus the symptom. No foo/bar.
- [ ] "Questions" are interview cards (`> [!qard]-`) answered the way a senior answers: the direct
      answer, the mechanism, the trade-off.

Form
- [ ] Every code fence declares a language; snippets are correct and minimal.
- [ ] Reads dry and concrete on first read (see the `note-writer` Writing standard). Terms/acronyms
      grounded before use (no ungrounded "L1/L2/L3", "TLB"); no number-dumping. At most one analogy
      per section, followed by the exact mechanism; no flavour labels, abstract-category filler, mid-sentence hedges, or off-topic comparisons — state
      the literal mechanism. Concrete nouns, not vague pronouns ("the thread", not "it"); every
      sentence carries one concrete step, none only restating, decorating, or forward-pointing.
- [ ] Required sections present and in order (see `Vault/Templates/Concept Note.md`).
- [ ] Body in Russian, technical terms and headings in English; version notes as text ("(.NET 8+)").

Repo hygiene
- [ ] No personal/private data (names, employers, emails, internal URLs, secrets).
- [ ] Tags are thematic (concepts, not the folder path); ≥1 `[[wikilink]]` to a neighbour.
