@AGENTS.md

## Claude Code specifics

- `AGENTS.md` above is binding; this file only adds what is Claude-specific.
- Writing a note: follow `.claude/commands/note.md` (`/note <topic>`) step by step; it is the only
  description of the process (a fresh writer agent and fresh check agents, no agent files).
- Slash commands in `.claude/commands/`: `/note`, `/update-guide`.
- Hooks in `.claude/settings.json`: a pre-write secrets/personal-data block and the fact-check
  gate (`track-note-edits.js` + the Stop hook `enforce-review.js`).
