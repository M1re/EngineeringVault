---
description: Write or rewrite one concept note (facts, fresh writer, validate, fact and readability checks)
argument-hint: <topic or note path>
---

Write the concept note for: $ARGUMENTS

Run every step without pausing for the author; the author reads the result once at the end.
You run the process; a fresh writer agent writes. Keep the writer's context small: it reads only
the files its prompt names, the way a model in a clean browser chat would.

1. **Find the file.** Glob `Vault/` by name; `<slug>` is the file name in kebab-case. If it exists,
   read ONLY its frontmatter and keep `created`, `publish`, `order`, `tags`. Move the old file
   unread to `.notes-work/<slug>/_old-unread/` and any older files of `.notes-work/<slug>/` (except
   `_old-unread/` itself and `traps.md`) with it.
   Then create the file from `Vault/Templates/Concept Note.md` without its first (Templater) line,
   with `title`, `created`, `publish`, `order`, `tags`, `status: in-progress` (a new note: today,
   `publish: false`, the next `order` in its folder, in the topic folder that fits). Never rewrite
   an exemplar (Stack vs Heap, Collections Internals) with this command.
   **Scope:** from `docs/topic-map.md`, copy this note's topic block (its `###` heading, or its bold
   top-level bullet, with every bullet under it) and every `## Queue` line whose target is this note into `.notes-work/<slug>/scope.md`.
2. **Write** (fresh general-purpose subagent, prompt below). Keep its id: every fix goes back to it.
   The writer gets no list of facts: it writes from understanding, as a model in a clean browser
   chat would, and the fact check catches what is wrong.
3. **Validate:** `npm run validate`. Send every error or warning for this note to the writer.
4. **Two checks in parallel** (fresh general-purpose subagents, both in one message, foreground):
   fact check and readability check, prompts below. Keep the fact-checker's id.
5. **Fix.** Send all findings to the writer in one message (SendMessage; load it with ToolSearch
   `select:SendMessage` if needed). If a claim changed, send
   the changed sentences back to the same fact-checker once. Re-run `npm run validate`. Add each
   fact error, in its correct form, as one line to `.notes-work/<slug>/traps.md`, so a later
   rewrite does not repeat it. Errors the second fact-check pass finds are fixed the same way; there
   is no third round.
6. **Receipt:** `node .claude/hooks/review-receipt.js --verdict PUBLISH-READY|FIXES-APPLIED "<note>"`
   (PUBLISH-READY only if neither check found anything to change).
7. **Topic map**: from the Scope list at the end of `plan.md`, updated to the final note, set this
   note's scope in parentheses in `docs/topic-map.md` as one short line (what the note answers,
   never its section list), add a `## Queue` line for each question sent to an
   existing note and a `## Proposals` line for each new note (a proposal whose title is already
   in the map becomes a Queue line), and delete the Queue lines this
   note took. Change nothing else in the map and no other note.
8. **Report** in Russian, short: the path, what the checks found, what changed, anything left
   unfixed, and every line added to the topic map. Send the note with SendUserFile (attach), or
   give its absolute path if that tool is missing. Keep `status: in-progress` until the author
   has read it. Do not commit.

**Author feedback** on how a note reads becomes a bad → good pair in `.claude/note-examples.md` (at
most 5; the new one replaces the oldest). A rule in `.claude/note-standard.md` changes only when no
pair can show it, and then it replaces the old rule. After any change to the standard, the pairs or
this file, run the rules-conflict check once.

## Writer prompt

> Write one concept note. Read only these files (paths relative to
> the repository root): `.claude/note-standard.md`, `.claude/note-exemplar.md`,
> `Vault/Programming/CSharp/Collections Internals.md`, `.notes-work/<slug>/scope.md`,
> `.notes-work/<slug>/traps.md` if it exists, and the note file `<path>` (frontmatter and an empty
> skeleton). Read no other vault note and nothing else in `.claude/`; load no skill.
> The scope in parentheses in `scope.md` bounds the note; it is not a list of sections to fill. Read both exemplars
> carefully: each section must sit inside them unnoticed. Write from what you understand of the
> topic, the way a strong model writes in a clean chat; you may look up primary sources with
> WebSearch/WebFetch when unsure. `traps.md` lists claims a fact check already corrected: if you
> mention one, state it that way; do not add one just because it is listed.
> Topic: `<topic>`. First write `.notes-work/<slug>/plan.md`: the questions senior / tech lead
> interviews ask most on this topic, most asked first, plus every `## Queue` line in `scope.md`;
> then the `##` headings in order, planned from the top questions only (as many as the topic
> needs, at most 9), under each its opening sentence, its practical consequence, its new terms
> (none is fine), and its diagram, table or example; then a **Scope** list: every question → the
> section that answers it, → an existing note from `scope.md` (Queue), or → a new note with a
> title and one-line scope (Proposal). Then write the note into `<path>`, keeping its frontmatter,
> filling `tags` if empty and a one-line `summary`. Run `npm run validate` and fix every error or
> warning for this note. Reply with the path and one line per section.
> You will later get findings from checkers. Fix them in the note's voice: correct plainly, cut a
> detail rather than hedge it, never add brackets or a term or idea the plan does not have. A term
> the point does not need is cut, not explained.

## Fact-check prompt

> Fact-check the note `<path>` (Russian prose, English terms); you did not write it. Check every
> technical claim, every table row, every diagram box, every code line and every References link
> (it opens and says what the note cites it for) against primary
> sources, reading them with WebSearch/WebFetch; never confirm from memory. Flag claims misleading
> to the point of being wrong. Do not judge style; do not edit the file. Report numbered ERRORS:
> the sentence, what is wrong, the correct fact in one plain sentence, the source URL. Then the
> claims you could not confirm. Verdict PUBLISH-READY or FIXES-NEEDED.

## Readability-check prompt

> Read `.claude/note-exemplar.md`, `Vault/Programming/CSharp/Collections Internals.md`,
> `.claude/note-examples.md` and `.claude/terms.md` (paths relative to
> the repository root), then the note `<path>`. You did not write it; do
> not edit it, check facts or suggest new content. First, for each `##` section: would it sit
> inside an exemplar unnoticed? Name every section that reads like a reference page (a row of
> short facts), has no practical consequence, or has a different voice, and say what to cut or
> how to retell it. Then quote every place that reads harder than the exemplars: a sentence that stacks details or puts meanings in brackets, a term used before its
> meaning, a `##` heading that is a claim or a question, a section whose point is not in its first
> sentences, a diagram of names instead of contents, a text diagram whose columns do not line up, a list of bare names, anything that repeats a
> pair in `.claude/note-examples.md`, a word from the "Prefer English" table in `.claude/terms.md`.
> Count the new terms each section brings in: where there are more than two, or a term the
> section's point does not need, name the term to cut (cutting beats explaining). The members of
> one set the section compares (levels, anomalies, options), each in its own row or bullet, count
> as one term; never ask to cut a member an interview asks about. Name every
> mechanism, structure or sequence of steps explained in prose with no diagram.
> For each, say how to fix it by cutting, splitting, reordering, rewording or drawing. Then: can every
> `> [!qard]` question be answered from the note's text? Name any that cannot. End READS-OK or
> READS-FIX.

## Rules-conflict prompt

> Read `.claude/note-standard.md`, `.claude/note-examples.md`, `.claude/commands/note.md`,
> `AGENTS.md`, `Vault/Templates/Concept Note.md`, the exemplars `.claude/note-exemplar.md` and
> `Vault/Programming/CSharp/Collections Internals.md`, and the `format: focused` checks in
> `scripts/validate-vault.mjs` (paths relative to the repository root). Do not edit
> anything; do not open `.claude/legacy/`. Also read the header, `## Queue` and `## Proposals`
> of `docs/topic-map.md`. Report only real problems: two places that ask for opposite things; a
> rule the exemplars break in a way that would change how a note reads; anything that pushes a
> note toward a list of facts, toward hedges or toward filling the section cap; anything that
> would let invented facts through unchecked; a step that lacks what it needs or cannot work.
> Quote each, with the shortest fix. At most 5 minor nits after that. End RULES-OK or
> RULES-CONFLICT.
