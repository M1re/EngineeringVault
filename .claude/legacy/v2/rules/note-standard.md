# Note Standard

Write like the two exemplars the author liked: `.claude/note-exemplar.md` (Stack vs Heap) and
`Vault/Programming/CSharp/Collections Internals.md`. Copy their rhythm and the way facts connect,
not their wording. On rhythm and how facts connect they matter more than this page: if a rule
and an exemplar disagree there, the exemplar wins and the rule is fixed. Rules 2, 4 and 6 (at most
9 sections, few terms, diagrams) are newer and win over the exemplars. Keep this page this short.

**Goal.** After one read, the reader can retell the topic and answer senior / tech lead interview
questions on it. The reader is an experienced .NET / SQL developer, new to this topic.

1. **One thought at a time.** The point, then an example, then the next point. Each sentence
   carries one fact, or two joined plainly («…, а…», «…, но…», «…, поэтому…»). No stacking: no
   meanings or qualifiers in brackets (an English name or a version in brackets is fine), no chains
   of side clauses. The details an interview asks
   about stay; they just come one by one. Longer is fine; denser is not.
2. **Headings name the concept.** A `##` heading is an English noun phrase of one to five words,
   the term an interviewer would say (`Escape Analysis`, `Isolation Levels`), never a claim or a
   question. One concept per section, each section with its own short example. At most 9 `##`
   topic sections (the validator refuses more). A note answers only its own scope in
   `docs/topic-map.md`; what does not fit goes to another note through the map, never squeezed in.
3. **The point comes first.** A section opens with one or two short plain sentences that say what
   the thing is or what is true about it. Then how and why, then the example. A pitfall section
   (a production bug) may open with the case, because there the case is the point.
4. **Few terms, each with its meaning.** A section brings in one or two new terms at most. A term
   the section's point does not need is not named at all: leaving it out beats explaining it. The
   members of one set the section compares (levels, anomalies, options), each with what it does in its own row
   or bullet, count as one term; every member an interview asks about stays. A
   new term gets its plain meaning in the same sentence (or the one right before it): «JIT умеет
   делать escape analysis — проверять, «убегает» ли объект из метода». Terms every .NET developer
   knows need no meaning.
5. **A chain, not a catalog.** Each section follows from the previous one, and facts connect:
   «поэтому», «отсюда», «вот за это и платите». An option or API an interview needs comes with
   what it does, never as a bare name in a list. Every paragraph adds a fact or a consequence.
6. **Tables and diagrams over code.** A table for comparisons. A diagram (```mermaid or ```text)
   for every mechanism, structure or sequence of steps: the author remembers diagrams best, so
   draw them freely. A diagram shows what lies inside (rows, values, keys, threads, states),
   labels up to four words. Code only where the point needs it, at most 10 lines, a few times per
   note.
7. **A colleague at a whiteboard.** Live verbs («едет в кучу»). No book phrasing («является»,
   «осуществляет»), no household analogies (kitchen, waiter). Russian prose, English terms as
   developers say them (stack frame, boxing, bucket), never calques («кадр», «упаковка»).
8. **One technology.** Databases mean SQL Server, .NET means current .NET.
9. **Ending:** `## Key Takeaways` (5–8 bullets), `## Questions` (`> [!qard]- <question>` cards with
   a 1–3 sentence answer inside), `## References` (primary sources). Frontmatter and the
   `> [!summary]` callout follow `Vault/Templates/Concept Note.md`. No `# Title`, no links to other
   notes.
10. **Never invent facts.** Write from primary sources (official docs, spec, runtime source). Never
    read an older vault note on the same topic. A wrong claim is corrected, plainly, in its own
    sentence; cut only if no interview needs it. A needed claim no source confirms is marked
    `> [!warning] Unverified`.
