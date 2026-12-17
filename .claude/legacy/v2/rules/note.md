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
   `_old-unread/` itself) with it.
   Then create the file from `Vault/Templates/Concept Note.md` without its first (Templater) line,
   with `title`, `created`, `publish`, `order`, `tags`, `status: in-progress` (a new note: today,
   `publish: false`, the next `order` in its folder, in the topic folder that fits). Never rewrite
   an exemplar (Stack vs Heap, Collections Internals) with this command.
   **Scope:** from `docs/topic-map.md`, copy this note's topic block (its `###` heading, or its bold
   top-level bullet, with every bullet under it) and every `## Queue` line whose target is this note into `.notes-work/<slug>/scope.md`.
2. **Facts** (fresh general-purpose subagent, prompt below). Save its answer to
   `.notes-work/<slug>/facts.md`.
3. **Write** (fresh general-purpose subagent, prompt below). Keep its id: every fix goes back to it.
4. **Validate:** `npm run validate`. Send every error or warning for this note to the writer.
5. **Two checks in parallel** (fresh general-purpose subagents, both in one message, foreground):
   fact check and readability check, prompts below. Keep the fact-checker's id.
6. **Fix.** Send all findings to the writer in one message (SendMessage; load it with ToolSearch
   `select:SendMessage` if needed). If a claim changed, send
   the changed sentences back to the same fact-checker once. Re-run `npm run validate`.
7. **Receipt:** `node .claude/hooks/review-receipt.js --verdict PUBLISH-READY|FIXES-APPLIED "<note>"`
   (PUBLISH-READY only if neither check found anything to change).
8. **Topic map**: from the Scope list at the end of `plan.md`, set this note's
   scope in parentheses in `docs/topic-map.md`, add a `## Queue` line for each question sent to an
   existing note and a `## Proposals` line for each new note (a proposal whose title is already
   in the map becomes a Queue line), and delete the Queue lines this
   note took. Change nothing else in the map and no other note.
9. **Report** in Russian, short: the path, what the checks found, what changed, anything left
   unfixed, and every line added to the topic map. Send the note with SendUserFile (attach), or
   give its absolute path if that tool is missing. Keep `status: in-progress` until the author
   has read it. Do not commit.

**Author feedback** on how a note reads becomes a bad → good pair in `.claude/note-examples.md` (at
most 5; the new one replaces the oldest). A rule in `.claude/note-standard.md` changes only when no
pair can show it, and then it replaces the old rule. After any change to the standard, the pairs or
this file, run the rules-conflict check once.

## Facts prompt

> Collect facts for a concept note on `<topic>` for senior / tech lead interviews (current .NET;
> SQL Server for databases). Read primary sources with WebSearch/WebFetch (Microsoft Learn,
> language spec, runtime source, SQL Server docs); do not open any file in `Vault/`.
> 1. The 10–15 questions interviewers ask most on this topic, most asked first.
> 2. Under each question, the facts that answer it: one plain fact per line, a short Russian
>    sentence, no brackets, each with its source URL. Mark a fact no source confirms UNVERIFIED.
> 3. Using only `.notes-work/<slug>/scope.md` (the topic's notes and their scope in the topic
>    map): which questions clearly belong to another note there. Answer the questions it lists
>    under `## Queue` for this note too.

## Writer prompt

> Write one concept note. Read only these files (paths relative to
> the repository root): `.claude/note-standard.md`, `.claude/note-exemplar.md`,
> `Vault/Programming/CSharp/Collections Internals.md`, `.notes-work/<slug>/facts.md`,
> `.notes-work/<slug>/scope.md`, and the note
> file `<path>` (frontmatter and an empty skeleton). Read no other vault note and nothing else in
> `.claude/`. Read both exemplars carefully: the note must read like them.
> Topic: `<topic>`. Leave out the questions `facts.md` marks for another note.
> First write `.notes-work/<slug>/plan.md`: at most 9 `##` headings in order, under each its
> opening sentence, its one or two new terms, and what diagram, table or example it gets; then the
> Questions list; then a **Scope** list: every question from `facts.md` → the section that answers
> it, → an existing note from `scope.md` (Queue), or → a new note with a title and one-line scope
> (Proposal). Take the questions interviews ask most; what does not fit 9 sections goes to Queue
> or Proposal, never squeezed in. Then write the
> note into `<path>`, keeping its frontmatter, filling `tags` if empty and a one-line `summary`. Use only
> facts from `facts.md`. Reply with the path and one line per section.
> You will later get findings from checkers. Fix them by the standard: split, reorder, correct
> plainly; never add brackets or a term or idea the plan does not have. A term the point does not
> need is cut, not explained.

## Fact-check prompt

> Fact-check the note `<path>` (Russian prose, English terms); you did not write it. Check every
> technical claim, every table row, every diagram box and every code line against primary
> sources, reading them with WebSearch/WebFetch; never confirm from memory. Flag claims misleading
> to the point of being wrong. Do not judge style; do not edit the file. Report numbered ERRORS:
> the sentence, what is wrong, the correct fact in one plain sentence, the source URL. Then the
> claims you could not confirm. Verdict PUBLISH-READY or FIXES-NEEDED.

## Readability-check prompt

> Read `.claude/note-exemplar.md`, `Vault/Programming/CSharp/Collections Internals.md`,
> `.claude/note-examples.md` and `.claude/terms.md` (paths relative to
> the repository root), then the note `<path>`. You did not write it; do
> not edit it, check facts or suggest new content. Quote every place that reads harder than the
> exemplars: a sentence that stacks details or puts meanings in brackets, a term used before its
> meaning, a `##` heading that is a claim or a question, a section whose point is not in its first
> sentences, a diagram of names instead of contents, a list of bare names, anything that repeats a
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
> anything; do not open `.claude/legacy/`. Report only real problems: two places that ask for
> opposite things, a rule the exemplars break in a way that would change how a note reads, and
> anything that pushes a note toward denser text or toward cutting a detail an interview needs.
> Quote each, with the shortest fix. At most 5 minor nits after that. End RULES-OK or
> RULES-CONFLICT.
