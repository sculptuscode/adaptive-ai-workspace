# Adaptive AI Workspace: technical report

13 December 2026 · evaluation run `pilot1` · model `claude-haiku-5-5` via Claude Code 2.1.346

Revised 14 December 2026: wording and interpretation only. The recorded runs, answer key and all
numbers are unchanged. A user-feedback provenance check was added to the code after the pilot; it
is described separately and was not applied while `pilot1` ran.

## What was built

A memory layer around an existing coding agent. Claude Code runs data-analysis questions in
headless mode against a real public dataset (UCI *Online Retail*, 541,909 retail line items across 25,900 invoices). After a
task ends, the system extracts at most three reusable lessons from the transcript. Each lesson has a
rule, the conditions under which it applies, its exceptions, and a verbatim evidence quote. Lessons
live in SQLite. Before a new task, a selector reads the active lessons and decides, per lesson and
with a written reason, whether it applies; only selected lessons are put in the prompt.

Gates that keep bad lessons out:

- The evidence quote must occur verbatim in the source transcript, or the lesson is stored as rejected.
- A lesson stated by the user, or discovered from the data in a task that ended correct, becomes active.
- Unverified lessons, lessons from tasks that ended wrong, and lessons that contradict an existing one
  are stored as *needs review* and are never used until a person approves them. Approving a
  contradicting lesson marks the lesson it contradicts as superseded, so only one of the pair stays
  active; rejecting it leaves the existing lesson in place. (No contradiction occurred in `pilot1`.)
- Duplicates are merged into the existing lesson as extra evidence.

Why this shape: one agent runtime the owner already pays for (no API key, no paid calls), one SQLite
file, no vector database. With tens of lessons a model-based selector that explains itself is cheaper
to build and easier to audit than embeddings; a keyword pre-filter would be the next step past that.

## Evaluation design

Fixed and committed before any run (`eval/tasks.json`; the curated-notes control and a harness fix
followed in a separate commit, also before any evaluation run): four learning tasks with scripted
user feedback, six held-out test questions, reference SQL and expected answers. The user's
conventions (what counts as revenue, guest checkouts in per-customer metrics, complete months) are
given only as feedback when an answer is wrong. The feedback messages are scripted by the author and
sent automatically; no person typed them during the run. Nothing was written to any memory by hand.

Learning phase: the same four tasks and feedback in three tracks: plain sessions, Claude Code with
its built-in auto memory, and this system. Test phase: each held-out question twice per condition,
one attempt, no feedback, memory frozen.

| Condition | What the agent gets |
| --- | --- |
| Memory off | Only the question |
| Full context | The four plain-track learning transcripts pasted before the question, as condensed recordings: each tool result cut to 400 characters and file contents written by the agent cut to 600 (user and assistant messages and commands kept) |
| Curated notes | The four first-round feedback messages, copied by the author from the scripted feedback: an upper-bound control, not an independent human |
| Claude Code auto memory | Built-in memory as left by the learning track, restored before every test run |
| Adaptive memory | Lessons chosen by the selector |

All conditions used the same model, the same six tools, the same permission rules and the same
budget cap. Every run started in an empty folder outside the repository containing only the database
and the public data dictionary.

### The conditions did not receive the same information

Feedback is sent only after a wrong answer, so what each track was told depends on its own mistakes.
The recorded learning runs show:

| Track (learning) | L1 revenue | L2 `EIRE` | L3 per-customer | L4 complete months |
| --- | --- | --- | --- | --- |
| Plain (feeds full context) | told (1 correction) | right first time, not told | right first time, not told | right first time, **not told** |
| Claude Code auto memory | told (1 correction) | right first time, not told | right first time, not told | right first time, **not told** |
| Adaptive memory | told (1 correction) | right first time, not told | right first time, not told | wrong first time, **told** (1 correction) |

Curated notes contain all four rules, including the `EIRE` and per-customer messages that no track
was ever sent. Consequences for reading the results:

- **T4 is not a fair architecture comparison.** It needs the complete-months rule. The adaptive store
  got that rule from the L4 correction; the full-context history and the auto-memory track never
  contained it. The T4 difference (adaptive 2/2, full context 0/2, auto memory 0/2) reflects this
  information difference and is not evidence of better retrieval or a better memory design.
- **The like-for-like signal is the revenue rule.** All three tracks received the same L1 correction.
  On T1 and T5, which need it: adaptive 4/4, full context 4/4, auto memory 0/4, memory off 0/4.
- **Curated notes had more information than any track.** Their 12/12 is an upper bound.
- In the adaptive store, the `EIRE` and per-customer lessons (L-003, L-006) came from the agent's own
  data exploration in tasks that ended correct, not from feedback.

Isolation is partial, not a sandbox. Claude Code permission rules denied its Read and Edit tools on the
repository and blocked simple Bash reads it could parse, but the agent had Bash as the local OS user, so a
script it wrote could have read the repository. Claude Code's own OS sandbox could not run nested inside
another Claude Code session. As a check, every transcript was scanned for references to the repository
and the answer key: 0 hits in `pilot1`, and tool calls touched only the run folder, the shared read-only
database and the agent's own scratch scripts in `/tmp`. This is what was observed, not a guarantee.

## Results

| Condition | Correct | Would need a user correction | Input tokens / task | Output tokens / task | Time / task |
| --- | --- | --- | --- | --- | --- |
| Memory off | 6/12 | 6 | 66,768 | 2,324 | 16.0 s |
| Full context | 10/12 | 2 | 59,238 | 1,343 | 9.4 s |
| Curated notes | 12/12 | 0 | 64,311 | 1,935 | 14.2 s |
| Claude Code auto memory | 6/12 | 6 | 67,934 | 2,070 | 15.6 s |
| Adaptive memory | 12/12 | 0 | 65,295 + 6,112 selection | 1,952 | 13.2 s + 7.1 s selection |

"Would need a user correction" is the number of test runs whose single answer was wrong. Test runs
received no feedback, so this counts runs that would have required a correction, not corrections
that took place.

| Question | What it probes | Off | Full | Notes | Native | Adaptive |
| --- | --- | --- | --- | --- | --- | --- |
| T1 Germany revenue Q3 | revenue definition | 0/2 | 2/2 | 2/2 | 0/2 | 2/2 |
| T2 Irish customers | `EIRE` label | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| T3 Top 3 customers | guest rows per customer | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| T4 Average monthly revenue | complete months + revenue | 0/2 | 0/2 | 2/2 | 0/2 | 2/2 |
| T5 UK revenue November | exception: keep guest rows | 0/2 | 2/2 | 2/2 | 0/2 | 2/2 |
| T6 Busiest weekday | control, no lesson needed | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |

Token counts include cached prompt tokens as Claude Code reports them. Token totals across all 72
recorded agent runs: about 4.82 M input (mostly cache reads) and 144 k output; memory extraction and
selection calls added about 126 k input and 25 k output.

What the eight extracted lessons look like, and what happened to them: six became active (two stated
by the user, four discovered from data in tasks that ended correct), two went to *needs review*
because they were unverified. The selector used the revenue lessons on T1, T3, T4 and T5, the `EIRE`
lesson on T2, and left out the per-customer lesson on T5 with the reason that a country total is not a
customer ranking. On the control question T6 it injected nothing.

## Findings

1. **Automatic capture from a correction.** In this pilot, Claude Code's auto memory wrote no file
   during the four learning tasks, including the one user correction its track received, and its test
   results equal memory off. This was observed in one configuration (headless `claude -p`, Claude Code
   2.1.346, model alias `haiku`) and is not a claim about how the product behaves in general. An
   informal check of an explicit "remember this" request during development was not recorded and is
   not used as evidence here. The adaptive system turned the corrections its track received into
   lessons with no extra user effort.
2. **On the like-for-like revenue rule, adaptive memory and full context both transferred it** (T1, T5:
   4/4 each); auto memory and memory off did not (0/4).
3. **Matching curated notes, not beating them.** Hand-curated notes also scored 12/12, needed no
   selection call and held more information than any track. The adaptive system's value here is that
   nobody had to write the notes.
4. **Full context's T4 misses follow from its history.** Its source track was never told the
   complete-months rule, so its two T4 failures say nothing about retrieval quality. It was the fastest
   condition (earlier queries were in its context to adapt). With four short sessions its prompt was
   small; it grows linearly with history.
5. **No negative transfer observed on the exception probe.** On T5 a wrongly applied per-customer rule
   would give 952,866.06; no condition produced it, and the adaptive selector excluded that lesson.
6. **Memory is not free.** Including selection, the adaptive condition used about 7% more input
   tokens and about 4 s more per task than memory off. It is not cheaper on these tasks.

## User-feedback provenance (added after the pilot)

In `pilot1` a lesson labelled `user_feedback` by the extraction model became active if its evidence
quote occurred anywhere in the flattened transcript. That would also accept a quote from the task
prompt (which carries injected lessons), an assistant message or tool output, for example tool output
that happens to contain the text `[USER]`.

The code now records, for every user-role turn the workflow itself sends, whether it is the task prompt
or a user feedback turn (`source` on the transcript item, set by the workflow, never parsed from text).
A `user_feedback` lesson is active only if its quote lies inside one of those feedback turns; otherwise
its origin is stored as `user_feedback_unverified` and it waits for review. The same check runs when a
quote is merged into an existing lesson as duplicate evidence. Both the evaluation harness and the local
live mode pass the recorded feedback turns; without them nothing is accepted as user-stated. Other gates
and the selector are unchanged. Offline tests cover genuine feedback, quotes from injected lessons,
assistant text and tool output, forged fields and the duplicate path.

The check was not active during `pilot1`, and the recorded store is not rewritten. A read-only audit of
the recording finds the quotes of both `pilot1` user-feedback lessons (L-001, L-007) inside the scripted
feedback turns of their source runs, not in the task prompts.

## Limits

- Small pilot: one dataset, one model, six test questions, two runs each. No claim of general
  performance or cost savings.
- The conditions did not receive equal information (see above). The headline numbers are not a ranking
  of memory designs.
- The author wrote both the learning and the test tasks so that most tests need a convention the
  learning tasks expose. T6 is a control and T5 an exception probe, but a memory that helps here may not
  help elsewhere. T2, T3 and T6 were solved by every condition.
- The learning tracks differed by chance: the adaptive track needed two corrections, the others one.
- User feedback was scripted, not given by a live person.
- Lesson selection and extraction use the same small model; their quality was inspected by hand for
  this run only.
- Stored transcripts are condensed recordings, not raw sessions: each tool result is cut to 400
  characters, file contents the agent wrote to 600, and the local home path and account name are
  replaced. The full-context condition saw the same condensed form; with raw sessions its accuracy and
  token use could differ.
- Agents wrote scratch scripts in a shared `/tmp`; transcripts show each run only wrote and ran its own
  files. Claude Code also offered a deferred Opus "advisor" tool in every request; session logs show it
  was never called.
- The live mode of the web app runs an agent with Bash as the local user. It is meant for a trusted
  local user only and is not safe to expose or deploy as is. The public replay is a separate static build
  with no server and no live mode.
- Runs used an existing Claude subscription. Nothing was charged; how much of the plan's usage
  allowance the runs consumed is unknown.

Dataset: Chen, D. (2015). Online Retail. UCI Machine Learning Repository, https://doi.org/10.24432/C5BW33, CC BY 4.0.
