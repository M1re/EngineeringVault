---
description: Write or rewrite one concept note (fresh writer, validate, fact and readability checks)
argument-hint: <topic or note path>
---

Write the concept note for: $ARGUMENTS

Workflow v4.2 (2026-12-21): v4.1 (second readability pass, diff for the second fact pass, short scopes) plus a first-time reader, the topic's own terms always explained, and core / deeper / rare layers.

Run every step without pausing for the author; the author reads the result once at the end.
You run the process; a fresh writer agent writes. Keep the writer's context small: it reads only
the files its prompt names, the way a model in a clean browser chat would.

1. **Find the file.** Glob `Vault/` by name; `<slug>` is the file name in kebab-case. If it exists,
   read ONLY its frontmatter and keep `title`, `aliases`, `created`, `publish`, `order`, `tags`. Move the old file
   unread to `.notes-work/<slug>/_old-unread/<yyyymmdd-hhmm>/` and any older files of `.notes-work/<slug>/` (except
   `_old-unread/` itself and `traps.md`) with it.
   Then create the file from `Vault/Templates/Concept Note.md` without its first (Templater) line,
   with `title`, `aliases`, `created`, `publish`, `order`, `tags`, `status: in-progress` (a new note: today,
   `publish: false`, the next `order` in its folder, in the topic folder that fits). The exemplars are frozen copies in `.claude/`
   (`note-exemplar.md`, `note-exemplar-collections.md`); never edit them with this command.
   **Scope:** first, if this note's scope in `docs/topic-map.md` is over 30 words, shorten it there: one plain
   how/why question and a few short sub-topics, 12–30 words; drop sub-topics rather than keep them
   all, first any that a neighbour's scope already names. Then, from `docs/topic-map.md`, copy this note's topic block (its `###` heading with every bullet under it; in a section
   without `###`, its bold top-level bullet with every bullet under it) and every `## Queue` line whose target is this note or that is marked `from <this note>` into `.notes-work/<slug>/scope.md`.
   Mark this note's own line in `scope.md` with `THIS NOTE:`. The other notes in that block are
   its neighbours; each needs a scope: the parentheses right after the title, before the
   status marker (parentheses after the marker are not a scope). If one has none (skip `MERGE` lines), write
   one short line for it in the map first (from its title and the block; never read that note).
2. **Write** (fresh general-purpose subagent, prompt below). Keep its id: every fix goes back to it.
   The writer gets no list of facts: it writes from understanding, as a model in a clean browser
   chat would, and the fact check catches what is wrong.
3. **Validate:** `npm run validate`. Send every error or warning for this note to the writer.
4. **Two checks in parallel** (fresh general-purpose subagents, both in one message, foreground):
   fact check and readability check, prompts below. Keep both checkers' ids.
5. **Fix.** First copy the note to `.notes-work/<slug>/before-fix.md`. Then send all findings to the writer in one message (SendMessage; load it with ToolSearch
   `select:SendMessage` if needed). A claim the fact check could not confirm is cut, or marked
   `> [!warning] Unverified` if the note needs it. Then ask the same readability checker once to
   re-read every section it flagged and every section a fact fix changed: does it now read like
   the exemplars, or was only the letter of the finding fixed? What it still flags goes to the writer once more; there is no third
   readability round. Then send every changed or added sentence,
   table row, diagram box and example value (from `git diff --no-index` of `before-fix.md` and
   the note) back to the same fact-checker once. Add each fact error, in its correct form, as one line to
   `.notes-work/<slug>/traps.md`, so a later rewrite does not repeat it. Errors the second
   fact-check pass finds are fixed only by cutting or narrowing the claim to what the checker
   confirmed; there is no third round. Re-run `npm run validate` last; a fix it forces may only cut or shorten.
6. **Receipt:** `node .claude/hooks/review-receipt.js --verdict PUBLISH-READY|FIXES-APPLIED "<note>"`
   (PUBLISH-READY only if neither check found anything to change).
7. **Topic map**: from the Scope list at the end of `plan.md`, updated to the final note (the writer updates it with its last fix), set this
   note's scope in parentheses in `docs/topic-map.md` as one line of 12–30 words: the question it answers, then the few
   sub-topics the final note covers (never its headings), a dropped question adds nothing to the map; add a `## Queue` line for each question sent to an
   existing note and a `## Proposals` line for each new note (a proposal whose title is already
   a note in the map becomes a Queue line; a Queue line or proposal already in the map is not added again), and delete the Queue lines this
   note took or dropped. Change nothing else in the map beyond step 1's neighbour scopes, and no other note.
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
> `.claude/note-exemplar-collections.md`, `.claude/terms.md`, `.notes-work/<slug>/scope.md`,
> `.notes-work/<slug>/traps.md` if it exists, and the note file `<path>` (frontmatter and an empty
> skeleton). Read no other vault note and nothing else in `.claude/`; load no skill.
> The scope in parentheses on the `THIS NOTE:` line of `scope.md` bounds the note; it is not a list of sections to fill. Its how/why question is the bound; the sub-topics are examples, not a complete list: a core question that no neighbour's scope names belongs here.
> The other notes in `scope.md` are neighbours: what their scopes name stays out of this note (unless this note's own scope names it too),
> apart from one plain sentence where the reader needs it. Read both exemplars
> carefully: each section must sit inside them unnoticed. Write from what you understand of the
> topic, the way a strong model writes in a clean chat; you may look up primary sources with
> WebSearch/WebFetch when unsure. `traps.md` lists claims a fact check already corrected: if you
> mention one, state it that way; do not add one just because it is listed.
> Topic: `<topic>`. First write `.notes-work/<slug>/plan.md`: the questions senior / tech lead
> interviews ask most on this topic, most asked first, each marked core (asked almost always),
> deeper (asked when they dig) or rare (left out of the note), with every `## Queue` line in `scope.md`
> ranked among them (a Queue line may be answered, re-queued, proposed as a new note, or dropped as rare, part by part);
> then the `##` headings in order, planned from the core questions (a deeper one becomes a short `###` or a few sentences inside a core section) (as many as the topic
> needs, at most 9), under each its opening sentence, its practical consequence, its new terms
> (none is fine), each with the plain meaning it gets, and its diagram,
> table or example (one diagram per main mechanism, at most five in the whole note); then a **Scope** list: every question → the
> section that answers it, → an existing note from `scope.md` (Queue), → dropped (rare), or → a new note with a
> title and one-line scope (Proposal). Then write the note into `<path>`, keeping its frontmatter,
> filling `tags` if empty and a one-line `summary`. Run `npm run validate` and fix every error or
> warning for this note. Reply with the path and one line per section.
> You will later get findings from checkers. Fix them in the note's voice: correct plainly, cut a
> detail rather than hedge it, never add brackets or a term or idea the plan does not have, and
> never make a section's opening sentence, a term's plain meaning or the summary heavier: narrow or simplify the claim
> there instead. A term the point does not need is cut, not explained. After your last fix,
> update the Scope list in `plan.md` to the final note.

## Fact-check prompt

> Fact-check the note `<path>` (Russian prose, English terms); you did not write it. Check every
> technical claim, every table row, every diagram box, every code line and every References link
> (it opens and says what the note cites it for) against primary
> sources, reading them with WebSearch/WebFetch; never confirm from memory. A plain-word meaning that is simplified but not false is not an error. Flag claims misleading
> to the point of being wrong. Do not judge style; do not edit the file. Report numbered ERRORS:
> the sentence, what is wrong, the correct fact in one plain sentence, the source URL. Then the
> claims you could not confirm. Verdict PUBLISH-READY or FIXES-NEEDED.

## Readability-check prompt

> Read `.claude/note-exemplar.md`, `.claude/note-exemplar-collections.md`,
> `.claude/note-examples.md`, `.claude/terms.md`, `.notes-work/<slug>/scope.md` and the ranked question
> list at the top of `.notes-work/<slug>/plan.md` (paths relative to
> the repository root), then the note `<path>`. You did not write it; do
> not edit it, check facts or suggest new content. First, for each `##` section: would it sit
> inside an exemplar unnoticed? Name every section that reads like a reference page (a row of
> short facts), has no practical consequence, or has a different voice, and say what to cut or
> how to retell it. Then quote every place that reads harder than the exemplars: a sentence that stacks details or puts meanings in brackets, a term used before its
> meaning (a term another note owns needs only a few plain words), a `##` heading that is a claim or a question, a section whose point is not in its first
> sentences, a section that opens with the new term instead of the situation it names (the type or concept the heading names is not a new term there), a first example bigger than its point needs (more rows, services or values than one question takes), a fact said in full three times inside a topic section (prose, list and table each carrying the whole answer; a diagram or a small table that shows what the prose just said is fine), more than five diagrams, a diagram of names instead of contents, a text diagram whose columns do not line up, a list of bare names, anything that repeats a
> pair in `.claude/note-examples.md`, a word from the "Prefer English" table in `.claude/terms.md`,
> a term whose meaning is built from other new terms, a term of the topic itself with no plain meaning (even one every developer has heard), a detail the plan ranks deeper or rare that gets as much room as the core, a size, default or limit that changes no decision (example values are fine), a section that needs an earlier section's diagram or
> example to make sense, a text diagram with box or arrow characters other than
> `│ ─ ┌ ┐ └ ┘ ├ ┤ ┬ ┴ ┼ --> <--` or a tree or
> flow drawn as text instead of mermaid, a diagram of a structure too narrow to show its levels and
> branches or the path the example takes, a summary over about 45 words or with conditions, and
> content that a neighbouring note's scope in `scope.md` names and this note's own scope does
> not (this note's line is marked `THIS NOTE:`). Ask for a new diagram only where a main mechanism has none (at most five in the
> note). Where the exemplars differ from these checks (sections that lean on earlier ones, `Why…`
> subsection headings, a `##` heading that is a claim, numbers, text drawings of flows,
> text-diagram characters, more than two new terms in a
> section, terms left without a plain meaning), these checks win.
> Count the new terms each section brings in: where there are more than two, or a term the
> section's point does not need, name the term to cut (cutting beats explaining). A term of the topic itself is never cut for lacking a meaning: ask for its plain meaning in the same sentence. The members of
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
> anything; do not open `.claude/legacy/`. Also read the header, `## Queue` and `## Proposals`
> of `docs/topic-map.md`, and the topic blocks of the next notes to be written. Report only real problems: two places that ask for opposite things; a
> rule the exemplars break in a way that would change how a note reads; anything that pushes a
> note toward a list of facts, toward hedges or toward filling the section cap; anything that
> would let invented facts through unchecked; a step that lacks what it needs or cannot work.
> Quote each, with the shortest fix. At most 5 minor nits after that. End RULES-OK or
> RULES-CONFLICT.
