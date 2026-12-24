# Note Standard

**Goal.** The author comes back to a note to recall a topic in minutes or to prepare for a senior /
tech lead interview. So a note reads easily, covers what a senior is asked, and explains it so
briefly and simply that a beginner understands and remembers it. When a rule and this goal
disagree, the goal wins.

**Voice.** Three texts the author likes: `.claude/note-exemplar.md`, `.claude/note-exemplar-collections.md`,
`.claude/note-exemplar-gc.md`. Take their voice and the way one sentence leads to the next.
`.claude/note-examples.md` shows what the author rejected and why.

1. **Only the topic in the title.** Joins is about `INNER`, `LEFT`, `RIGHT`, `FULL` and `CROSS`, and nothing
   else: duplicated rows or finding rows without a match are other questions, even if interviewers ask
   them next. What only touches the topic gets one sentence or nothing. Never inflate a note.
2. **One section, one part of the topic, one mechanism.** Three to seven `##` sections.
3. **The answer first, then the thing itself.** Each `##` section opens with `**Коротко:**` and one or two plain
   sentences: what you would say aloud at the interview. Below, the text explains the thing directly, the way
   the exemplars do: what it is, how it works, when to use it. The explanation must stand without the example;
   at most one sentence of situation before the point, no invented story with characters, amounts
   and discounts. Several cases, conditions or options go into a list `- **Name.** what it means`.
   It does not repeat the `**Коротко:**` line. What is asked rarely gets one plain sentence, no
   internals. The teaching text is as long as the topic needs, usually 400–900 words.
4. **Say it once.** Code, a drawing, a table and prose each add something the others did not say.
5. **Plain words.** Every term of the topic gets its meaning in everyday words the first time, even
   a familiar one, and never through other new terms. At most two new terms in a section.
   Finish the thought: where it lies, what exactly is copied, who does it. If the reader can ask
   "which?", "where?" or "of what?", a word or two in the same sentence answers it, never a new detail.
6. **Sentences that lean on each other**, like a colleague explaining at a whiteboard: «поэтому»,
   «а вот», «зато». No rows of dry facts, no meanings in brackets, no book phrasing, no kitchen analogies.
7. **Tiny examples.** Code only where words are not enough: one idea, two or three lines, never more than
   five, the result in a comment. At most one code block in a section (one more only in a `###` subsection
   or for a second mechanism that needs it), no class declarations or setup the point does not need, plain
   names. No example runs through the whole note; a SQL note may reuse its two small tables. A table to
   compare. Never a ```mermaid diagram: every picture is a drawing. A main mechanism with steps, a flow
   between parts or something copied, moved or changed gets one. Drawings help to see the whole picture, so
   a note has as many as it needs, preferably not more than one a section; a section that words explain gets
   none. Drawings are SVG files next to the draft: `drawing.svg`, embedded as `![what it
   shows](../../attachments/drawings/<slug>.svg)`, and `drawing-<name>.svg`, embedded as
   `.../<slug>-<name>.svg`: a white card about 700 wide, few shapes, small numbers 1, 2, 3 in circles next
   to the steps, real code names (`List<Point> points`, not "the list of points"), text of at least 13px
   that touches no line. The style to follow: `value-vs-reference-types.svg`, `saga-choreography.svg`,
   `saga-orchestration.svg` and `query-plans-reading.svg` in `Vault/attachments/drawings/`. The exemplars
   still have older diagrams; do not copy those. **A note on an architecture style** (topic Architecture
   Styles) differs in two ways. Its drawings show the whole system, not one idea: the client, the entry
   point, what is inside the application or each service, the databases, the queue, with a numbered legend
   under the picture; compared styles share one layout. And each style it describes ends with a `###
   <Style>: Pros and Cons`, two short bullet lists, «Плюсы:» and «Минусы:», instead of prose that says the
   same. A point there is a trade-off a senior would argue with: what exactly you get or pay and where it
   shows («откат убирает и чужие, рабочие фичи»), never a slogan («просто выпускать», «сложная
   эксплуатация»). Such a note may take up to 1400 words. The example:
   `Vault/attachments/drawings/monolith-modular-monolith-microservices-microservices.svg`.
8. **Facts.** Only what primary sources confirm. A claim that needs a caveat is simplified or cut.
9. **Form.** Russian prose, terms the way developers say them (`.claude/terms.md`). `##` headings
   are English names of concepts, one to five words. .NET means current .NET, a database means SQL Server.
   No `# Title`, no links to other notes. Ending: `## Key Takeaways` (4–6 bullets), `## Questions`
   (5–8 cards `> [!qard]- question` with a 1–3 sentence answer), `## References` (primary sources).
   The `> [!summary]` callout is two or three plain sentences, the frontmatter `summary` is one line.
