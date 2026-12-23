---
description: Write or rewrite concept notes end to end, several topics in parallel
argument-hint: <topic> [/ <topic> ...]
---

Write concept notes for: $ARGUMENTS

Workflow v4.3. The author names topics and comes back to finished notes, so run everything without
asking. What a good note is: `.claude/note-standard.md`. How one is made: `.claude/workflows/note.js`
(plan → cut → write → facts, exam and judge → fix → judge and facts again).

1. **Prepare.** For each topic find its file in `Vault/` by title (a topic with no file gets an empty
   stub in the folder `docs/topic-map.md` puts it in) and run `node scripts/note.mjs prep "<note>"`.
   It keeps the frontmatter, archives old texts unread, and writes `draft.md` and `scope.md` to
   `.notes-work/<slug>/`. Before `prep`, a scope longer than 30 words is shortened in the map to one
   how/why question and a few sub-topics, because a long one turns the note into a list, and the
   topic's Queue lines that are not about its title are deleted.
2. **Write.** Start the workflow `note` once per topic, all in one message, with
   `args: {slug, title}` from the prep output. Do not write or fix a note yourself, and do not edit
   drafts while it runs.
3. **Read.** When a workflow returns, read its draft whole, next to an exemplar, as the author would.
   `ready: false`, or a place where you stop yourself: say so in the report, do not present the
   note as finished. An unconfirmed claim that is left gets cut.
4. **Finish.** `node scripts/note.mjs finish "<note>"` for a ready note: it checks the draft, copies it (and its drawings) into
   the vault and records the receipt, which stands for the workflow's fact check. After a later edit
   of the text a fresh agent checks the changed lines before a new receipt. Add each fact error found, in
   its correct form, to `.notes-work/<slug>/traps.md`. In `docs/topic-map.md` delete the Queue lines the note answered.
5. **Report** in Russian, short: score, what was corrected, what is weak. Send the notes with
   SendUserFile. The status stays `in-progress` and nothing is committed until the author says so; then
   `done` in the note and DONE in the map.

**Author feedback** becomes a bad → good pair in `.claude/note-examples.md`, not a new rule. A new
version of the judge or the standard is tried first on notes the author has approved and rejected:
it must rank them the way the author did.
