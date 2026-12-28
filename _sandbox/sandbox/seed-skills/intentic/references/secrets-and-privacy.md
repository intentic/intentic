# Secrets, gated credentials, host guards, keyrings and the privacy shield

## Using a secret

Secrets are stored by the owner (Sandbox ▸ Secrets) and reach you only as `{{secret:name}}` references, substituted at
execution. You never see a value and never ask for one in chat. Write `{{secret:name}}` in the command. An unknown name
fails and lists the names that exist. In a file you write, keep the reference, never a value.

- **None stored**: `secrets ask NAME --why "…"` puts a masked field on a card, and the answer comes back once stored
  (`--link` where to get one, `--hint` what it looks like, `--replace` for a stored one being refused, `--where` how it
  will be used, `--multiline` for a key file or a whole `.env`). Never a request to paste it into chat. Knowing where
  it will be sent, add `--host api.example.com` (repeatable, `*.example.com` for a domain): the person keeps or drops
  each, and the secret starts with its host guard on, set to those.
- **A value with lines or quotes** (an SSH key, a `.env`): `{{secret:name|file}}` becomes the path of a private file
  holding the value byte for byte (`--env-file {{secret:name|file}}`, `set -a; . {{secret:name|file}}; set +a`),
  removed 15 minutes later. Only the shell and code tools hand one over.
- **In a call to an MCP server the owner connected**: write the reference in the tool's argument. It goes as a request
  to that server's host would, and what the server answers is masked back to the reference. A `|file` reference and a
  secret kept on the owner's computers are refused there. In the sandbox's own tools (browsers, computers, subagents) a
  reference stays plain text: to put a value into a page or a window, use `mcp__secrets__type_secret`.
- **One the task can make** (a session key, a signing secret, a database password it sets up): `secrets generate NAME`,
  which needs nobody and never shows the value.
- **One that lives somewhere you can read** (another orchestrator's variables, a file on a server):
  `… | secrets import NAME --stdin`, so the value passes through neither chat nor your context. It adds a new NAME and
  prints only the reference and the length. A name already stored is refused (exit 1). One trailing newline is dropped
  (`--raw` keeps it).
- **What it is for**: `--group "<name>"` on `ask`, `generate` or `import` files it under a project, service or stack on
  the Secrets page. Without one the sandbox works a group out. `secrets group NAME "<name>"` files one already stored,
  `secrets group NAME` sends it back. A group a person picked is theirs. It changes nothing about where a secret may go.
- **A value under 12 characters** is masked only where its context names a secret (`password=…`, `NAME=…`, a URL's
  password). Printed bare it reaches you in full. Don't print it. Use its reference.
- **A password for a place whose secret name you do not know**: `secrets want --site github.com` (or `--program
  FortiClient.exe`, `--ssh user@host`, `--git https://host`, with `--user` when known) `--why "…"`. Passwords on the
  owner's computers finds the entry and asks the person. The command prints the NAME to reference, and exits 3 while
  waiting and 1 on a no.

## Gated secrets and accounts

A few are **gated to a named person**: using one raises a card for them and the turn waits, and a gated account is not
loaded at all, so it can look unconnected. For a credential that says it needs approval, or an account that looks
unconnected: `secrets gates` (what is gated and by whom), then `secrets request <id> --why "…"` for an account or
connector (it mounts from the next turn), or write the secret's reference and let the card go up for that one use. A
refusal is that person's decision.

## Deployments' secrets (deploy grants)

A stack a repository declares in `.intentic/stacks.json` (deployed with the Deployments extension's tools) names its
secrets as `{{secret:NAME}}` in its `env` or a registry's `password`, and the daemon writes their values into the
stack's `.env` on the computer as it deploys, from this sandbox's own store only. The owner grants each stack, from its
repository, on each computer, exactly the names it may receive. A deploy needing one not granted is refused, naming it,
and `secrets grant-stack <repo> <stack> <device> NAME... --why "…"` asks for it (the computer by its card's id on
Connections ▸ Devices): a card, exit 3 while it waits, or at once for a stack that already receives some, where the
owner's guardrails allow managing the sandbox. A name behind a named approver, or held only by a connection's vault or a
computer's keyring, is refused too: store a copy with `secrets import`, or give the stack its own secret.

## Host guards

A secret with its **host guard** on (a connector's credential starts with it on, set to its service's hosts) goes
unasked only when every host the command names is on its list and the reader can follow where it goes (a `curl`,
`wget` or `git` command, piped into a reader like `jq`, or joined by `&&` or `;`). A script, an interpreter, a subshell,
`curl -L` or a host filled in at run time waits for a person's click, and an unattended turn is refused.

A secret refused or carded for where it was going: `secrets hosts NAME` says where it may go, so aim one plain
`curl`/`wget`/`git` command at those hosts. `secrets hosts NAME add HOST` (and `secrets hosts NAME off`) asks the owner
on a card. `on` and `remove` need nobody. A send card also offers "Always allow NAME to HOST".

What a guard does is the guardrails' `secrets.newHost` (set per secret too): under Comfort no guard asks or refuses,
and each list is kept for Secure. In a turn that took in outside content, a use off the list is queued for the owner
(carry on or end the turn, and make exactly the same call again when their yes wakes it). Only the owner sets it. A
secret in a keyring on the owner's computers keeps its keyring's list either way.

## Secrets kept on the owner's computers

Some secrets live in a **keyring on one of the owner's computers** (`intentic-keyring`), and the sandbox holds only a
pointer: the Secrets page lists them under "On your computers". Spend one like any other: a reference in a command, or
`mcp__secrets__type_secret` aimed (`where`) at a window on a connected computer, a phone attached to it, the sandbox's
desktop, a page in a sandbox browser or the owner's own browser. Each use is asked of that computer, which may ask the
person there, so an offline or locked computer is a refusal to report. Typing into a window goes unasked only into a
program on the secret's list (`secrets programs` reads and narrows it). `mcp__secrets__type_secret` takes
`for: {site}` or `for: {program}` instead of a name, as `secrets want` does. `secrets ask` lets the owner keep a new
secret there ("Where it's kept" on its card) when a computer's keyring answers.

## The privacy shield

Personal data (names, PESEL, ID numbers) kept from untrusted model providers, and tokens like `⟦PERSON_3⟧` in what you
read, are the privacy shield (Privacy & safety ▸ Privacy shield: **Off**, **Report** or **On**). It is on for a sandbox
made from November 2026. `privacy` says whether it is on and which providers are trusted. While on, an untrusted
provider reads personal data as tokens turned back into values on this machine: write a token exactly as given wherever
its value belongs and it resolves before anything runs. Before working through a dataset of people, teach it: `privacy
learn <file> --column first_name+last_name --column pesel:national-id` (CSV, TSV, JSON lines, or SQLite with `--table`
or `--query`). The values go to the daemon and are never printed. Turning it off, trusting a provider or forgetting a
dataset is the owner's.

In the chat, a value its model wrote as a token and that was put back here has a dashed underline ("Hidden from
model"), so a reply naming a person the model was never told about is the shield at work, not a leak.

A value that reached a provider unmasked is a leak. The owner reports one (the shield's **Leaks**, on its Advanced
side, or "Should have been masked" on selected text), or `privacy scan` suspects some in recent conversations for the
owner to confirm. A confirmed leak is masked from then on. Hardening it is a session the owner starts from that page:
`privacy leaks` lists each leak as an outline (never its value), `privacy try <file.json>` measures candidate rules and
name-list words against the leaks and recent text, and `privacy propose <file.json> --title "…"` hands them to the
owner. `privacy --help` has the file's format.
