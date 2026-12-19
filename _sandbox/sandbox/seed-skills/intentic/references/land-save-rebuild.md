# Land, Accept, Save changes, Back up, Rebuild: what each does, in order

The words depend on Settings ▸ Appearance, **How you work**: **I write code** shows git's own words, **I don't**
shows plain ones. The switch changes words and the home page only. The sandbox keeps each person's answer, so every
browser and device they open it on uses the same words, while two people on one sandbox can each keep their own. The
first-visit question (**How will you work here?**) is the one exception: answering **I don't write code** there also
offers to switch on the two automatic rules in steps 2 and 3 below.

| I write code | I don't | What it is |
|---|---|---|
| branch | draft | where one agent's work sits until it is applied |
| **Ready to land** | **Ready to accept** | a card whose finished work waits for that press |
| **Review & land** | **Look & accept** | the way from that card to the work, to read it first |
| **Land now** | **Accept** | apply that work to the workspace, uncommitted |
| **Landed** / **Couldn't land** | **Accepted** / **Couldn't accept** | how that press went |
| **Land again** | **Accept again** | apply it once more after it was taken out |
| **Commit** | **Save N changes** | a git commit of the workspace |
| **Push** / **Sync** / **Publish** | **Back up** | send commits to the remote (GitHub, GitLab…) |
| Discard | Throw away | drop an agent's work |
| uncommitted change | unsaved change | |

## The order, simply

1. **An agent works on its own branch.** Each conversation has a private copy (a worktree on
   `agent/<conversation-id>`), so nothing it does touches the owner's files yet. When a turn ends cleanly its card
   reads **Ready to land** (**Ready to accept**), and pressing it opens **Review & land** (**Look & accept**): the
   agent's changes, to read.
2. **Land / Accept** applies the agent's work to the workspace as uncommitted changes. HEAD does not move. By
   default it is all or nothing: one conflict and nothing is written, and a card names the files. The button is on
   the agent's card on `/agents` and on its review page; there is none in the chat. A **Collaborator** gets
   **Request land** / **Ask to accept** instead. With **Land finished work automatically** on (Sandbox ▸ Agent ▸
   Finishing; off by default, also per agent from its composer: More ▸ **Land when done**, a pill on the row once
   it is the agent's own), a clean turn lands by itself; a failed or stopped one never does. A land that conflicts
   with what the main line committed meanwhile is handed back to the agent once, as a turn of its own, to rebase and
   resolve; that turn lands by itself in turn, and a second conflict waits for the owner. A refused land loses
   nothing: every worktree keeps everything. Work held on its branch is not left to meet the main line only at its land: when the
   main line moves under it (a subagent's: its parent's branch), touching a file it changed, it is tried again, and one
   that no longer merges is said at once, as a notice in its record, an Activity row, and "no longer merges" on its
   `agents ls` row, with `agents show` naming the files and which conversations' landed work they clash with. Work that
   lands by itself, and a home, gets one short resolve turn for it; a subagent's parent is told while its turn runs;
   other held work is only told, so message it to rebase, or Land and then Resolve. Untracked files shaped like scratch
   (a new hidden folder, logs and dumps, a checkout of its own) never ride a land: they stay in the conversation's copy,
   listed on its review, until the owner includes or deletes them. A land that changes an ignore file (a folder moved
   with its `.gitignore` lines) handles the ignored files the main tree held under the old rules: build output follows
   the renamed folder to where the new rules ignore it, and whatever no rename carries is kept hidden in place through
   the repository's own `info/exclude`. Nothing is deleted, and the land says what it did on the Activity feed
   (`land.unhidden`).
3. **Save changes / Commit** makes it a version. Until then the landed work is uncommitted, and isolated agents
   start from the last commit, so later agents do not see it. The plain-words **Save** panel commits the whole tree,
   named by the subject written for the landing when the tree holds only that one, else "Your edits". Like every
   stage-everything in the main tree (Commit all, the automatic version commits), it leaves out scratch and any new
   folder of more than 2,000 files or 256 MB, which Changes lists as one "Left out of saves" row with a Delete. A folder
   that is a git repository of its own is left out too unless the repository's `.gitmodules` declares it; one an older
   save already recorded (a gitlink) shows as a "repository" row: Commit all, the next automatic save or the row's
   **Stop tracking** takes it out of the repository, its folder and the edits inside kept, and it offers no Discard,
   which cannot reach edits made inside another repository. A
   discard that is waiting on its restore point shows as "Discarding…" in every tab, and a second press joins it. With **Save a
   version of accepted work** on, this happens by itself after each land, and the owner's own edits are committed
   before the next agent starts. In a hands-off sandbox the owner's own edits (typed in the editor, uploaded, synced
   from their desktop, written in a terminal) are also saved by themselves once the workspace has had no change for
   about 90 seconds, under a subject naming them ("Edit index.html", "Edit 3 files in site/blog", "Your edits: 7
   files"); never while a conversation works in the shared workspace itself, nor in a repository halted mid-merge,
   rebase or pick, nor over a land whose own version is still being made: each waits for the next quiet moment. Such a
   shared-workspace conversation has what its turn changed saved as the turn ends, finished, failed or stopped, under
   its title and conversation trailer, as a land's version is.
   **Save changes** in a file's own editor is different: it writes that file to disk.
4. **Back up / Push** sends the commits to the remote. By default it is a separate press, and the repository's own
   pre-push hook runs. CI checks what was pushed. With **Back up each saved version** on (**Push each commit** in git's words; Sandbox ▸ Agent ▸
   Finishing, under **Save a version of accepted work** / **Commit landed work**, which it needs; off by default), each version a land commits is pushed by
   itself, the same way the press pushes: the pre-push hook runs, the push shows in its terminal and on the Back up
   panel, and a refusal reaches the feed and the owner's devices. It passes the secret check first, as every push the
   sandbox starts by itself does (see Hands-off, step 5); the press does not. It never forces, and it pushes only a repository whose
   branch already tracks a remote branch, so publishing a new branch stays a press. A remote that moved ahead refuses
   the push; with **Keep up with the remote** on, its commits are merged in within minutes and the next land's push goes
   through. Land automatically, Save a version and Back up together take a clean turn all the way to the remote, with a
   conflict handed back to the agent once on the way.

**Land again / Accept again** is not the next step. It appears only when work that already landed was later taken
out of the workspace (discarded by hand or by another agent tidying up), and it puts that work back. The card says who
took it out when the sandbox could tell (**Removed by you**, or by a named agent). When an agent took it out, the card
does not offer **Land again**, since that was deliberate; it stays in the card's ⋯ menu. Later turns of the same agent
land through the ordinary **Land now** / **Accept**, and carry only their new work, so what was taken out stays out.
The exception is new work that edits what was taken out and cannot go in without it: that land puts the whole branch
back, as **Land again** would, rather than refusing a clash no rebase could clear. On a phone, a land pressed on a card
asks first.

A land that fails (git refuses, or the agent's copy lost its link to the workspace) puts the card in the board's
**Attention** lane with **Couldn't land** and the reason, and it stays there, whatever turns run after it, until a land
goes through.

If the owner's own uncommitted edits sit on the files a land needs, the card says so; committing them first
unblocks it. **Have the agent resolve it** (plain words: **Ask the assistant to redo it**) merges in the agent's own
worktree, and nothing reaches the workspace unless that succeeds.

## Hands-off: the sandbox ships by itself

A sandbox runs **hands-on** or **hands-off** (settings `mode`; "Who handles the code here?" where it is made,
**Intentic handles the code** for hands-off; a maintainer can change it later). Hands-on is everything above: each step
is a press, or a rule the owner switched on. Hands-off is for people who never commit or push and need not know what
either is: the sandbox takes finished work all the way to the remote, and its editor speaks plain words to everyone who
has not chosen otherwise for themselves.

While it runs hands-off, **Land finished work automatically**, **Save a version of accepted work** and **Back up each
saved version** stand on, whatever a save or a hand edit says; switching back to hands-on changes no rule, and what
stood is the owner's from then on. End to end:

1. **An agent's clean turn is accepted, saved and backed up.** Its work lands as above, a version is saved under the
   subject written for it, and the version goes to the remote. A failed or stopped turn waits, as it would hands-on.
2. **A main-tree conversation's work is saved as its turn ends**, as one version under the conversation's title.
3. **The owner's own edits are saved** as a version after about 90 seconds with no edit, wherever they were made (an
   editor tab, a terminal).
4. **Every saved version is backed up.** A repository of the main tree whose branch is ahead of the remote branch it
   tracks is pushed after about 20 seconds with no new commit, so a burst of saves goes as one push; also a minute after
   the sandbox starts, for what waited while it was down, and at once after keeping up with the remote brought
   something in. A branch with a remote that tracks no remote branch is published by itself, and tracks the one it made
   from then on. **Keep up with the remote** is on: what someone else pushed is brought in within minutes, so the next
   push goes through. Pushes never force. The **Back up** press, and `backup now`, skip the wait.
5. **What looks like a credential is held.** An untracked environment file (`.env`, `.env.local`, `.env.production`)
   is scratch, reason `secrets`, in every sandbox: no save or land picks it up. A template a project keeps on purpose
   (`.env.example`, `.sample`, `.template`, `.dist`) is work, and a tracked one is the repository's own decision. Then
   a secret check reads what each push would send: the lines added by every commit the remote has not got. One that
   looks like it carries a password, token or key is held here and never sent, as a `secret` problem naming the file,
   the line and what it looks like, never the value. It stays held until a person says in the Changes view that it is
   not a secret (which lets it go up to the version it was shown on; anything a later version brings is checked again)
   or has it taken out. Only a person can say so; no command does. The check runs before every push the sandbox starts
   by itself and every push while hands-off, the press included; a hands-on press is not checked. It is there to catch
   the token an agent pasted, not to audit a history: it skips lockfiles, minified bundles, source maps and test
   snapshots, reads a file over 512 KB as binary, passes values that read as placeholders, and reads at most 500
   commits, 8 MB of patch or 30 seconds; a push larger than that goes with what was read found clean.
6. **When a protected branch refuses**, versions go to a review branch with a pull request into it instead (settings
   `backupDestination`: `branch` or `pull-request`, the **Where backups go** / **Push to** row). The review branch is `intentic/<branch>` on the same remote, never
   forced; the pull request is opened with the owner's connected GitHub or GitLab account, else its link is the host's
   page that opens one; once it is merged, keeping up with the remote brings the work back. Hands-off switches the
   setting by itself when the remote says a branch takes changes only through a pull request, once each time the
   sandbox starts, so a person who switched it back is not overruled by the next refusal; the activity feed says so in
   one line, and the held push goes at once. Hands-on never switches by itself: its problem offers the switch.

Each repository's **backup status** says whether everything is on the remote: backed up, a few versions waiting a moment
to go, going now, no remote to back up to, or a problem. A problem is said in the person's terms, with the words of
whoever refused:

| Problem | What it means | What happens |
|---|---|---|
| `remote-ahead` | the remote has versions this sandbox has not, and they could not be brought in by themselves | tried again on a backoff and when keeping up brings them in; handed to an agent once if a round of keeping up leaves it standing |
| `remote-clash` | the remote's versions and the ones saved here change the same lines | handed to an agent once |
| `hook` | the repository's own pre-push check refused what would be sent | handed to an agent once |
| `too-large` | a file in what would be sent is over the host's size limit | handed to an agent once |
| `other` | anything git said that none of the others reads, or no branch checked out (a detached HEAD, though not while a rebase, merge or pick is under way) | tried again on a backoff; handed to an agent once |
| `auth` | the remote did not accept the account, or none reached it | the person is asked to connect or reconnect the account for that host |
| `protected` | the branch takes changes only through a pull request | versions go through a pull request (step 6) |
| `secret` | what would be sent looks like it holds a credential | held until a person decides (step 5) |
| `unreachable` | the remote could not be reached at all (network, DNS, the host down) | tried again on a backoff |

The backoff is 2 minutes, doubling to an hour. A problem that is not retried waits for something to change: a new
version, a settings change, a press.

A problem handed to an agent goes to a conversation of its own, once, and only while the sandbox runs hands-off; the
status names it while it works. That conversation works in the shared workspace itself, where the problem is, with
nobody watching, and sends with `backup now --repo <repo> --wait`, through the same checks every backup passes. One
works on a repository at a time, and none starts while a land into that repository is resolving its own conflict.
Met again after its turn ends, the problem waits for a person, in the Changes view, which offers its one fix. Once a
backup of the repository goes, the slate is clean: the same trouble met another day is handed over again.

What a turn in a hands-off sandbox is told and held to: its prompt says its work ships by itself as the turn ends, so
it never commits or pushes, even when asked to push, publish or save. A `git push` from a conversation's own checkout is
refused, by the command gate before it runs and by the git wrapper in its shell (`INTENTIC_SANDBOX_MODE=hands-off` is
how the wrapper knows), since it would put work on the remote before it is accepted. The shared workspace, where a turn
handed a backup problem works, and a person's own terminal push as ever. From any shell:

- `backup status` prints each repository's state, the versions waiting, the problem's kind and reason, the conversation
  fixing it and a pull request's link (`--json` for the daemon's answer whole).
- `backup now [--repo <repo>] [--wait]` saves what is unsaved in the main tree and sends it without waiting for the
  quiet moment; `--wait` follows the push it started to a verdict (at most 10 minutes) and exits 1 on a problem.

## The environment is a separate track

Files and commits never change the sandbox's image. A tool or package that must survive a rebuild goes:

1. An agent runs `environment propose <tool>` (the `environment` skill), which puts a card in the chat.
2. The owner presses **Approve**, on that card or on the Environment card (Sandbox ▸ Environment). The chat card then
   carries the Environment card's own next step (**Apply now** or **Rebuild now**, below), pressed right there; only
   where nothing can be pressed from a chat (a Compose file, a checkout's rebuild) does it say **Open Environment**.
3. **Rebuild now** on Sandbox ▸ Environment (or on the chat card) builds the approved recipe and restarts the sandbox for about half a
   minute. `/work` is kept. A hosted sandbox builds on a machine intentic runs and keeps working meanwhile; on the
   owner's own machine the build runs there, from a connected device or the desktop app, or as a command to paste.
   Running turns stop and must be resumed unless **Resume turns after a restart** is on. When agents are mid-turn
   on a sandbox whose machine is connected as a device, the rebuild dialog names them and offers two ways round
   that: leave **Resume them after the restart** ticked (the sandbox resumes the
   turns the restart cut), or press **Rebuild when they're idle** (the sandbox holds the rebuild, starts it once no
   agent is mid-turn, and the card says whom it waits for, with **Cancel rebuild**). A hosted sandbox's Environment
   card offers the same **Rebuild when they're idle** beside **Rebuild now** while agents work; there the sandbox
   asks the platform for the build itself once they are idle. When the guardrails' `sandbox.restart` allows a restart
   (Comfort), an approved change does not wait for any press: the sandbox holds its rebuild the same way and starts it
   once no agent is mid-turn, on a connected device or, hosted, through the platform; under Secure it waits for the
   press. The owner can also take a tool out again with **Remove from environment** on its row in Contents; that too
   waits for a rebuild.
4. **Apply now** takes the step's place on both cards, with **Rebuild instead** quiet beside it, when the approved change only adds steps after the ones
   the sandbox already runs and the machine's agent can apply live. The device builds the recipe as a rebuild would,
   then puts the new files into the running sandbox: nothing restarts and no turn is cut. What it installs is there at
   once; environment variables it sets reach programs started afterwards, while terminals and turns already running
   keep theirs. A change that edits or removes a step or adds an `# intentic:runtime` line, and every hosted sandbox,
   still rebuilds; so does anything the device refuses, which says why.

Approving the overlay is the owner's. On a HOSTED sandbox (`SANDBOX_VM=1` in its environment) the rebuild is that one
press of **Rebuild now** (or the wait for idle agents above) and the platform builds it: never hand the owner a
command to paste, and never ask the platform for it yourself. Elsewhere the rebuild runs
on the machine this sandbox lives on, which is yours to run when that machine is a connected device (its skill is in
your list): `list_sandboxes` finds this sandbox by the slug in `SANDBOX_NAME`, then `swap_sandbox` rebuilds its approved
environment. That restarts this container and so ends your turn: say so and get a yes first.

Not the same thing: the **Update** card on Sandbox ▸ Overview moves the sandbox to a newer Intentic release
(`/root/.claude/skills/intentic/references/sandbox-behind-app.md`), and **Restart sandbox** on the version card is
for a sandbox built from a source checkout.
