---
name: fleet
description: Create, list, move and remove sandboxes on the owner's account using the `sandboxes` CLI. Use when a task needs a SEPARATE sandbox (another project, or an agent with its own tools and access).
---

# The owner's other sandboxes

This sandbox can act on the account that owns it: list its sandboxes, create new ones on the owner's own
computers, and take one away. You reach that with the `sandboxes` command. The provisioning token behind it lives with the
daemon and is never in your environment, so nothing you can read or run creates or removes a sandbox past the
owner: their guardrails decide a create, and a removal or a move needs their yes to that exact one, in chat, first.

## Commands

```sh
sandboxes ls                                 # every sandbox on the account, and whether it ever came up
sandboxes create storefront \
    --on rog \                               # which connected computer builds it, by its device name (the
                                             # `device` its tools take, mcp__devices__…); default: this one's
    --definition ./team/reviewer.sandbox.toml \
    --why "one line on why this job needs its own box"
sandboxes remove storefront --why "…"        # take one off the account, the owner's card first
sandboxes move translations --to z440 \
    [--manager compose] --why "…"           # carry one to another of the owner's computers, the owner's card first
```

`create` holds its connection through both slow halves — the owner deciding, then `ic` pulling an image and
starting a container out on the machine. Minutes, either one. Hold it open rather than timing it out; every
line the machine printed comes back with the answer, and when a create fails those lines are the diagnosis.

## Moving a sandbox to another computer

`sandboxes move <name|slug> --to <device>` carries a sandbox, whole, from the computer that runs it to another of the
owner's computers: its workspace, its history, its Docker data, its at-rest and backup keys and its settings. Both
computers must be linked to THIS sandbox with "Manage sandboxes" on and a current agent; the command says which one to
fix when not. The card names the size and how long it is offline: for the whole copy, or, when both computers move
warm, only while the last changes are sent. The two computers copy to each other directly, encrypted end to end;
nothing passes through you, and no key is ever shown. When they cannot reach each
other, this sandbox relays their encrypted bytes, which needs "Run commands" or "Run programs" on both. The answer
streams progress, then says where it ended up. A failure puts it back where it was; after a success the old computer
keeps a stopped copy for 7 days. `--manager compose` hands it to Docker Compose on the target instead of `ic`.

It never moves the sandbox it runs in (that would stop the move halfway): run it from another sandbox. One move of a
sandbox at a time: a second one, from here or from the owner's Devices board (Connections ▸ Devices), is refused while
the first runs. The owner can also move sandboxes themselves from that board, without a card.

## When a new sandbox is the right answer

A sandbox is a machine with its own environment, its own connected services and its own workspace. Reach for
one when the difference is any of those:

- **Its own tools and access.** A role that needs a database connector, a different toolchain, or credentials
  this box has no business holding.
- **Its own workspace.** A second project, whose repos and history should not be mixed with this one's.
- **Its own blast radius.** Work you want to be able to throw away, or that should not share this box's cores.

If the difference is only *how a turn behaves* — which model, which folder, which tone, which tools of the
ones already here — that is a **role** in this sandbox, not a new machine. Roles are free; a sandbox is
a container somebody's computer has to run.

## How consent works: enforced, not promised

The owner's guardrails decide a create ("An agent managing the sandbox"). Where they allow it, it goes ahead at once.
Where they ask, a card in the owner's chat names the sandbox and the machine it would run on, and the call waits there;
in a turn that read outside content it is held for the owner's yes. The order matters and is the point:

1. **The answer comes first.** Nothing is minted until it is a yes. A no, or a card nobody answers,
   leaves the account exactly as it was — no row, no setup code, nothing to expire.
2. **Then the claim, spent at once.** A yes mints the sandbox's row and a single-use setup code, and that
   code goes straight to the machine. It is short-lived; nothing holds one.
3. **Then the machine builds it**, with `ic`, under the same run contract every other sandbox on that
   computer uses.

So a refusal is an answer, not an obstacle: report it and carry on without the sandbox. Do not ask twice for
the same one in a conversation.

## What it will not do

- **It never provisions hosted machines.** A new sandbox runs on a computer the owner has connected as a
  device. Nothing here can spend their hosted plan or their money.
- **It removes only behind a card, every time, and never permanently.** `sandboxes remove` names the sandbox and what
  goes on the card. On a machine this sandbox reaches it runs `ic sandbox remove` there, which keeps its files
  for a week; a sandbox that never came up, or whose machine is out of reach, leaves only the account, and
  Recently deleted brings it back for a week. It never removes the sandbox it runs in, a hosted one, or one of
  two that share a name (name it by its id). A sandbox you made outlives this conversation unless you clean up:
  when a task made one only to test something, offer to remove it at the end.
- **It carries no credentials into the new box.** A definition names capabilities and secrets; it never
  carries their values, and the new sandbox's owner connects them there.

## Definitions: a sandbox as a file

`--definition` takes a `sandbox.toml` — the same document Sandbox ▸ Environment exports. It names the
workspace repo, the repositories to clone, the capabilities the box should have, the secret NAMES to fill in,
the overlay Dockerfile, and the agent settings that differ from their defaults. The new sandbox applies it on
first boot, on a workspace that arrived empty.

That is what makes a team of specialized agents a reviewable artifact rather than a sequence of clicks: write
the definition, commit it, and create from it. What a definition cannot carry is consent — the overlay lands
there as a draft the owner still approves, and credentials land as names to fill.

## Handing the new sandbox work

Creating a sandbox does not make it a **contact** of this one. Once the new box is up, `contacts add <name>` asks the
owner to pair the two on a card: what this sandbox may do there (the role its tasks wear, whether each waits for its
owner, its hourly limit) is set over there. Then `contacts task <name>` reaches it; see the `contacts` skill.

## If there is no account connection

`sandboxes` answers with a sentence saying so. Connecting it is the owner's, on a card:

```sh
capabilities request fleet --why "so I can bring up the reviewer sandbox we planned"
```

They press Allow on that card, which mints the provisioning token for this sandbox under their own sign-in; removing
the card revokes it. Until they do, a second sandbox is something to ask for in words, not something to reach for.
