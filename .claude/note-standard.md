# Note Standard

Write like the two exemplars the author liked: `.claude/note-exemplar.md` (Stack vs Heap) and
`.claude/note-exemplar-collections.md` (Collections Internals, frozen). Copy their voice, rhythm and the way facts
connect, not their wording. A section of the note should sit inside an exemplar unnoticed. On
voice, rhythm and how facts connect they matter more than this page: if a rule and an exemplar
disagree there, the exemplar wins and the rule is fixed. Rules 2, 3, 4, 5, 6, 9 and 10 are
newer and win over the exemplars on these points: (sections that lean on earlier ones, `Why…`
subsection headings, numbers, text drawings of flows, text-diagram characters, a term named before
its example, more than two new terms in a section). Keep this page this short.

**Goal.** After one read, the reader can retell the topic and answer senior / tech lead interview
questions on it. The reader is an experienced .NET developer, new to this topic; SQL internals (pages, indexes,
locks) are new to them too.

1. **One thought at a time.** The point, then an example, then the next point. Each sentence
   carries one fact, or two joined plainly («…, а…», «…, но…», «…, поэтому…»). No stacking: no
   meanings or qualifiers in brackets (an English name or a version in brackets is fine), no chains
   of side clauses. The details an interview asks
   about stay; they just come one by one. Longer is fine; denser is not. One thought at a time is
   not a list of facts: sentences lean on each other («а вот», «поэтому», «зато»), never a row of
   short declarative facts like a reference page.
2. **Headings name the concept.** A `##` heading is an English noun phrase of one to five words,
   the term an interviewer would say (`Escape Analysis`, `Isolation Levels`), never a claim or a
   question. One concept per section, each section with its own short example. Each section reads
   on its own: a reader who skipped the one before still follows it, so it never leans on an
   earlier diagram or example (repeat one short sentence of context instead). A `###` is part of
   its `##`, may lean on it, and is also named as a concept, never `Why…`. As many `##` topic
   sections as the topic needs, at most six; fewer is fine, never fill up to the limit.
   A note answers only its own scope in `docs/topic-map.md`. What a neighbouring note's scope
   names stays out, apart from one plain sentence where the reader needs it (a sub-topic this
   note's own scope names stays in even if a neighbour names it too); what does not fit
   goes to another note through the map, never squeezed in.
3. **The point comes first.** A section opens with one short plain sentence that says, without the
   new term, what problem the thing solves or what is true about it.
   Then how and why, then the example; when the meaning is a structure or a mechanism, the example
   comes right after the opening and the term names it (rule 4). A pitfall section
   (a production bug) may open with the case, because there the case is the point.
4. **Few terms, each with its meaning.** A section brings in one or two new terms at most. A term
   the section's point does not need is not named at all: leaving it out beats explaining it. The
   members of one set the section compares (levels, anomalies, options), each with what it does in its own row
   or bullet, count as one term; every member an interview asks about stays. A
   new term gets its plain meaning in the same sentence (or the one right before it): «JIT умеет
   делать escape analysis — проверять, «убегает» ли объект из метода». Show before you name: when
   the meaning is a structure or a mechanism, a small example with real values (rows, keys, code)
   comes first and the term names what the reader just saw; a meaning is never built from other
   new terms. Terms every .NET developer knows need no meaning.
5. **A chain, not a catalog.** Inside a section facts connect: «поэтому», «отсюда», «вот за это
   и платите»; sections connect by topic, not by needing each other. An option or API an interview needs comes with
   what it does, never as a bare name in a list. Every paragraph adds a fact or a consequence.
   Pick what matters: what interviews ask most and what breaks in production. A section ends on
   what follows in practice (what it costs, what breaks, what you see in logs); a fact with no
   such consequence for the reader is left out. A size, default or limit appears only when it
   changes a decision; otherwise name the quality («широкий»,
   «случайный»).
6. **Tables and diagrams over code.** A table for comparisons. A diagram for each main mechanism, structure or
   sequence of steps of the note (the author remembers diagrams best), at most about five in a
   note, one per main mechanism, fewer is fine, never one per section; the rest stay in prose or a table. A diagram of a structure (a tree, levels)
   shows its shape, several levels and branches, and marks the path the example takes. Trees, flows, sequences and states are ```mermaid;
   ```text only for a small table of values, lined up, with plain box and arrow characters (`│ ─ ┌ ┐ └ ┘ ├ ┤ ┬ ┴ ┼`, `-->`, `<--`), never `═ ║ ⇄` or other symbols whose width depends on the font. A diagram shows what
   lies inside (rows, values, keys, threads, states), labels up to four words. Code only where
   the point needs it, at most 10 lines, a few times per note.
7. **A colleague at a whiteboard.** Live verbs («едет в кучу»). No book phrasing («является»,
   «осуществляет»), no household analogies (kitchen, waiter). Russian prose, English terms as
   developers say them (stack frame, boxing, bucket), never calques («кадр», «упаковка»).
8. **One technology.** Databases mean SQL Server, .NET means current .NET.
9. **Ending:** `## Key Takeaways` (5–8 bullets), `## Questions` (`> [!qard]- <question>` cards with
   a 1–3 sentence answer inside), `## References` (primary sources). Frontmatter and the
   `> [!summary]` callout follow `Vault/Templates/Concept Note.md`; the callout is two or three
   plain sentences (about 45 words), the frontmatter `summary` one line. Both say what the thing is and the one consequence to remember, no
   conditions. No `# Title`, no links to other notes.
10. **Never invent facts.** Write what you understand; every claim must be one primary sources
    (official docs, spec, runtime source) confirm, and the fact check reads them. Never read an
    older vault note on the same topic. A wrong claim is corrected plainly, in the note's voice.
    When the correct version needs a caveat, cut the detail unless an interview needs it; if it
    stays, the caveat gets its own plain sentence. A correction never makes a section's opening
    sentence or the summary heavier: there, narrow or simplify the claim instead of adding
    qualifiers. A needed claim no source confirms is marked
    `> [!warning] Unverified`.
