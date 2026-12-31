# Apply, Accept, Commit, Back up, Rebuild: what each does, in order

The words follow how the sandbox runs (Overview ▸ **How it runs**): git's own on a hands-on sandbox, plain ones on a
hands-off one, for everyone on it.

| Hands-on | Hands-off | What it is |
|---|---|---|
| branch | draft | where one agent's work sits until it is applied |
| **Ready to apply** | **Ready to accept** | a card whose finished work waits for that press |
| **Review & apply** | **Look & accept** | the way from that card to the work, to read it first |
| **Apply now** | **Accept** | apply that work to the workspace, uncommitted |
| **Applied** / **Couldn't apply** | **Accepted** / **Couldn't accept** | how that press went |
| **Apply again** | **Accept again** | apply it once more after it was taken out |
| **Commit** | **Commit** (made by itself) | a git commit of the workspace |
| **History** ▸ **Revert** | **History** ▸ **Undo** | what was merged, a row per conversation a day; opened, its files, its chat and that press |
| **Restore points** (History's foot) | the same | every state of the files that was kept, to put all of them back to |
| **Push** / **Sync** / **Publish** | **Back up** | send commits to the remote (GitHub, GitLab…) |
| **Changes** | **What changed** (only while it needs a look) | what is not committed yet |
| Discard | Throw away | drop an agent's work |
| uncommitted change | unsaved change | |

## The order

1. **An agent works on its own branch.** Each conversation has a private worktree on `agent/<conversation-id>`. When a
   turn ends cleanly its card reads **Ready to apply**, and pressing it opens **Review & apply**: the changes, to read.
2. **Apply / Accept** applies the work to the workspace as uncommitted changes. HEAD does not move. It is all or
   nothing: one conflict and nothing is written, and a card names the files. The button is on the agent's card on
   `/agents`, on its review page and over the composer of its chat. A **Collaborator** gets **Request apply** instead. With **Apply
   finished work automatically** on (Agent ▸ Finishing, off by default, or one agent's More ▸ **Apply when done**), a
   clean turn applies by itself, also while its agent still watches something outside (a release, a CI run, a timer); while
   a command of its own runs, it applies once that is done. A failed or stopped one never does. An apply that conflicts with what the main line
   committed meanwhile is handed back to the agent once, as a turn of its own, to rebase. A second conflict waits for
   the owner. A refused apply loses nothing. A subagent's work goes into its parent's checkout instead: a conflict there is
   told to the parent, which merges it, settles it or says in its reply what it left out. The owner's board never asks
   about it.
   - Held work is retried whenever the main line moves under a file it changed. One that no longer merges says so at
     once: a notice in its record, an Activity row, "no longer merges" on its `agents ls` row, and `agents show` naming
     the files and whose applied work they conflict with. Work that applies by itself gets one short resolve turn. A
     subagent's parent is told while its turn runs. Other held work is only told, so message it to rebase.
   - Scratch-shaped untracked files (a new hidden folder, logs and dumps, a checkout of its own) never ride an apply:
     they stay in the conversation's copy, listed on its review, until the owner includes or deletes them. An apply that
     changes an ignore file keeps what the main tree's old rules ignored hidden (moved with a renamed folder, or held
     through `info/exclude`) and says so on Activity (`land.unhidden`).
3. **Commit** makes it a version. Until then the applied work is uncommitted and isolated agents, which
   start from the last commit, do not see it. With nothing staged, **Commit all** takes the whole tree. Every
   stage-everything in the main tree leaves out scratch and any new folder over 2,000 files or 256 MB (one "Left out of
   saves" row in Changes), and a nested git repository unless `.gitmodules` declares it (an older recorded one shows as
   a "repository" row with **Stop tracking**). With **Save a version of accepted work** on (**Commit applied work** in
   git's words), this happens by itself after each apply, and the owner's own edits are committed before the next agent
   starts. **Save changes** in a file's own editor is different: it writes that file to disk.
4. **Back up / Push** sends the commits to the remote, by default as its own press, running the repository's pre-push
   hook. The hook is skipped, and the push says so, while conversations here can be private or someone is below Full
   access: an agent could have written it, and a push runs as root. Saving from Changes skips the commit hooks the same
   way. CI checks what was pushed. With **Back up each saved version** on (**Push each commit** on Agent ▸ Finishing,
   under Save a version, which it needs), each version an apply commits is pushed by itself, after the secret check
   (Hands-off, step 5). It never forces and pushes only a branch that already tracks a remote one. With **Keep up with
   the remote** on, what someone else pushed is merged in within minutes. The three switches together take a clean
   turn all the way to the remote.

**Apply again / Accept again** appears only when work that already applied was later taken out of the workspace, and
puts it back. The card says who took it out (**Removed by you**, or a named agent). When an agent did, the button
moves to the card's ⋯ menu. Later turns of the same agent apply only their new work, unless that work edits what was
taken out, which puts the whole branch back.

An apply that fails puts the card in **Attention** with **Couldn't apply** and the reason until an apply goes through. If
the owner's uncommitted edits sit on the files an apply needs, the card says so: committing them unblocks it, or **Have
the agent resolve it** (**Have the assistant resolve it**) merges in the agent's worktree first. Work that applies by
itself goes in once those edits are committed, with no second press.

## Hands-off: the sandbox ships by itself

A sandbox runs **hands-on** or **hands-off** (settings `mode`). It is picked as **Intentic handles the code**
where the sandbox is made, and a maintainer changes it on Overview. While hands-off, Apply automatically, Save a version
and Back up stand on whatever a setting says. Switching back changes no rule.

1. **An agent's clean turn is accepted, saved under the subject written for it, and backed up**, also one that ran on
   another of the owner's machines, once its work is back here. A failed or stopped turn waits. So does a conversation the
   owner keeps separate (**Keep changes out of your files** in the composer's More options, for questions, trials or a
   weaker model): its work stays on its branch, its card reads **Kept separate** and asks for
   nothing, and **Accept** on it still applies the work. A fork of it opens separate too, and its subagents' work is
   held with it. The switch can change mid-conversation and counts when the turn ends. It covers the conversation's own
   copy only, not what a turn does elsewhere (accounts, devices, messages).
2. **A conversation working in the shared workspace** has its turn's changes saved as the turn ends, under its title.
3. **The owner's own edits** (editor, upload, desktop sync, terminal) are saved once their repository has had no change
   for about 90 seconds, or 5 minutes after the first of them where it never goes quiet (a build writing into it), and
   before an agent's turn starts. Finished work that needs the files they are in saves them first and goes in on top; where
   both changed the same lines, the agent settles it. The subject names what changed ("Edit index.html", "Your edits: 7 files"), and
   **History** always shows them, however busy the day. Never while a conversation works in the shared workspace, in a
   repository halted mid-merge, or over an apply still being saved.
4. **Every saved version is backed up**: a repository ahead of its remote branch is pushed after about 20 seconds with
   no new commit, a minute after the sandbox starts, and at once after keeping up brought something in. A branch with
   no remote branch is published and tracked. Keep up with the remote is on. Pushes never force. **Back up** and
   `backup now` skip the wait.
   The Workspace shows **What changed**, and its tile a count, only for what this did not finish: applied work not saved
   within 2 minutes, edits no conversation applied (after 10 seconds, until they are saved), a conflict, a repository
   off its main line or halted mid-merge, a refused backup. It is the hands-on Changes panel. **History** says whether
   everything is backed up.
5. **What looks like a credential is held.** An untracked `.env`, `.env.local` or `.env.production` is scratch in every
   sandbox. A template (`.env.example`, `.sample`, `.template`, `.dist`) is work. A secret check then reads the lines
   each push would add. One that looks like a password, token or key is held here as a `secret` problem naming the
   file and line, never the value, until a person says in Changes that it is not a secret (up to the version shown) or
   has it taken out. No command does that. The check runs before every push the sandbox starts by itself and every
   push while hands-off. A hands-on press is not checked. It skips lockfiles, minified bundles, source maps and
   snapshots, reads a file over 512 KB as binary, and reads at most 500 commits, 8 MB or 30 seconds.
6. **When a protected branch refuses**, versions go to a review branch `intentic/<branch>` with a pull request
   (`backupDestination`: `branch` or `pull-request`, **Where backups go**), opened with the owner's GitHub or GitLab
   account, else as a link. Hands-off switches this by itself when the remote says the branch takes pull requests only,
   once per start. Hands-on offers the switch on its problem.

**Backup status** per repository: backed up, waiting a moment, going now, no remote, or a problem, in the person's
terms with the words of whoever refused:

| Problem | Means | Then |
|---|---|---|
| `remote-ahead` | the remote has versions that could not be brought in by themselves | retried. Handed to an agent once if keeping up leaves it |
| `remote-clash` | the remote's versions and these change the same lines | handed to an agent once |
| `hook` | the repository's pre-push check refused | handed to an agent once |
| `too-large` | a file is over the host's size limit | handed to an agent once |
| `other` | anything else git said, or a detached HEAD | retried. Handed to an agent once |
| `auth` | the remote did not accept the account | the person is asked to reconnect it |
| `protected` | the branch takes pull requests only | step 6 |
| `secret` | something looks like a credential | held for a person (step 5) |
| `unreachable` | network, DNS or the host down | retried |

Retries back off from 2 minutes to an hour. A problem handed to an agent goes, once and only while hands-off, to a
conversation of its own working in the shared workspace, which sends with `backup now --repo <repo> --wait`. Met again,
it waits for a person in Changes, which offers its fix.

A turn on a hands-off sandbox is told its work ships as the turn ends (one kept separate is told it stays), so it never commits or pushes the workspace's
repositories, even when asked. `git push` from a conversation's checkout is refused by the command gate and the git
wrapper (`INTENTIC_SANDBOX_MODE=hands-off`). A repository outside the workspace (a clone in `/tmp`) is not backed up, and
pushes as in a hands-on sandbox. From any shell:

- `backup status` (or bare `backup`): each repository's state, versions waiting, the problem and its reason, the
  conversation fixing it, a pull request's link (`--json` for the daemon's answer).
- `backup now [--repo <repo>] [--wait]` saves what is unsaved and sends it at once. `--wait` follows it for up to 10
  minutes: exit 0 backed up, 1 a problem, 3 still going, 2 an error.

## The environment is a separate track

Files and commits never change the sandbox's image. A tool or package that must survive a rebuild:

1. An agent runs `environment propose <tool>` (the `environment` skill), which puts a card in the chat.
2. The owner approves it there or on Sandbox ▸ Environment (under Comfort the guardrails approve it at once).
3. **Rebuild now** builds the approved recipe and restarts the sandbox for about half a minute. `/work` is kept.
   While a newer release waits as well, the button is **Update now**, and that one restart brings both.
   Running turns stop and are resumed while **Resume turns after a restart** is on. With agents mid-turn the owner can
   instead press **Rebuild when they're idle** (the card says what it waits for, with **Cancel rebuild**). When the
   guardrails' `sandbox.restart` allows it (Comfort), an approved change waits for no press: the sandbox starts the
   rebuild itself once no agent is mid-turn and nobody is at the editor, on a connected device or, hosted, through the
   platform. Under Secure it waits for the press. **Remove from environment** on a row in Contents takes a tool out, also at a rebuild.
4. **Apply now** replaces the rebuild when the change only adds steps, an app's or an extension's, and the machine's
   agent can apply them live: nothing restarts. New environment variables reach programs started afterwards. Hosted
   sandboxes always rebuild.

On a HOSTED sandbox (`SANDBOX_VM=1`) the platform builds it on the owner's press or the idle rebuild: never hand the
owner a command to paste, and never ask the platform yourself. Elsewhere the rebuild runs on the machine the sandbox
lives on, which you may run when it is a connected device: `list_sandboxes` finds this sandbox by `SANDBOX_NAME`, then
`swap_sandbox` rebuilds its approved environment. That restarts this container and ends your turn: get a yes first.

Not the same: the **Update** card on Overview moves the sandbox to a newer release (`sandbox-behind-app.md`), and
**Restart sandbox** there is for a sandbox built from a source checkout.
