---
name: note-writer
description: Use when creating or editing technical concept notes in this Engineering Vault knowledge base (files under Vault/). Provides the methodology for writing notes at senior / tech lead depth — from the basics to advanced topics, mechanics, trade-offs, and interview questions — in the vault's required format. Trigger for tasks like "write a note on X", "expand this note", "document this concept", or any editing of Vault/*.md concept notes.
---

# Note Writer

## Purpose and reader

The vault is the author's study guide. A note must let the reader **think at senior / tech lead
level** about the topic and **pass an interview** on it. The reader finishes the note understanding
how the thing works, where it breaks, and how to answer questions about it.

- **Reader:** an engineer moving to senior / tech lead. Cover the topic **from the basics to
  advanced**, but keep only what a typical senior / tech lead **knows, uses at work, or gets asked
  in an interview**. Deep internals (spec sections, compiler/runtime plumbing, OS I/O details) go to
  a deeper note or are dropped. A note must be learnable for an interview in one sitting.
- **Goal of every note:** the vault serves two uses — preparing for senior interviews and coming back
  to it at work as a reference. After reading a note, the reader can **explain its concept out loud
  in 5–7 minutes with an example** (a real scenario or a short code snippet) and answer follow-up
  questions. Whatever does not fit into that talk belongs in a deeper note.
- **Stack:** C# / .NET by default. Use another language only when the topic is not about .NET.
- **Language:** the note body and `summary` are in **Russian**. Technical terms stay in **English**
  (`Thread Pool`, `state machine`, `deadlock`, `ConfigureAwait`). Frontmatter `title`, all `##`/`###`
  headings, code, and code comments for identifiers stay in English. Explanatory code comments are
  in Russian. A term is written the way developers say it aloud, not as the Russian docs translate
  it: `stack frame`, not «кадр стека»; «JIT инлайнит», not «встраивает». The word list and the
  validator check: [`references/terminology.md`](references/terminology.md).
- **How this reader learns** — the patterns, examples, and anti-patterns in
  [`references/reader-profile.md`](references/reader-profile.md). Read it before drafting.

## Note shape: Section → Topic → Note

- There are **no hub notes**. A section (`Programming`) holds topics (`C#`, `Concurrency`); a topic is
  a folder whose notes are all ordinary notes.
- The topic's big picture is its **overview** at the top of the topic's `index.md`: **at most 100
  words** — what the topic is, how its notes connect, the reading order. It never retells a note.
- A part of a note that needs real depth (`ValueTask`, `ConfigureAwait`) gets **its own note**. The
  broader note says it in a sentence or two and links to it; no note retells another.
- Every note follows `Vault/Templates/Concept Note.md`.
- **Title style (one for the whole vault):** the term itself in 1–2 words, Title Case (`Vector Search`,
  `Query Rewriting`). No "and"-pairs, "in …", "at Scale", "How …"; no tool names (pgvector, .NET) unless the
  note is about that tool. Prefix "LLM" only when the bare word is too broad (`LLM Security`).
- **Order: from simple to complex.** Each note and folder-note has `order` (integer); Explorer and the
  dashboards sort by it, from basic to advanced.

## Length budget

- **One hard limit: at most 1,000 words of prose in the topic sections** — the 5–7 minute talk. No
  limit on the number of sections, but every section answers its own interview question; a piece
  without one is not a section. An easy topic is simply shorter. 4–6 question cards.
- `npm run validate` warns when a note's topic-section prose is over 1,000 words, and fails a `done`
  note longer than 350 lines before `## Related` (a safety net for the tail, which has no word limit).
- **Code, diagrams and interactive elements are outside the budget:** every fenced block (code,
  ```mermaid, ```viz) and the one paragraph that introduces it count toward neither the line budget
  nor the 1,000-word talk. They show the mechanism, so keep them when you cut prose; keep code few
  and short all the same (one idea per snippet). `npm run validate` skips them when it counts.
- Fit the budget by choosing fewer topics, never by squeezing an explanation or dropping a step of a
  mechanism.

## Section pattern

After the `> [!summary]`, the body is a run of topical sections with short English noun-phrase
headers (`## Thread Pool`, `### Context Switching`), ordered from the basics to advanced. Each
section reads like a senior explaining it to a colleague at a whiteboard, not like a textbook:

1. **Open with the question or the problem** — how an interviewer or a real bug raises the topic
   ("Почему `.Result` вешает WPF, а в ASP.NET Core — нет?").
2. **Answer it in plain words** — what it is and why it matters, in one or two sentences.
3. **Show the mechanism** — what actually happens, in order, and what happens on failure. Explain a
   term the reader may not know before leaning on it.
4. **Example code** — short, real domain code (orders, payments, accounts, requests), never
   `foo`/`bar`. A `// ❌ BAD` / `// ✅ GOOD` pair when there is a common mistake.
5. **Key points** — 2–4 bullets, only when the section is long enough to need them.

These are the content of a section, not labels: do not print "Зачем:" / "Механизм:" in every
section.

Use, where they fit:
- **One short analogy per section** to anchor the idea, followed immediately by the exact mechanism.
- **A comparison table** for "X vs Y".
- **Numbered rules** ("ValueTask: rules of use").
- **A real-life scenario** ("the user reloads the page 5 times").
- **Senior-level details** — the facts that separate a senior from a junior (`const` is inlined into
  the calling assembly, so changing it needs a rebuild of the caller). Write them as plain text, never
  behind a label: no «Senior-деталь:», «На собеседовании…», «senior объясняет…» (`npm run validate`
  rejects them).
- **Mermaid** diagrams for flows and sequences.
- **Version notes as text** — "(.NET 8+)", never emoji markers.

## Writing standard

- **One sentence = one thought.** Short sentences, simple words, deep detail.
- **Say what actually happens.** Concrete verbs and nouns: "the GC freezes every thread and reads
  its stack", not "the thread takes part in runtime services". If a sentence could describe ten
  different systems, name the specific thing instead.
- **Name the object.** "the worker thread", not "it"; "runs two threads", not "runs two".
- **Cut:** filler, hedges ("generally", "in normal use"), decorative labels ("context-switch tax"),
  sentences that only restate the previous one, forward pointers ("more on this later").
- **No implementation-level detail the reader would not remember.** No derivations, bit/byte layouts,
  multi-step arithmetic or formulas with many symbols, unless an interviewer would ask for exactly
  that. Give the mechanism in words and one memorable number ("≈4.5 бита на вес вместо 4"), not how
  the number is computed. Density matters more than length: a short note full of formulas is worse
  than a longer plain one.
- **Escape money signs:** write `\$10`, never `$10` — two `$` on one line render as a LaTeX formula
  on the site and glue the words together (`npm run validate` rejects it).

## Fixed tail sections

- **Pitfalls & Trade-offs** — a numbered list, most common or most dangerous first. Each item has a
  short code snippet or a concrete scenario that shows why it breaks. A trade-off says plainly, in
  natural Russian, what you gain and what you pay (no word-for-word English formulas).
- **In Production** — a working example from a real system: real domain code, the bad version and
  the fix, plus the symptom (latency, error, outage) that shows the difference.
- **Questions** — interview cards: `> [!qard]- <the interview question>` with the answer folded
  inside. The answer is how a senior answers: the direct answer, the mechanism behind it, and the
  trade-off or "it depends" a senior would add. 4–6 cards per note.
- **Related** — wikilinks to the topic `index.md`, the deeper and neighbouring notes.
- **References** — primary sources.

## Facts: research first

Never draft a mechanism from memory. Research the topic in primary sources first (official docs,
the spec, the runtime source, the canonical book). Verify multi-step orders (lookup, fallback,
precedence) **as a whole**, not one step at a time. Draft only from what you verified. If a point
cannot be verified, write a `> [!warning] Unverified` callout or leave it out. Full protocol:
[`references/verification.md`](references/verification.md).

## Workflow

1. **Plan** what the note covers, within the length budget; the author approves it.
2. **Research** the plan's risky claims in primary sources.
3. **Draft** to the section pattern and the writing standard.
4. **Review** with the `reviewer` subagent, apply every must-fix, record the receipt (see the
   reviewer gate in `AGENTS.md`).
5. The author rereads the finished note and gives feedback.

New notes go through the pipeline: `/write-note <topic>` (`.claude/commands/write-note.md`).
It runs the same steps with one agent per job; this skill is the standard every agent follows.

## Tags

Tags are thematic and cross-cutting, not a copy of the folder path: lowercase kebab-case
(`garbage-collection`, `api-design`), 2–4 per note, reuse existing tags where they fit. Structural
tags (`FolderNote`, `MetricsIgnore`) are not for concept notes.

## Status

`new` (a stub, nothing written) → `in-progress` (being written) → `done` (written and passed the
reviewer gate), then `publish: true`.

## Hard constraints (public repo)

- No personal names, employers, colleagues, internal project names, private URLs, or secrets.
- No unverified claims presented as fact.
