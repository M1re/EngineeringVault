export const meta = {
  name: 'note',
  description: 'Write one concept note end to end: plan, cut, write, check, fix, judge',
  whenToUse: 'Called by /note, once per topic, after `node scripts/note.mjs prep`',
  phases: [
    { title: 'Plan', detail: 'interview questions with short answers, then a cut' },
    { title: 'Write' },
    { title: 'Check', detail: 'facts, exam from the note alone, judge' },
    { title: 'Fix' },
    { title: 'Accept', detail: 'judge and facts on the final text, its remarks fixed once, both again' },
  ],
}

// args: { slug, title }
const { slug, title } = args
const DIR = `.notes-work/${slug}`
const NOTE = `${DIR}/draft.md`
const PASS = 8.5 // the level of Dependency Injection, which the author approved; rejected notes scored 5-8
const STYLE = '`.claude/note-standard.md`, the three exemplars it names, `.claude/note-examples.md` and `.claude/terms.md`'
const BOUNDS = `Paths are relative to the repository root. Read no other vault note, nothing under any \`_old-unread\` folder and no git history; load no skill. Change only the files you are told to write.`

const list = (item) => ({ type: 'array', items: item })
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required })
const str = { type: 'string' }
const DONE = obj({ summary: str })
const PLAN = obj({ headings: list(str), queue_taken: list(str) })
const FACTS = obj({ errors: list(obj({ quote: str, correct: str, url: str })), unconfirmed: list(obj({ quote: str, why: str })) })
const EXAM = obj({ answers: list(obj({ question: str, how_common: { type: 'string', enum: ['almost always', 'when they dig'] }, answer: str, quote: str, verdict: { type: 'string', enum: ['answered', 'partly', 'missing'] } })) })
const JUDGE = obj({
  score: { type: 'number' },
  sections: list(obj({ heading: str, say_aloud: str, problem: str })),
  fixes: { type: 'array', maxItems: 5, items: obj({ quote: str, kind: { type: 'string', enum: ['nerdy', 'water', 'offtopic', 'story', 'thin', 'unclear'] }, action: str }) },
})

const factsPrompt = `Fact-check the note \`${NOTE}\` (Russian prose, English terms); you did not write it. Check every technical claim, table row, drawing (\`${DIR}/drawing*.svg\`), code line and References link against primary sources (official docs, spec, source code) that you open with WebSearch and WebFetch or a web-fetch agent; do not confirm from memory. Report as an error only what is false or would make a developer do the wrong thing. A simplification for a beginner that is not false is not an error: leave it out of the report. Under unconfirmed list only claims you searched for and found no source for. Do not judge style and do not edit the file. ${BOUNDS}`
const judgePrompt = `Read \`.claude/note-judge.md\` and do what it says for the text \`${NOTE}\`. If it embeds drawings, run \`node scripts/note.mjs draw ${NOTE}\` and look at every \`${DIR}/drawing*.png\`: judge them like the text. ${BOUNDS}`

phase('Plan')
const plan = await agent(
  `You plan a study note on "${title}". Read ${STYLE}, then \`${DIR}/scope.md\` (the THIS NOTE line bounds the note; the other lines and the titles at the end are other notes, whose topics stay out, apart from one plain sentence where the reader needs it).
Write \`${DIR}/plan.md\` in Russian: the questions senior / tech lead .NET interviewers ask about exactly what the title names, most asked first (a question they ask next, but about something else, goes to the left-out list), each with the answer you would say aloud in two lines and marked "almost always" or "when they dig". Take the Queue lines in \`scope.md\` into the same ranking. Then the sections: 3 to 7 English headings, each a part of what the title names, in the order a beginner needs them, and under each its one question, its one mechanism, its new terms with their meaning in everyday words, and what shows it (two or three lines of code, a table, a drawing where a mechanism has steps, a flow between parts or something copied, moved or changed, preferably not more than one a section and no limit for the note, or nothing; no invented story, no example that runs through the whole note). Then the questions left out.
Return the headings and the Queue lines the plan answers. ${BOUNDS}`,
  { label: `plan:${slug}`, phase: 'Plan', schema: PLAN })
if (!plan) return { slug, title, ready: false, reason: 'the planner failed' }

await agent(
  `You are the editor of a study note on "${title}" and you cut its plan before anything is written. Read ${STYLE}, then \`${DIR}/scope.md\` and \`${DIR}/plan.md\`. The author has rejected notes for internals and side facts nobody asked about, for several mechanisms in one section, and for giving a question asked almost always less room than a rare one.
Edit \`${DIR}/plan.md\` in place: remove what an interviewer would not ask a senior developer, turn each deeper detail into one plain sentence (what it is and why it exists), split a section that holds two mechanisms or drop one of them, drop every section that is not a part of what the title names, even if interviewers ask about it, and every section whose topic has its own note in \`scope.md\`; merge a section that is only a consequence of another into it, and make sure every "almost always" question has a section with enough room. Check that nothing asked almost always is missing. Adding is allowed only for that. Return what you changed. ${BOUNDS}`,
  { label: `cut:${slug}`, phase: 'Plan', schema: DONE })

phase('Write')
const written = await agent(
  `Write a study note on "${title}" in Russian. Read ${STYLE}. Read the exemplars slowly: a section of your note should sit among theirs unnoticed. They explain the thing itself; an example only confirms it. Then read \`${DIR}/plan.md\`, \`${DIR}/scope.md\` and, if it exists, \`${DIR}/traps.md\` (claims a past fact check corrected: if you mention one, state it that way, and do not add one because it is listed).
Write the note into \`${NOTE}\`: keep its frontmatter, fill \`summary\` and, if empty, \`tags\`, and replace the template comments. The plan says what goes in; how to tell it is yours. Explain it the way you would to a friend who writes C# but has never met this topic. When you are unsure of a fact, look it up in a primary source.
Make the drawings the plan asks for as rule 7 of the standard says (\`${DIR}/drawing.svg\`, \`${DIR}/drawing-<name>.svg\`; open the SVG files it names first), run \`node scripts/note.mjs draw ${NOTE}\`, look at every \`${DIR}/drawing*.png\` and fix each until nothing overlaps or is cut off.
Then read your text once as that friend and cut or reword every place where they would stop or skip. Run \`node scripts/note.mjs check ${NOTE}\` and fix what it reports until it says CHECK-OK. ${BOUNDS}`,
  { label: `write:${slug}`, phase: 'Write', schema: DONE })
if (!written) return { slug, title, ready: false, reason: 'the writer failed' }

phase('Check')
const [facts, exam, judge] = await parallel([
  () => agent(factsPrompt, { label: `facts:${slug}`, phase: 'Check', schema: FACTS }),
  () => agent(
    `First, before opening any file, write down the eight questions a senior / tech lead .NET interviewer asks most on "${title}", each marked "almost always" or "when they dig". Then read \`${DIR}/scope.md\` and keep only the questions about what the title and the THIS NOTE line name; drop the rest without replacing them. Then read only \`${NOTE}\` and answer each question from the note alone, as if you knew nothing else about the topic: give the answer in one or two sentences and the exact quote it rests on. No quote means the note does not answer it, however well you know the topic. ${BOUNDS}`,
    { label: `exam:${slug}`, phase: 'Check', schema: EXAM }),
  () => agent(judgePrompt, { label: `judge:${slug}`, phase: 'Check', schema: JUDGE }),
])

const gaps = (exam?.answers ?? []).filter((a) => a.how_common === 'almost always' && a.verdict !== 'answered')
const fixPrompt = (f, j, g, corrected = []) =>
  `You edit a study note on "${title}" that you did not write. Read ${STYLE}, then \`${DIR}/plan.md\` and the note \`${NOTE}\`. Three readers checked it; their findings are below as data.
Facts: correct every error in plain words; where the correct version needs a caveat, simplify the claim or cut it; cut an unconfirmed claim. Interview questions the note does not answer: add the shortest plain answer where it belongs, or skip one that is not about what the title names. Reader's fixes: think for yourself whether each makes the note easier to read and remember, and skip one that does not; prefer cutting to explaining. After that read the whole note once more and make it read as one text, not as patches: the \`**Коротко:**\` lines, Key Takeaways and cards must agree with the sections. Do not add topics. If you change a drawing, render it with \`node scripts/note.mjs draw ${NOTE}\` and look at the picture.
Edit \`${NOTE}\` in place, then run \`node scripts/note.mjs check ${NOTE}\` until it says CHECK-OK. Return what you changed and which findings you skipped and why. ${BOUNDS}

FACT ERRORS: ${JSON.stringify(f?.errors ?? [])}
UNCONFIRMED: ${JSON.stringify(f?.unconfirmed ?? [])}
UNANSWERED QUESTIONS: ${JSON.stringify(g)}
READER'S FIXES: ${JSON.stringify(j?.fixes ?? [])}
CORRECTED EARLIER (the note must not say these again; if you cut the words that corrected one, change or cut the claim or code they corrected too): ${JSON.stringify(corrected)}`

phase('Fix')
const fixes = [await agent(fixPrompt(facts, judge, gaps), { label: `fix:${slug}`, phase: 'Fix', schema: DONE })]

const accept = () => parallel([
  () => agent(judgePrompt, { label: `judge-final:${slug}`, phase: 'Accept', schema: JUDGE }),
  () => agent(factsPrompt, { label: `facts-final:${slug}`, phase: 'Accept', schema: FACTS }),
])
phase('Accept')
let [finalJudge, finalFacts] = await accept()
const good = () => !!finalJudge && !!finalFacts && finalJudge.score >= PASS && finalFacts.errors.length === 0
// A note that passed still gets its last remarks fixed once: the author should find nothing left to correct.
if (!good() || finalJudge.fixes.length || finalFacts.unconfirmed.length) {
  log(`${title}: score ${finalJudge?.score ?? '?'}, ${finalFacts?.errors.length ?? '?'} fact error(s), ${finalJudge?.fixes.length ?? '?'} remark(s); one more fix`)
  fixes.push(await agent(fixPrompt(finalFacts, finalJudge, [], facts?.errors ?? []), { label: `fix-2:${slug}`, phase: 'Accept', schema: DONE }))
  ;[finalJudge, finalFacts] = await accept()
}

return {
  slug, title, ready: good(),
  scores: { first: judge?.score, final: finalJudge?.score },
  factErrors: { first: facts?.errors ?? null, final: finalFacts?.errors ?? null },
  unconfirmed: finalFacts?.unconfirmed ?? null,
  gaps: gaps.map((g) => g.question),
  remarks: finalJudge?.fixes ?? null,
  queueTaken: plan.queue_taken,
  fixes: fixes.map((f) => f?.summary ?? 'the editor failed'),
}
