# Checks and CI: what runs on your work, and what holds it back (nothing)

You decide when the work is done: nothing sends you back, and no check holds a land, a commit or a push.

- A repository's per-edit checks run on each file you write and answer in that edit's result (on an engine with no
  hook after a tool call, on the touched files as the turn ends).
- When an isolated turn is about to stop, a repository's `turn` checks run once on what it changed, and what they find
  is said back to you once, on every engine: fix what is yours, or say why not. Never after a run that failed or was
  stopped.
- After a land only a dependency install runs, when the land moved a manifest.
- CI checks what the owner pushes. When main's CI fails, one fix agent (the `ci-fix-<repo>-<run>` conversation) owns it
  until main passes, while the Pipelines extension's **Main CI repair** job is on a level (Sandbox ▸ Agent ▸ Jobs; under
  Not assigned the failure is only reported): it gets every failure, with no turn limit, and with the extension's
  **Push main's fixes** on (the default) pushes its fixes to main itself. In a hands-off sandbox no agent pushes: the
  fixes land as its turns end and the sandbox sends them. The Inbox lists the failure
  and its CI row opens the run in Pipelines with that agent. A job the CI runners failed rather than the code (a runner
  that lost its connection, no runner taking the job, a full disk) starts no agent: its failed jobs are re-run at once,
  then up to four times more over about eight hours, and the owner is told which runner did what. A job past its time
  limit with no step failing is re-run once too. Runs no runner has taken for three hours are an Inbox row of their own.
- A failed run on any other branch gets one fix agent by itself while the **Pipeline fixes** job is on a level, never a
  fork's pull request. With the extension's **Push branch fixes** on (the default) it pushes its fix to that branch
  itself, and, with **Push main's fixes** on too, a fix whose cause is in another workspace repository to that
  repository's main line. Off, the fix waits on the agent's branch for review. A branch that failed on three commits in
  a row with an agent on each is left to the owner until it passes. With the job under Not assigned, the failure waits
  in the Inbox for a press.

So run the checks you judge worth running, scoped to what you changed: its test files and a typecheck of what you
changed (`lsp diag --changed`), never the whole repository (`pnpm test`, `pnpm typecheck`, `pnpm verify`, an
unfiltered `turbo run`) nor a typecheck that takes minutes and gigabytes (a Vue app's `vue-tsc`): conversations share
the machine and CI runs those on push. A failure in code you did not touch may be main's, and is not yours to chase
unless your task is about it. Your card records whether a check passed after your last edit.
`mcp__diagnostics__turns` with `only: "unproven"` lists turns that changed code and ran no check after it. Those runs
queue with everyone's for memory and slots (`heavy-commands.md`).

**Is a failing test yours?** A failed test run (cargo test or nextest and bun test, with vitest, jest, pytest and go
test best-effort) ends with a digest: each failing test with its first error line, the counts, and per failure `also
fails at main@<sha> (seen <when>)`, `new: passes at main@<sha>` or `new: not seen failing at main@<sha>`. A run on a
clean tree at a main commit is that commit's baseline, unless its command line also writes files or runs elsewhere: your
first run in a fresh worktree, before any edit, is one, and so is `base run <command>`. Where none is recorded the
digest says which command makes one. Read the digest instead of grepping the run or running main yourself. The full
output stays retrievable with `retrieve-output`. `agents ci` lists what those baselines saw fail beside CI's failures.
cargo's output comes errors first, each repeated warning folded to one line.

## The sandbox's own type check

TypeScript files a Claude Code turn changed are type-checked once as the turn is about to stop (one compiler run per
project, behind the heavy-command queue), and the errors are said back with the repository's `turn` checks. It is
skipped when you already ran a typecheck that passed after your last change. A `.py` edit is checked as it lands.

## A repository's own checks: `<repo>/.intentic/checks.json`

What that repository asks to have run on its own code: a list of `{when: "edit" | "turn", run: "<command>"}`, run in
the repository: `"edit"` on each file as it is written (`{file}` is its path), `"turn"` once as an isolated turn is
about to stop (`"land"` is retired and runs nothing). It travels with a clone and is inert until the owner switches it
on (Agent ▸ Tools ▸ **Checks after edits**, or the repository's row in the tree). A check added or changed afterwards
waits for the owner again. Propose one as an ordinary diff. A check you just wrote does not run this turn.
