# Adaptive AI Workspace

**Author and portfolio** · Yasin Pasaalioglu · <https://yasinpasaalioglu.com> · <https://github.com/sculptuscode>

A small, working demonstration of an AI agent memory that learns reusable lessons from tasks the agent
has actually done, and applies only the relevant ones to new tasks.

The problem it addresses: a user corrects a coding agent ("revenue means product lines only"), and the
next session makes the same mistake again. Here, a finished task is turned into lessons with a verbatim
evidence quote, a rule, when it applies and when it does not. Before a new task, a selector decides per
lesson, with a written reason, whether it fits; only those lessons are injected.

- **Agent:** Claude Code CLI in headless mode (`claude -p`), signed in with an existing subscription.
  No API key.
- **Task environment:** data-analysis questions on the public UCI *Online Retail* dataset
  (541,909 retail line items across 25,900 invoices, CC BY 4.0). The data has real quirks: postage and fee lines mixed
  with products, cancellations, guest checkouts without a customer ID, Ireland stored as `EIRE`,
  and a final month that stops on 9 December 2011.
- **Memory:** one SQLite file. No vector database.
- **Evaluation:** a small pre-registered pilot (`pilot1`): 4 learning tasks, 6 held-out questions, 5
  conditions, 2 runs each. Results and their limits are in [`report/REPORT.md`](report/REPORT.md).
  Read its section on unequal information before comparing conditions.

## Two ways to use this repository

| | Public replay | Local technical reproduction |
| --- | --- | --- |
| What it is | Static pages over the recorded `pilot1` runs | The full system: agent runs, lesson extraction, live mode, evaluation |
| Needs | A browser and any static file server | Python 3.11+, uv, Claude Code signed in, the dataset download |
| Calls a model | Never | Yes, on your machine and your Claude plan |
| Changes memory | Never | Yes, in a local SQLite store |

### Public replay (no account, no model, no backend)

`replay/` is a static build: `index.html`, `app.js`, `style.css` and `replay.json` (the recorded runs,
lessons and selection decisions of `pilot1`). Playback makes zero external network requests and zero
live model calls. It loads files from the static host and shows recorded system behaviour. Evidence
of a production AI backend is outside the scope of this replay. Serve it with any static host:

```bash
python3 -m http.server -d replay 8000     # then open http://127.0.0.1:8000
```

(Opening `index.html` straight from disk does not work, because browsers block reading `replay.json`
from a `file://` page.) Overview, Memory and Evaluation are interactive: open any run's recorded
transcript, expand a lesson's evidence and status, read why each lesson was used or left out.

To rebuild it from the recorded evaluation: `python3 scripts/build_replay.py` (writes `replay/`;
the build rejects references to live endpoints, local paths and external runtime resources).
The output folder must be new or empty: an existing non-empty folder is refused and nothing in it is
changed, so rebuild into a new folder, e.g. `python3 scripts/build_replay.py --out replay-2`.

### Local technical reproduction

Requirements: Python 3.11+, [uv](https://docs.astral.sh/uv/) (only to build the database), and
Claude Code signed in (`claude` on PATH).

```bash
uv run --no-project --with openpyxl python data/build_db.py   # downloads and converts the dataset
python3 scripts/verify_answer_key.py                            # recomputes every expected answer
python3 -m unittest discover tests                              # offline tests, no model calls
python3 -m aw.server --tag pilot1                               # http://127.0.0.1:8765
```

The local web app shows the same replay plus a **Live run** tab that runs Claude Code on your machine.
Live memory starts from the recorded lessons and can be reset. Read the next section before using it.

Reproduce the evaluation (under 10 minutes with parallel conditions; uses your Claude plan's usage):

```bash
python3 scripts/run_eval.py learn --tag mytag
python3 scripts/run_eval.py test --tag mytag --reps 2
python3 scripts/summarize.py mytag
```

Agent workspaces are created under `~/.cache/adaptive-workspace` (override with `AW_WORK_DIR`),
outside the repository.

## How it works

```
task ─▶ Claude Code runs it in a clean folder ─▶ answer (+ user correction if wrong)
                                                     │
                     transcript ─▶ extract ≤3 lessons (rule, applies when, not when, evidence quote)
                                                     │
                     gate: evidence must appear verbatim in the transcript
                           user-stated: quote must be inside a recorded user feedback turn
                           user-stated or verified ─▶ active
                           unverified / task failed ─▶ needs review (a person approves)
                           contradicts a lesson     ─▶ needs review; approving it supersedes the other
                           unsupported quote        ─▶ rejected
                                                     │
new task ─▶ selector reads only active lessons, decides per lesson with a reason ─▶ inject selected
```

| File | Role |
| --- | --- |
| `aw/agent.py` | Runs `claude -p` with a fixed model, tool set, permission rules and budget cap; parses and condenses the stream |
| `aw/memory.py` | Lesson extraction, evidence and provenance gates, conflict handling, per-task selection |
| `aw/store.py` | SQLite schema: runs, lessons, lesson sources, selection decisions |
| `aw/workflow.py` | Clean workspace per run, task prompt and feedback turns (with their recorded source), grading |
| `aw/replay.py` | Read-only replay payload of a recorded evaluation |
| `aw/server.py` | Local web app: replay plus controlled live runs (trusted local use only) |
| `web/` | The UI. `app.js` is replay only; `live.js` is the local Live tab and is not in the static build |
| `eval/tasks.json` | Pre-registered learning tasks, scripted user feedback, test tasks, reference SQL, expected answers |
| `results/pilot1/` | The recorded evaluation: SQLite store, summary, metadata |
| `scripts/` | Evaluation runner, summary, answer-key check, static replay build, replay video recorder |
| `report/REPORT.md` | Short technical report with the results and limits |

User feedback provenance: the workflow marks each user-role turn it sends as the task prompt or a user
feedback turn. A lesson labelled as user feedback is activated only if its evidence is inside a recorded
feedback turn, never because of the model's label or a `[USER]` prefix in the flattened transcript. This
check was added after `pilot1` and was not active while it ran.

## Isolation and safety

The agent runs as your OS user with Bash. This is not a sandbox. What is in place:

- Each run starts in an empty folder outside the repository, with only the database and the public data dictionary.
- Claude Code permission rules deny its Read and Edit tools on the repository, and Claude Code also
  applies the read rule to Bash commands it can parse (a plain `cat` of a repository file was blocked in testing).
  A script the agent writes, for example in Python, can still read any file your OS user can read.
- Because of that gap, every recorded transcript is scanned for references to the repository and the
  answer key. In the `pilot1` run the scan found 0 hits, and the tool calls touched only the run folder,
  the shared read-only database and the agent's own scratch scripts in `/tmp`. This is observed
  behaviour in one pilot, not a guarantee.
- Claude Code's own OS sandbox (bubblewrap) could not be used: it fails when Claude Code is started from
  inside another Claude Code session, as it was here.

The live mode is for a trusted local user only. The server listens on 127.0.0.1, but a live question
runs an agent with Bash on your machine with your permissions. Do not expose it to a network or
deploy it. To share the demo, use the static replay.

## Demo video

The replay MP4 is kept out of the Git repository. To record a walkthrough locally, use the optional
`scripts/record_video.mjs` against a locally served `replay/`. The recorder needs `playwright-core`,
Chrome and ffmpeg.

## Limits

Transcripts are condensed recordings, not raw sessions: each tool result is cut to 400 characters and
file contents written by the agent to 600, and the local home path and account name are replaced. The
full-context condition saw the same condensed history.

This is a portfolio demonstrator, not a product or a benchmark. The evaluation is a small pilot on
one dataset with one model; see `report/REPORT.md` for the numbers and what they do not show.

## Data and attribution

Dataset: Chen, D. (2015). Online Retail. UCI Machine Learning Repository. https://doi.org/10.24432/C5BW33
Available under CC BY 4.0 at https://creativecommons.org/licenses/by/4.0/.
`data/build_db.py` downloads the full dataset and checks its hash.

**Excerpts and derived aggregates; modified.** Recorded transcripts and `replay.json` contain
filtered and aggregated query outputs, including customer IDs, product descriptions and totals.

## Licence

The [MIT licence](LICENSE) covers the original source code only. [NOTICE](NOTICE) records the
CC BY 4.0 dataset attribution, modifications and separate transcript provenance.
