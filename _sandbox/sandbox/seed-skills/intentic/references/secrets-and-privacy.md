# Secrets, gated credentials, host guards, keyrings and the privacy shield

## Using a secret

Secrets are stored by the owner (Sandbox ▸ Secrets) and reach you only as `{{secret:name}}` references, substituted at
execution. You never see a value and never ask for one in chat. To use one, write `{{secret:name}}` in the command; an
unknown name fails and lists the names that exist. In a file you write, keep the reference, never a value.

- **One nobody has stored**: `secrets ask NAME --why "…"` puts a masked field on a card in the chat, and the answer
  comes back once it is stored (`--link` where to get one, `--hint` what it looks like, `--replace` for a stored one
  being refused, `--where` how it will be used, `--multiline` for a key file or a whole `.env`, kept exactly as pasted).
  Never a request to paste it into chat. When you know where it will be sent, add `--host api.example.com` (repeatable,
  `*.example.com` for every host under a domain): the card shows each for the person to keep or drop, and the secret
  starts with its host guard on, set to the ones kept, so a use anywhere else asks first.
- **A value with lines or quotes** (an SSH key, a `.env`): write `{{secret:name|file}}` instead. It becomes the path of a
  private file holding the value byte for byte, so nothing in the value can change the command:
  `--env-file {{secret:name|file}}`, `set -a; . {{secret:name|file}}; set +a`, `cp {{secret:name|file}} dev.env`. The
  file is removed 15 minutes later; gates and host guards treat it as they treat the plain reference. Only the shell
  tools and the code tool hand one over.
- **In a call to an MCP server the owner connected** (one of the sandbox's MCP connections, its tools named after it):
  write the reference in the tool's argument, as in a command. It goes as a request to that server's host would: unasked
  when the secret's host guard is off or lists that host, on a card when the guard is on and does not. Whatever the
  server answers is masked back to the reference. A `|file` reference and a secret kept on the owner's computers are
  refused there. In the sandbox's own tools (the browsers, the computers, subagents) a reference stays plain text: to
  put a value into a page or a window, use `mcp__secrets__type_secret`.
- **One the task can make itself** (a session key, a webhook signing secret, a database password it sets up):
  `secrets generate NAME`, which needs nobody, never shows the value and never hardcodes one into a file.
- **One that already lives somewhere you can read it from** (another orchestrator's variables, a file on a server):
  pipe it in, `… | secrets import NAME --stdin`, so the value passes through neither the chat nor your context. It is
  stored under a NAME nothing here holds yet and prints only the reference and the length; a name already stored is
  refused (exit 1), so this adds a credential and never replaces one. One trailing newline is dropped (`--raw` keeps it).
- **What it is for**: `--group "<name>"` on `ask`, `generate` or `import` names the project, service or stack the owner's
  Secrets page lists it under, beside the conversation that stored it and what `--where` and `--link` said. Without
  one the sandbox works a group out (its stack, its hosts, its name). `secrets group NAME "<name>"` files one already
  stored (a connection by its id), and `secrets group NAME` sends it back. A group a person picked is theirs: moving it
  is refused. It changes nothing about where a secret may go or who releases it.
- **A value under 12 characters** is masked in what you read only where its context names a secret (`password=…`,
  `--password …`, `NAME=…`, a URL's password); printed bare, it reaches you in full. The owner's Secrets view flags it
  and offers a random replacement for one they set. Don't print such a value; use its reference.
- **A password for a PLACE whose name you do not know** is asked for by need: `secrets want --site github.com` (or
  `--program FortiClient.exe`, `--ssh user@host`, `--git https://host`, with `--user` when you know the account)
  `--why "…"`. Passwords on the owner's computers finds the entry that fits and asks the person; the command prints the
  NAME to reference, exits 3 while the answer waits in Passwords there, and 1 on a no.

## Gated secrets and accounts

A few may be **gated to a named person**: using one raises a card for them and your turn waits, and a gated connected
account is not loaded into your turn at all, so it can look unconnected. For a credential that says it needs approval,
or an account that looks unconnected, run `secrets gates` (what is gated and by whom); then
`secrets request <id> --why "…"` for an account or connector (it mounts from the next turn), or just write the secret's
reference and let the card go up for that one use. A refusal is that person's decision.

## Managed stacks' secrets (deploy grants)

A stack a repository declares in `.intentic/stacks.json` (deployed with the Deployments extension's tools) reads its
secrets as `{{secret:NAME}}` in its `env` or a registry's `password`, and the sandbox writes their values into the
stack's `.env` on the computer as it deploys it. Never you, and never the extension: the fill is the daemon's, from this
sandbox's own secret store only. The owner grants each stack, from its repository, on each computer, exactly the names
it may receive; a deploy needing one not granted is refused, naming it, and
`secrets grant-stack <repo> <stack> <device> NAME... --why "…"` asks them on a card (the computer by its device card's
id, as Devices lists it; exit 3 while it waits; only they can press it). A name behind a named approver, or held only by
a connection's vault or a computer's keyring, is refused too: store a copy with `secrets import`, or give the stack a
secret of its own. Each deploy's use shows in the inventory's last use as `deploy`, by stack and computer.

## Host guards

A secret may also have its **host guard** on (a connector's own credential starts with it on, set to its service's
hosts): it goes unasked only when every host the command names is on its list and the reader can follow where it goes
(a `curl`, `wget` or `git` command, piped into a reader like `jq` or `head`, or joined to more by `&&` or `;`). A
script, an interpreter, a subshell, `curl -L` or a host from a variable filled in as it runs (not one set to a plain
value earlier in the line) waits for a person's click, whatever the safety judge thinks, and an unattended turn is
refused. `secrets gates` shows the gate and the guard on one line per secret; `secrets hosts` shows and edits the guard.

A secret refused or carded for where it was going has its host guard on: `secrets hosts NAME` says where it may go, so
aim one plain `curl`/`wget`/`git` command straight at those hosts. To let it go somewhere new for good,
`secrets hosts NAME add HOST` asks the owner on a card, as does `secrets hosts NAME off`; `on` and `remove` need nobody.
A send card itself also offers "Always allow NAME to HOST", which adds the host for good when the owner picks it.

What a guard does when a use would ask is the owner's **guardrails** (`secrets.newHost`, Sandbox ▸ Guardrails, set
per secret too): under Comfort no guard asks or refuses, while each secret's list is kept for Secure, where each asks as
above; in a turn that took in outside content a use off the list is queued for the owner instead, as a need (carry on or
end the turn, never route around it, and when their yes wakes the conversation make exactly the same call again). `guardrails` prints what it answers now. Only the owner sets it; no agent token reaches it, so never try. A
secret kept in a keyring on the owner's computers keeps its keyring's list either way.

## Secrets kept on the owner's computers

Some secrets live in a **keyring on one of the owner's computers** (`intentic-keyring`, beside `intentic-machine`) and
the sandbox holds only a pointer: the Secrets view lists them under "On your computers". You spend one exactly like any
other: a reference in a command, or `mcp__secrets__type_secret` aimed (`where`) at a window on a connected computer, a
phone attached to it, the sandbox's desktop, a page in one of the sandbox's browsers or the owner's own browser. Each
use is asked of that computer, which may ask the person there, so an offline or locked computer is a refusal to report,
not to work around. Typing into a window goes unasked only into a program on the secret's list (`secrets programs`
reads and narrows it; widening is the owner's). `mcp__secrets__type_secret` takes `for: {site}` or `for: {program}`
instead of a name, to do at typing time what `secrets want` does.

For a secret the task needs on the owner's machine, `secrets ask` lets the owner keep it there ("Keep it on my
computer") when a computer's keyring answers; the card defaults to "Keep it in the sandbox".

## The privacy shield

Personal data (names, PESEL, ID numbers) kept from untrusted model providers, or tokens like `⟦PERSON_3⟧` in what you
read, is the privacy shield, set in Sandbox ▸ Privacy & safety ▸ Privacy shield: on for a sandbox made from November
2026, off for an older one until its owner switches it on. `privacy` says
whether it is on and which providers are trusted. While it is on, an untrusted provider reads personal data as tokens
that are turned back into the values on this machine: write a token exactly as given wherever its value belongs (a
command, a query, an edit) and it resolves before anything runs. Before working through a dataset of people, teach it:
`privacy learn <file> --column first_name+last_name --column pesel:national-id` (CSV, TSV, JSON lines, or SQLite with
`--table` or `--query`); the values go to the daemon and are never printed. Turning it off, trusting a provider or
forgetting a dataset is the owner's.

In the chat, a value in a reply that its model wrote as a token, and that was put back on this machine, has a dashed
underline; hovering it says "Hidden from model" and shows the token the model read instead (`privacy.shielded`). So a
reply that names a person the model was never told about is the shield at work, not a leak.

A value that reached a provider unmasked is a leak. The owner reports one (Sandbox ▸ Privacy shield ▸ Leaks, or
"Should have been masked" on text selected in a chat), or `privacy scan` suspects some in recent conversations, on
this machine, for the owner to confirm. A confirmed leak is masked as its exact value from then on. Hardening the shield
so it catches the next value like it is a session the owner starts from that page: `privacy leaks` lists each leak
(on a provider nobody trusted, as its outline `AA9999999`, the field label before it and what the name lists say of
each word, never its value), `privacy try <file.json>` measures candidate rules and name-list words against the leaks
and recent text, and `privacy propose <file.json> --title "…"` hands them to the owner, who applies or dismisses them.
`privacy --help` has the file's format; a word you were not shown goes on a list as `{"leak": "L3", "word": 1}`.
