# Architecture

How this setup is built, and why each instruction lives where it does. For using it, read [workflow.md](workflow.md); for changing it, [editing.md](editing.md); for why things are the way they are, [decisions.md](decisions.md).

## Principles

1. **One mechanism, one job.** CLAUDE.md for always-on intent, skills for knowledge on demand, an agent for a fresh context, mods for logic and state, permissions for hard limits.
2. **Code for what is deterministic, prose for what needs judgment.** Routing, state, locks, gates and status are code in a mod. Phase instructions, guides and knowledge are markdown.
3. **Prose states intent, configuration enforces it.** Anything that must hold has a mod guard or a permission behind it.
4. **Documents on disk are the handoff.** Every phase and every slice can start in a fresh session, which is also what keeps the token cost down on a Pro plan.
5. **Global stays generic.** Commands, test globs, invariants and conventions of a project live in that project.
6. **Reuse what Anthropic maintains**: `/code-review`, `/security-review`, `skill-creator`, the Explore and Plan agents.
7. **Keep a rule only if it changes behaviour**: "would Claude do this unprompted", not "does Claude know this".
8. **The setup learns**: corrections that repeat become CLAUDE.md lines or skill edits through the retro phase.

## The mechanisms

| Mechanism | Loaded | Context cost | Used for |
| --- | --- | --- | --- |
| `CLAUDE.md` | Every session | Always (about 45 lines) | Intent and rules that apply everywhere |
| `skills/*` | Description always, body when relevant | About 400 characters each | Knowledge and procedures |
| `agents/reviewer.md` | When spawned | A cold start each time | The fresh-context review, once per feature |
| `mods/warden`, `mods/workflow`, `mods/scribe`, `mods/shush`, `mods/carve` | At session start, through `CLAUDE_CODE_PLUGIN_DIRS` | Zero, except what they choose to send | Commands with logic, state, guards that need state, status display |
| Permissions (`settings.json`) | Never in context | Zero | Hard limits that hold even if a mod fails |
| Hooks and status line (`settings.json`) running `stats/hooks/*.py` | On each skill use, session end and status line refresh | Zero | Personal usage logs for the stats dashboard |

## File map

```text
~/.claude/
├── CLAUDE.md              global instructions
├── settings.json          permissions, the rtk hook, the stats hooks and status line, the mods to load
├── skills/                10 knowledge skills
├── agents/reviewer.md
├── mods/warden/           every session: em dashes, safety asks, test integrity, worktrees
├── mods/workflow/         /workflow: phases, the test lock, gates
├── mods/scribe/           every prompt: typos and grammar fixed by Haiku
├── mods/shush/            every prompt: short-answer rules for the reply
├── mods/carve/            /carve: the conversation saved as markdown
├── stats/                 personal usage logs and the dashboard built from them
└── docs/
```

Everything else in `~/.claude` is Claude Code's runtime data, kept out of git by the whitelist `.gitignore`.

## Personal stats

`stats/` logs how this `~/.claude` is used and builds a static dashboard from it. Only sessions run with this config folder are logged: the hooks live in its `settings.json`, so a session run with `CLAUDE_CONFIG_DIR` pointing elsewhere (`~/.claude-team`) logs nothing here.

- **Recording.** Three Python scripts in `stats/hooks/`, wired in `settings.json`, append JSON lines to month files under `stats/data/`, which git ignores: `log_skill.py` on `PostToolUse` of `Skill` and on `UserPromptExpansion` (`skill-usage/`), `log_session.py` on `SessionEnd` with a summary of the transcript, counters only (`claude-usage/`): tokens per model, cache writes per model and cache lifetime, the context size (first reply, peak, average) and each re-cache, a reply after the first that wrote at least half its context to the cache again, with the idle time before it, and `statusline.py` as the status line, which prints nothing and records a point whenever the weekly or five-hour percentage moves a whole point (`claude-limits/`, since only the status line receives `rate_limits`). Every line carries `repo`, the `origin` remote as `host/path` with SSH aliases resolved, and `root`, the main worktree, so worktrees count for their repo. A failing hook exits 1 with one line on stderr and never blocks the session.
- **Backfill.** `make stats-backfill` summarises the transcripts Claude Code still keeps in `projects/`, skipping sessions already logged, and adds the `Skill` tool uses of sessions with no logged skill. Typed slash commands are not backfilled: a transcript does not tell a skill from a mod or built-in command.
- **Build.** `make stats` runs `stats/dashboard/build.py`: it reads the logs, lists my commits in every `root` with local `git log` (merges left out), syncs the GitHub pull requests involving me through `gh` (search `involves:`) and the GitLab merge requests I authored or was asked to review through `glab`, per GitLab host seen in the logs, both incremental from a cache in `stats/data/cache/`, keeps only the commits and requests of repos that appear in the skill or session logs, then copies `src/` to `dist/` with the data as a script and opens the page. A forge that cannot be reached falls back to its cache with a warning.
- **Page.** Plain scripts (`stats.js`, `claude-stats.js`, `code-stats.js`, `charts.js`, `app.js`) on a `file://` page: three views (Skills, Claude Code, Code), a repo picker (all, others without a forge remote, then each repo by last activity), and the current week, month, year or all time. The week is the plan week, from one weekly reset to the next to the minute, its first and last calendar days counted only from or until the reset; before any plan usage is recorded it falls back to Monday to Sunday. The plan cards ignore the repo filter. A repo can be archived (out of the list, under Archived in the picker, still counted in All repos) or deleted (out of every view); both choices live in the browser's `localStorage`, beside the theme, so they hold for that browser only.
- **Tests.** `make stats-test`: Python `unittest` for the hooks, the syncs and the build, `node --test` for the page's statistics.

## Enforcement layers

| What must hold | Prose | Enforced by |
| --- | --- | --- |
| No secret is read | CLAUDE.md, Safety | `Read` deny rules for the Read tool; `warden` asks for any shell command that names a secret file, since the deny rules do not bind the shell |
| Nothing is pushed, deployed or discarded without asking | CLAUDE.md, Safety | `warden` asks for the risky commands, force pushes and `rm -rf`; `/safety` lifts the infra, publish and force-push asks for one session. No settings rule backs it: `settings.json` holds no `ask` or `allow` rules, so the rest is on the prose |
| No em dash | CLAUDE.md, Writing | `warden`: refuses edits, notebook cells, commit messages and GitHub text that add one; rewrites replies; flags the ones a shell command added, from the git diff at the end of the turn |
| No weakened test | CLAUDE.md, How to work; `writing-tests-first` | `warden`: a note on each test edit, a follow-up at the end of a turn for shell changes |
| Claude asks before changing files whether to work in a worktree or the main checkout | CLAUDE.md, How to work | `warden`: a person-only dialog before an edit in a main checkout, the same dialog after a shell command that changed files there; `workflow`: `/workflow new` creates a worktree |
| Tests stay apart from the implementation | `writing-tests-first`, the build phase | `workflow`: the test lock |
| A phase stays in its lane | Phase instructions | `workflow`: each phase's write scope, refused on Edit and Write, noted when a shell command changes a file outside it |
| Gates and unlocks are the user's | Phase instructions | `workflow`: `$.ui.ask` dialogs only a person can answer |
| The workflow state is not tampered with | | `Edit` deny on `.git/claude-workflow/**` for the Edit tool, lock fingerprints in the mod's store that refuse a lock changed by anything else |

## Facts measured on this machine

Run in M0 with a probe mod and headless sessions; they shaped the design.

- **Permission rules match the command after `rtk` rewrites it.** A deny on `Bash(git push:*)` let `git push` through, because `rtk` had turned it into `rtk git push`. Every Bash rule is written twice.
- **A session moved into a worktree by `EnterWorktree` refuses `rtk git ...`**: its isolation check cannot tell where a git command run through `rtk` goes. `git` is in rtk's `exclude_commands` (`~/Library/Application Support/rtk/config.toml`), so git commands run plain everywhere.
- **Ask rules prompt the user in auto mode.**
- **A mod's `tool.call` hook sees the command before `rtk`, and `tool.check` after it.** A failing rewritten command still comes back as an error with its exit code.
- **A tool a mod answers itself skips the permission step.** Approvals go through `$.ui.ask`.
- **A mod cannot run a command from inside its own command hook**: it answers first, then runs it from a timer.
- **Rewritten replies are stored and shown rewritten**, with no flash while streaming.
- **A mod's guards see a subagent's tool calls.** Measured on 2026-11-11 with a headless run in a scratch repo: an agent the workflow mod registered (`workflow:build`) ran the red command, locked the slice through `mcp__workflow__lock`, and its Edit to the locked test and Write to the state folder were refused, exactly as in the conversation. The agent ran on the model of its spec (haiku under a sonnet session), and the tools in its `disallowedTools` were absent from its tool list.

## The mods

All five are TypeScript modules for the Claude Code mod API (early access: it may change between releases), loaded from their folders through `CLAUDE_CODE_PLUGIN_DIRS`, and reloaded when their files change.

**warden** applies to every session:

- typography: refuses a Write, Edit or notebook cell that adds an em dash, and a commit message or GitHub body that holds one; rewrites em dashes in Claude's replies to a spaced hyphen before they are stored; at the end of each turn, compares the em dashes in the git diff and the untracked files with the start of the turn, and queues one follow-up for those a shell command added;
- safety asks: a person-only ask for a built-in list of risky commands (discards, infra changes, gh merges and releases, publishes, `dropdb`), matched with or without `rtk`, in any segment of a compound command, in forms prefix rules miss (`git -C dir reset --hard`), through `env`, `bash -c` and `sh -c`, plus force pushes, `rm -rf`, and any shell command that names a secret file (`.env`, `.ssh/`, `.kube/config`, `.aws/credentials`, `.tfstate`, `.pem`, `.key`). The `/safety` command, obeyed only when typed at the prompt, lifts the asks for terraform, tofu, kubectl, helm, docker, publishes and force pushes for the rest of the session, with `warden: safety off` in the status line; typing it again restores them;
- test integrity: a note when an edit adds `.only` or a skip, removes or changes an assertion, or rewrites a snapshot; at the end of a turn, the same check on the git diff catches shell changes made since the turn started and queues one follow-up;
- worktrees: an Edit, Write or notebook edit on a file that is not ignored, in a repo's main checkout (not a linked worktree), opens a person-only dialog: move the work to a worktree (the call is refused and points to `EnterWorktree`) or allow that checkout for the rest of the session. Edits sent together share one dialog. A shell command run while the session is in a main checkout is bracketed by two snapshots (status and content hash): the files it changed bring the same dialog, and the worktree answer adds a note to the command's result. Edits the person makes between commands are never attributed to Claude. A dismissed dialog or a headless run refuses the edit; a failure of the shell check lets the command's result through unchanged. Files outside any repo, ignored files and linked worktrees are never checked.

**workflow** runs project workflows:

- the `/workflow` command, whose bookkeeping (status, lists, closing) costs no model turn;
- `/workflow new` creates a worktree `<repo>-<slug>` on `feat/<slug>` next to the repo, except in a linked worktree that runs no workflow yet, where it asks for the branch;
- the state in `<git common dir>/claude-workflow/`, uncommitted, shared by every worktree, written only by the mod;
- seven tools for Claude (`handoff`, `advance`, `lock`, `verify`, `unlock`, `progress`, `finish`), registered only in repos with a workflow;
- the test lock: a slice's tests are locked once the mod saw the exact test command fail on the current code, and the slice closes once it saw every check pass on the current code. The mod never runs project code: it watches the commands Claude runs through Bash;
- guards: locked tests refused to Edit and restored after a shell change, each phase limited to the files it may write, `ExitWorktree` with `action: "remove"` refused inside the worktree of an open or done workflow, or when the worktree the session entered is one, and when git cannot resolve either repository (a shell command that deletes a worktree is the permission system's to govern);
- prompts composed per step: for the conversation, the phase file without its agent sections, the agent to spawn with its model and effort, and the state; for the build agent, the checks, with the slice and the design sections it names added at each spawn by an `agent.spawn` hook;
- the model plan: one model and effort per step in the state file, the default plan when it is missing, and the step's default for any entry naming Fable, `max` or an unknown value;
- one agent per step of the workflow's size (`workflow:map`, `setup`, `spec`, `design`, `slice`, `build`, `review`), registered with `$.agent.register` for the workflow on the current branch at `session.start`, which a reload of the mod runs again (and for a new workflow at `/workflow new`), each on its plan model and effort, with the `## Agent` section of its phase file (the map's is the `## Map agent` section of `phases/design.md`) and the shared worker rules as its prompt, and `advance`, `handoff`, `unlock` and `AskUserQuestion` withheld. `workflow:review` is limited to `Read`, `Grep`, `Glob` and `Bash`, and its prompt starts with `agents/reviewer.md`, found two folders above the mod, or a short built-in reviewer prompt when that file is missing. The Agent tool spawns a registered agent as registered only from the next turn on, so a gate, a plan change or a verified slice that registers them again ends the turn and hands the next phase or slice to the conversation with a submitted prompt. The conversation keeps the `## With the user` section: it asks the questions, spawns the agent and relays its report;
- the hand-over after a slice: `mcp__workflow__verify` called from an agent records that agent in `$.state`, which a reload of the mod keeps, and answers it "finish your report"; when that agent's `turn.complete` arrives, the mod asks the next-slice dialog in the conversation's context (unless `auto_next` is on or technical decisions are off) and submits the next step to the conversation once its own loop is idle (from each `turn.start` to each `turn.complete` of the main loop, the queue going after a tick only when no turn started in between; apart from the band, which a dialog sets to "waiting for you" mid-turn), joined with any other hand-over that waited;
- the lanes, when a workflow commits: up to 3 slices build at once, each in its own git worktree and branch beside the workflow's. The `agent.spawn` hook reads the slice from the spawn prompt, creates the lane and rewrites the agent's `cwd` into it; the agent's tool calls resolve the lane by its branch, with a lock, runs and tree index of its own and writes outside the lane refused. When a lane's agent ends with its slice verified, the mod merges the lane into the workflow branch in the workflow's worktree (`git merge --no-ff --no-commit`, the tick of `slices.md`, a commit), refuses a merge that would drop a line of a locked test, folds the lane's locked tests into the workflow lock and removes the worktree and the branch without forcing; a conflict aborts the merge and keeps the lane for an agent to resolve. The merges of a workflow run one at a time. Every read-modify-write of a workflow's state runs in a queue per workflow, since lanes write it at the same time;
- the ending, when a workflow closes: with the worktree clean (`git status --porcelain`) and the branch pushed (`git rev-list @{u}..HEAD` empty), a dialog naming the worktree, the branch and its ignored files offers to remove them. The mod remembers in `$.state` the worktree the conversation entered with `EnterWorktree`, since `$.session.root()` also follows a worktree move; whether the session is inside the worktree comes from the top level git resolves for its folder, never from the folder's path. A session in it is told to leave with `ExitWorktree` (`keep`) and call `finish`, which is refused inside the worktree, from an agent and without the yes kept in the mod's memory, checks again (an ignored entry the dialog did not name included), then runs `git worktree remove` without `--force` from the main checkout and `git branch -D` only when `refs/heads/<branch>` points at its upstream's commit.

**scribe** fixes each prompt before Claude reads it:

- a `prompt.submit` hook sends the prompt to Haiku (low effort, 4 s timeout) with orders to fix spelling, grammar and punctuation only, in the prompt's own language, and to leave code, paths, URLs and `@mentions` as written;
- only prompts the person typed (composer or Remote Control) of 3 words or more and under 2,000 characters; slash commands, engine prompts, notifications and long pastes go as typed;
- the correction is dropped when its length moves more than 25% (an answer instead of a fix), when it changes a protected span (fenced or inline code, a URL, a path, an `@mention`), or when it adds an em dash;
- a toast lists what changed (`scribe: teh → the`). The transcript stores the corrected text, so the toast is the only trace of the typed one;
- it fails open: a timeout, an API error or a failed hook sends the prompt as typed. Each prompt costs one Haiku call and about a second.

**shush** keeps chat replies short:

- a `prompt.submit` hook attaches its rules (answer first, no preamble or recap, one idea per sentence, caveats and exact payload kept, full prose for risky or design work) as hidden context beside each prompt, so they sit next to the latest turn instead of only in CLAUDE.md;
- only prompts the person typed (composer or Remote Control); slash commands, engine prompts, notifications and headless runs go without them, and subagents never see them because their prompts come from the Agent tool;
- a prompt ending in a spaced `++` goes without the rules for that one reply, the `++` removed; `/shush off` and `/shush on`, obeyed only from the person, switch them for the session, with `shush: off` in the status line; every new session starts with them on;
- listed before `scribe` in `CLAUDE_CODE_PLUGIN_DIRS`, so its hook runs first and strips the `++` before Haiku could drop it as punctuation;
- no model call: about 300 tokens of context per typed prompt.

**carve** saves the conversation on demand:

- `/carve` writes the main conversation so far to `.claude/carve/<date>-<time>.md` under the session's working directory: each prompt under `## You`, each answer under `## Claude`;
- only the text: tool calls, tool results and subagents' conversations are left out, and an answer split around tool calls is joined into one section;
- the folder holds a `.gitignore` of `*`, so the files stay out of git whatever the repo ignores;
- no model call and no context cost: the command answers itself and the model never sees it.

The phase files, guides and templates are markdown inside the workflow mod. If the API breaks after an update, they still work by hand (see [editing.md](editing.md)).

## Token budget

What costs on a subscription: every turn resends the whole context; every agent is a cold start; verbose command output (reduced by `rtk`); high effort. Hence:

- one agent run per step, and one `workflow:build` run per slice, so each slice starts from a fresh context while the conversation chains the slices without clearing; the agents' prompts name the exact documents to read, to keep each cold start short;
- the mod's bookkeeping and status line cost nothing;
- nothing workflow-related is loaded in a repo without a workflow;
- spec, design, slice and inspect are reasoning-heavy (Opus, high effort); the build is well specified by then (Sonnet, or Opus at medium effort);
- every subagent gets an explicit model and effort from the `choosing-model-and-effort` skill: Haiku for lookups, Sonnet for well-specified work, Opus for reasoning, `xhigh` only when earned, never Fable or `max`.
