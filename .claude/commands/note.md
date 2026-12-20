---
description: Write or rewrite one concept note (facts, fresh writer, validate, fact and readability checks)
argument-hint: <topic or note path>
---

Write the concept note for: $ARGUMENTS

Workflow v7 (2026-12-20). Earlier versions are git tags: `workflow-v4`, `workflow-v6`.

Run every step without pausing for the author; the author reads the result once at the end.
You run the process; a fresh writer agent writes. Keep the writer's context small: it reads only
the files its prompt names, the way a model in a clean browser chat would.

1. **Find the file.** Glob `Vault/` by name; `<slug>` is the file name in kebab-case. If it exists,
   read ONLY its frontmatter and keep `title`, `aliases`, `created`, `publish`, `order`, `tags`. Move the old file
   unread, and every older file of `.notes-work/<slug>/` except `traps.md`, out of the repository
   to `~/.notes-archive/<slug>/<date>/`, so no agent sees an earlier version.
   Then create the file from `Vault/Templates/Concept Note.md` without its first (Templater) line,
   with `title`, `created`, `publish`, `order`, `tags`, `status: in-progress` (a new note: today,
   `publish: false`, the next `order` in its folder, in the topic folder that fits). The exemplars are frozen copies in `.claude/`
   (`note-exemplar.md`, `note-exemplar-collections.md`); never edit them with this command.
   **Scope:** first fix the map. If this note's own scope is over 30 words, shorten it: one plain
   how/why question and a few short sub-topics, 12–30 words, like Garbage Collection's; drop
   sub-topics rather than keep them all, first the ones interviews ask least; a neighbour's overlap only breaks ties. Every neighbour needs a scope: the parentheses right after
   the title, before its status marker (parentheses after the marker are not a scope). If one has
   none (skip `MERGE` lines), write one short line for it (from its title and the block; never read
   that note). Then, from `docs/topic-map.md`, copy into `.notes-work/<slug>/scope.md` the whole
   `###` block this note is in (the heading and every bullet under it), every line from another
   block or from `## Proposals` whose scope names one of this note's sub-topics, and every
   `## Queue` line whose target is this note. Mark this note's own line with `THIS NOTE:`; every
   other note and proposal in `scope.md` is a neighbour.
2. **Write** (fresh general-purpose subagent, prompt below). Keep its id: every fix goes back to it.
   The writer gets no list of facts: it writes from understanding, as a model in a clean browser
   chat would, and the fact check catches what is wrong. It writes only `plan.md` first and stops.
   **Plan check:** a fresh general-purpose subagent checks the plan (prompt below); send its
   findings to the writer, which fixes the plan and then writes the note.
3. **Validate:** `npm run validate`. Send every error or warning for this note to the writer.
4. **Two checks in parallel** (fresh general-purpose subagents, both in one message, foreground):
   fact check and readability check, prompts below. Keep the fact-checker's id.
5. **Fix.** Send all findings to the writer in one message (SendMessage; load it with ToolSearch
   `select:SendMessage` if needed). A claim the fact check could not confirm is cut, or marked
   `> [!warning] Unverified` if the note needs it. Then send every changed or added sentence,
   table row, diagram box and example value back to the same fact-checker once. Re-run
   `npm run validate`. Add each fact error, in its correct form, as one line to
   `.notes-work/<slug>/traps.md`, so a later rewrite does not repeat it. Errors the second
   fact-check pass finds are fixed only by cutting or narrowing the claim to what the checker
   confirmed; there is no third round.
6. **Receipt:** `node .claude/hooks/review-receipt.js --verdict PUBLISH-READY|FIXES-APPLIED "<note>"`
   (PUBLISH-READY only if neither check found anything to change).
7. **Topic map**: from the Scope list at the end of `plan.md`, updated to the final note, set this
   note's scope in parentheses in `docs/topic-map.md` in the same form (one how/why question and
   a few short sub-topics, 12–30 words), add a `## Queue` line for each question sent to an
   existing note whose scope does not already name it, and a `## Proposals` line for each new note (a proposal whose title is already
   in the map becomes a Queue line), and delete the Queue lines this
   note took or dropped. Set this note's marker to REVIEW in `docs/topic-map.md` and
   `docs/top-50.md`; only the author sets DONE. Change nothing else in the map beyond step 1's
   neighbour scopes, and no other note.
8. **Report** in Russian, short: the path, what the checks found, what changed, anything left
   unfixed, and every line added to the topic map. Send the note with SendUserFile (attach), or
   give its absolute path if that tool is missing. Keep `status: in-progress` until the author
   has read it. Do not commit.

**Author feedback** on how a note reads becomes a bad → good pair in `.claude/note-examples.md` (at
most 5, oldest first; the new one goes at the end and pair 1 is removed). A rule in `.claude/note-standard.md` changes only when no
pair can show it, and then it replaces the old rule. After any change to the standard, the pairs or
this file, run the rules-conflict check once.

## Writer prompt

> Write one concept note. Read only these files (paths relative to
> the repository root): `.claude/note-standard.md`, `.claude/note-exemplar.md`,
> `.claude/note-exemplar-collections.md`, `.claude/terms.md`, `.notes-work/<slug>/scope.md`
> and the note file `<path>` (frontmatter and an empty
> skeleton). Read no other vault note and nothing else in `.claude/`, never git history or
> `~/.notes-archive/`, and never this vault's site, GitHub repository or `content/`; load no skill:
> the note is written from scratch. The caller runs the checks and records the receipt; do neither.
> The scope in parentheses on the `THIS NOTE:` line of `scope.md` bounds the note; it is not a list of sections to fill.
> The other notes in `scope.md` are neighbours: what their scopes name stays out of this note,
> apart from one plain sentence where the reader needs it; a sub-topic this note's own scope
> names stays in even if a neighbour names it too. Read both exemplars
> carefully: each section must sit inside them unnoticed. Write from what you understand of the
> topic, the way a strong model writes in a clean chat; you may look up primary sources with
> WebSearch/WebFetch when unsure.
> Topic: `<topic>`. First write `.notes-work/<slug>/plan.md`: the questions senior / tech lead
> interviews really ask on this topic, at most six, most asked first (a question interviewers
> rarely ask is left out), with every `## Queue` line in `scope.md`
> ranked among them (a Queue line may be answered, re-queued, proposed as a new note, or dropped if interviews
> rarely ask it);
> then the `##` headings in order, planned from the top questions only (as many as the topic
> needs, at most six; fewer is fine, never fill up to the limit), under each its opening sentence, its practical consequence, its new terms
> (none is fine), the example with real values that comes before each structure or mechanism term, and its diagram,
> table or example (at most about five diagrams in the whole note, one per main mechanism; fewer is fine); then a **Scope** list: every question → the
> section that answers it, → an existing note from `scope.md` (Queue), or → a new note with a
> title and one-line scope (Proposal). Reply with the plan and stop. When you get the plan check's
> findings, fix the plan, then write the note into `<path>`, keeping its frontmatter,
> filling `tags` if empty and a one-line `summary`. Run `npm run validate` and fix every error or
> warning for this note. Reply with the path and one line per section.
> You will later get findings from checkers. Fix them in the note's voice: correct plainly, cut a
> detail rather than hedge it, never add brackets or a term or idea the plan does not have, and
> never make a section's opening sentence or the summary heavier: narrow or simplify the claim
> there instead. A term the point does not need is cut, not explained.

## Plan-check prompt

> Read `.claude/note-standard.md`, `.claude/note-exemplar.md`, `.claude/note-exemplar-collections.md`,
> `.claude/note-examples.md` and `.notes-work/<slug>/scope.md` (paths relative to the repository
> root), then the plan `.notes-work/<slug>/plan.md`. You did not write it; do not edit it or check
> facts. The note will be written from this plan, so say now what to cut for it to read as easily
> as the exemplars. Name every question interviewers rarely ask; every section the `THIS NOTE:`
> scope does not need or a neighbour's scope names (a sub-topic this note's own scope names
> stays); every section with more than two new terms (the members of one set the section
> compares count as one) or
> a term its point does not need; every opening sentence that is not short and plain; every API,
> analyzer, version or internal detail that changes no decision; more sections than the
> exemplars have, more than about five diagrams, or more than six interview questions in the plan. For each, say what to cut or merge (cutting beats
> explaining). End PLAN-OK or PLAN-FIX.

## Fact-check prompt

> Fact-check the note `<path>` (Russian prose, English terms); you did not write it. Check every
> technical claim, every table row, every diagram box, every code line and every References link
> (it opens and says what the note cites it for) against primary
> sources, and every claim that touches a line of `.notes-work/<slug>/traps.md` if it exists (a
> fact a past check already corrected), reading them with WebSearch/WebFetch; never confirm from memory. Flag claims misleading
> to the point of being wrong. Do not judge style; do not edit the file. Report numbered ERRORS:
> the sentence, what is wrong, the correct fact in one plain sentence, the source URL. Then the
> claims you could not confirm. Verdict PUBLISH-READY or FIXES-NEEDED.

## Readability-check prompt

> Read `.claude/note-exemplar.md`, `.claude/note-exemplar-collections.md`,
> `.claude/note-examples.md`, `.claude/terms.md` and `.notes-work/<slug>/scope.md` (paths relative to
> the repository root), then the note `<path>`. You did not write it; do
> not edit it, check facts or suggest new content. First, for each `##` section: would it sit
> inside an exemplar unnoticed? Name every section that reads like a reference page (a row of
> short facts), has no practical consequence, or has a different voice, and say what to cut or
> how to retell it. Then quote every place that reads harder than the exemplars: a sentence that stacks details or puts meanings in brackets, a term used before its
> meaning, a `##` heading that is a claim or a question, a section whose point is not in its first
> sentences, a diagram of names instead of contents, a text diagram whose columns do not line up, a list of bare names, anything that repeats a
> pair in `.claude/note-examples.md`, a word from the "Prefer English" table in `.claude/terms.md`,
> a term whose meaning is built from other new terms, a structure or mechanism term that comes
> with no example of real values first, a size, default or limit that changes no decision (example values are fine), a section that needs an earlier section's diagram or
> example to make sense, a text diagram with box or arrow characters other than
> `│ ─ ┌ ┐ └ ┘ ├ ┤ ┬ ┴ ┼ --> <--` or a tree or
> flow drawn as text instead of mermaid, a diagram of a structure too narrow to show its levels and
> branches or the path the example takes, a summary over about 45 words or with conditions, and
> content that a neighbouring note's scope in `scope.md` names (this note's line is marked
> `THIS NOTE:`). Ask for a new diagram only where a main mechanism has none (at most about
> five in the note). Where the exemplars differ from these checks (sections that lean on earlier ones, `Why…`
> subsection headings, numbers, text drawings of flows, text-diagram characters, a term named
> before its example, more than two new terms in a section), these checks win.
> Count the new terms each section brings in: where there are more than two, or a term the
> section's point does not need, name the term to cut (cutting beats explaining). The members of
> one set the section compares (levels, anomalies, options), each in its own row or bullet, count
> as one term; never ask to cut a member an interview asks about. 
> For each, say how to fix it by cutting, splitting, reordering, rewording or drawing. Then: can every
> `> [!qard]` question be answered from the note's text? Name any that cannot. End READS-OK or
> READS-FIX.

## Rules-conflict prompt

> Read `.claude/note-standard.md`, `.claude/note-examples.md`, `.claude/commands/note.md`,
> `AGENTS.md`, `Vault/Templates/Concept Note.md`, the exemplars `.claude/note-exemplar.md` and
> `.claude/note-exemplar-collections.md`, and the `format: focused` checks in
> `scripts/validate-vault.mjs` (paths relative to the repository root). Do not edit
> anything. Also read the header, `## Queue` and `## Proposals`
> of `docs/topic-map.md`, and the topic blocks of the next notes to be written. Report only real problems: two places that ask for opposite things; a
> rule the exemplars break in a way that would change how a note reads; anything that pushes a
> note toward a list of facts, toward hedges or toward filling the section cap; anything that
> would let invented facts through unchecked; a step that lacks what it needs or cannot work.
> Quote each, with the shortest fix. At most 5 minor nits after that. End RULES-OK or
> RULES-CONFLICT.
