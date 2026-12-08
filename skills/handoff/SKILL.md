---
name: handoff
description: Write an execution spec to .handoff/plan.md, run it with dsh (DeepSeek Harness) with full access inside a throwaway microVM on a clone of the repo, verify and review the result, report, and apply the changes to the repo when the user approves. Use when the user says "hand off" or "hand it off to dsh", "send it to the executor", "run it in dsh", "use dsh", "use deepseek", "have deepseek/dsh do it", "run it in a vm", "dsh-vm", or otherwise asks to stop planning and let DeepSeek implement the work. (handoff-local runs dsh on the host without a VM.)
allowed-tools: Read, Glob, Grep, Write, Bash(dsh-vm:*), Bash(git rev-parse:*), Bash(git status:*), Bash(git diff:*)
---

Do not implement anything yourself. You plan, the executor implements, you verify.

EXECUTOR: dsh-vm run (dsh --profile headless --permission-mode danger-full-access, in a microVM)

The VM sees only a clone of the repo in a run dir, the DeepSeek key and the network. Inside
it dsh runs as root with no sandbox and no approvals: it may `dnf install` system packages,
install npm/pnpm/yarn packages, compile native code (gcc, make), run headless Chromium
(`chromium-browser`), and use the network. It has no SSH keys, no gh token and no git
remote, so it cannot push. Your real repo is untouched until step 6.

If `dsh-vm` is not installed or podman/krun is unavailable, say so and offer handoff-local.

## Cache discipline

The executor's provider caches the prompt prefix: the fixed prompt in step 3, then
`.handoff/plan.md` as the executor reads it, turn after turn. Cached input costs a small
fraction of uncached input. If one byte near the top changes, everything after it is
uncached for the rest of the run, so a small "improvement" to the plan can cost far more
than it saves. These rules keep the prefix byte-identical:

- **Never rewrite `.handoff/plan.md` once the executor has started.** That includes typo
  fixes, rewording, reordering, and fixing a wrong Acceptance command. Before the first run
  (step 2) you may edit it freely. After that, add an `## Amendments` section at the end of
  the file, or append to it if it is already there. Each amendment names the section and
  item it overrides and says what is now true. Earlier text stays exactly as it is.
- **Never put anything that changes between runs in the executor prompt:** no timestamp,
  date, run ID, branch name, or per-run note. Use the step 3 command word for word. Anything
  that differs per run goes in `## Amendments`.
- If the plan seems to need a rewrite partway through, don't rewrite it. Append an
  amendment, or stop and tell the user that the task needs a new plan.

## 1. Preflight

- If the request is exploratory or leaves the scope open (e.g. "look into", "what could we
  add", several possible features), stop here. Look into it, give the user the options with
  a recommendation, and wait for them to choose. Do not write the spec until the scope is
  agreed; the spec holds decisions only.
- Run `git rev-parse --show-toplevel`. If it fails, stop: the handoff needs git as its undo
  button. Tell the user to `git init` (or offer to) and stop.
- Work from that top-level directory for every step below.
- Run `git status --porcelain -- . ":(exclude).handoff"`. If anything is listed, stop and ask
  the user to commit or stash first, so the executor's diff is exactly its own work.
- If `.handoff/.gitignore` does not exist, write it with these two lines:
  `report.md` and `last-run.log`.
- Check how old the VM image is:
  `echo $(( ($(date +%s) - $(podman image inspect --format '{{.Created.Unix}}' localhost/dsh-vm:latest 2>/dev/null || echo 0)) / 86400 ))`
  prints its age in days (a huge number if the image is missing). If it is 30 or less, say nothing
  and go on. If it is over 30, tell the user in one line ("Rebuilding the VM image first: it is N
  days old; about 5–10 minutes"), then:
  1. `git -C "$(dirname "$(readlink -f "$(command -v dsh-vm)")")/.." pull --ff-only` picks up the
     latest dsh-vm (new agent version, Fedora). If it fails, say so in one line and carry on.
  2. `dsh-vm build --no-cache` with the Bash tool's `run_in_background: true` and
     `timeout: 1800000`. Wait for it to finish. If it fails, stop and show the user its last lines.
  3. Tell the user in one line that the image is rebuilt, and go on.
- Run `dsh-vm list`. If an earlier run of this repo is listed, ask the user whether to apply
  or clean it before starting a new one; don't leave old runs piling up.

## 2. Write the spec

Write `.handoff/plan.md` with exactly these sections:

    ## Goal
    ## Files to touch
    ## Steps
    ## Acceptance
    ## Parallel work
    ## Constraints
    ## Out of scope
    ## If blocked

- Decisions only — no reasoning, no alternatives, no hedges. Assume the executor has none
  of this conversation: name exact file paths, function names, commands, and versions.
- **Acceptance** is a list of runnable commands, each with its expected result
  (e.g. `npm test` exits 0; `node greet.js` prints `hello`). No prose-only criteria.
- **Parallel work** decides delegation for the executor:
  - Split into named workstreams when the task has two or more substantial pieces that
    share no files and need no result from each other (e.g. backend endpoint + frontend
    page + docs). For each workstream list: the files it owns, its steps, and its own
    acceptance command. Then add one final integration step for the lead that runs the
    full **Acceptance** after all workstreams finish.
  - Otherwise write `None — do it sequentially.` Small tasks, tightly coupled changes,
    or anything touching the same files stay sequential; delegation overhead is not free.
- **Constraints** always includes: do not commit, push, or switch branches. A step may touch a
  file outside **Files to touch** when it has to — the clone lives in a throwaway VM and is
  discarded — but every such file must appear in the report under "outside the plan", one line
  each saying why. Installing dependencies (`npm ci`, `dnf install`) and temporary files outside
  the repo are fine. It also always includes: the only checks to run are the **Acceptance**
  commands; don't write or run extra end-to-end tests, and don't run a script against a server
  or service the plan doesn't set up for it. If something outside Acceptance fails, note it in
  the report and finish.
- **Constraints** also always includes, so a stopped run never loses work: write every output
  the report or a later step needs (balance JSON, measurements, screenshots, logs) under
  `.handoff/results/` in the repo clone, never under `/tmp` (the VM's `/tmp` is gone when the VM
  stops; the clone stays, isolated as before); and append each step's outcome to
  `.handoff/report.md` as soon as the step finishes, not only at the end.
- The clone has no `node_modules` or other ignored files. If Acceptance needs them, make
  installing them (e.g. `npm ci`) the first step.
- Browser checks: the VM has `chromium-browser` (headless) and 2 GB of RAM. Ask for one
  browser at a time. If the project already uses Playwright or Puppeteer, use its own setup
  and scripts (`npx playwright install chromium` is fine; browser downloads are cached between
  runs). For a quick one-off check in a project without one, point it at the system Chromium:
  `executablePath: '/usr/lib64/chromium-browser/chromium-browser'`.

Then check the **Acceptance** commands, before the executor spends anything on them. The
code does not exist yet, so this tests the command, not the result:

- Check each command whose flags, paths, or arguments depend on the installed tool (test
  runners, linters, build tools). Skip commands that only run a file the plan creates
  (`node greet.js`) or standard git commands.
- Make a new temporary directory outside the repo with `mktemp -d`. Put the smallest
  example there that the command needs, in the layout the plan uses (e.g. one passing test
  file in `lib/`), and run the command from that directory. This example is the only code
  you write, and it never goes in the repo.
- If the command itself fails (unknown flag, tool missing, a path read the wrong way), fix
  it in `.handoff/plan.md` and check it again. If you cannot make it work, stop and tell the
  user.
- If a command cannot be tried on a small example (a full app build, anything needing a
  running service), leave it as written and name it in your report as unchecked.

**Time budget.** Before running, add up the plan's long steps (each balance run, build, test
suite or browser check at its measured or estimated minutes in the VM, plus ~15 minutes for
implementation). If the total is over 80 minutes, split the work into several smaller plans run
one after another (e.g. one tuning round or one hero per run). Never launch a plan you expect to
come within 30 minutes of the 110-minute limit.

## 3. Run the executor

From the top-level directory, run the EXECUTOR with the Bash tool,
`run_in_background: true` and `timeout: 7200000` (120 minutes, the Bash tool's maximum; its default
background limit of 30 minutes would kill a long run early). dsh-vm stops the VM itself after
`DSH_VM_TIMEOUT_MIN` (110 by default); keep that at 110 or less so dsh-vm, not the Bash tool, ends
a run that runs out of time. Use the `DSH_VM_CPUS` / `DSH_VM_MEMORY` the README's Resources section
recommends for this host. dsh-vm clones the repo (with `.handoff/`) into a new run dir,
prints its path first, and writes dsh's output to `<run dir>/.handoff/last-run.log`:

    dsh-vm run "Implement .handoff/plan.md exactly as written. Before you finish, write .handoff/report.md listing files changed, commands run and their results, anything you could not do, and the exact next step. If a step is wrong or impossible, stop and report instead of improvising. Do not commit, push, or switch branches. If the plan's Parallel work section lists workstreams, delegate each one to a teammate or subagent with your agent-team or subagent tools, give each only its own files, wait for all of them, then run the integration step yourself; say in the report which workstreams were delegated."

Right after starting it, read the background command's output once to get the run dir (its
first line; it appears within a few seconds). Tell the user the executor is running in a
microVM and give them both ways to watch it live in a terminal (Ctrl+C stops watching, not the
run):

    dsh-vm log
    tail -f <run dir>/.handoff/last-run.log

Do not poll after that; you will be notified when it exits. You don't need to watch for a stuck
run: dsh-vm stops the VM itself when no file in the run dir changes for 15 minutes
(`DSH_VM_STALL_MIN`; 0 turns it off), as well as at the 110-minute limit.

## 4. Verify and review (read-only)

When the run finishes, take the run dir from the first line of the command's output.

**The run dir is the agent's: never run git or any of its code on the host there.** The agent
controls its `.git` (hooks, `core.fsmonitor`, filter and diff drivers run by host git) and its
scripts (`npm test` runs whatever its `package.json` says). Look at its changes with
`dsh-vm diff`, which makes the patch inside a throwaway VM, and run commands with `dsh-vm exec`,
which runs them in a VM without the API key. Reading files with Read, Grep or `cat` is fine, but
only regular files: check with `test -f <file> && ! test -L <file>` first, since a planted symlink
could point at any file on this machine.

- Read `<run dir>/.handoff/report.md` (after the regular-file check). If it is missing, don't read `last-run.log` itself: it is
  mostly the executor model's reasoning, and pulling another model's reasoning into this
  conversation can trip Anthropic's safety filter and end the session for good. Read only its
  status lines: `grep -E '^(dsh-vm|\[)' <run dir>/.handoff/last-run.log | tail -20`. Tell the user
  `dsh-vm log` shows the full log if they want to read it themselves.
- If the output says `timed out after N minutes` or `stalled: no file changed`, the VM was stopped
  mid-run: say so first in the report, and treat the run dir as possibly partial work. A stalled
  run has often finished the work and then looped, so run the Acceptance commands before
  deciding.
- Run `dsh-vm diff <run dir> --stat` to see what actually changed (new files included).
- Run `dsh-vm scan <run dir>`: the output scan over the run's patch. **BLOCK** means one of the
  host's API keys is in the changes: say so first in the report; the run cannot be applied, and the
  user should revoke that key. **WARN** lines (CI workflows, install scripts, submodules, new
  executables, secret-looking strings, `curl | sh`, long blobs, credential-file reads) go in the
  report one by one, each with whether the plan explains it.
- Run each **Acceptance** command as `dsh-vm exec <run dir> -- <command>` (for a shell line:
  `dsh-vm exec <run dir> -- sh -c '<command>'`) and compare against its expected result.
- Review the code: read the full `dsh-vm diff <run dir>` (it includes new files). Check it against `.handoff/plan.md` for bugs, missing or half-done steps,
  changes outside **Files to touch**, and anything **Out of scope**. Passing Acceptance does
  not end the review.
- Do not edit any file during verification.

## 5. Report

Report: exit status, the output scan result (clean, each warning, or blocked), files changed (from git, not the report) — naming separately any file that
was not in **Files to touch**, with the reason it changed — each Acceptance check with
pass/fail, any Acceptance commands left unchecked before the run, your code review findings
(or that you found none), anything the executor said it could not do, and the exact next
step. Where the executor's report and your verification disagree, say so plainly.

Give the run dir path and ask whether to apply the changes to the repo.

Do not re-plan, patch, or fix failures yourself unless the user asks.

## 6. Apply or clean (only when the user says so)

- Apply: from the repo's top-level directory run `dsh-vm apply <run dir>`. It scans the patch
  first, then replays the run's changes as uncommitted changes (new files untracked) and copies
  `report.md` and `last-run.log` into `.handoff/`. Run `apply` as its own command and check that
  it succeeded before running `dsh-vm clean <run dir>`. Never chain or pipe them
  (`dsh-vm apply … | tail && dsh-vm clean …` cleans even when apply refuses, because the pipe
  reports tail's exit status). `apply` refuses when the repo's HEAD moved since the run, so don't
  commit to a repo while a run on it is in progress; put needed changes in `## Amendments` or wait.
  - If the scan warned, `apply` stops. Add `--yes` only when the user has seen those warnings in
    your report and still said to apply; never add it on your own.
  - A blocked run cannot be applied. Tell the user, and suggest revoking the key and cleaning the run.
- Discard: run `dsh-vm clean <run dir>`.

The user reviews the diff and commits, including `.handoff/plan.md`. `report.md` and
`last-run.log` stay ignored. Never leave a run dir behind once the user has decided.
