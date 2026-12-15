# Linked sandboxes

A link lets one of an owner's sandboxes hand tasks to another of theirs: the asking sandbox's agent calls that sandbox's `delegate` tool, and the task runs as a conversation of its own in the other sandbox, with that sandbox's repositories, connections and credentials, under terms only that sandbox's owner sets.

```mermaid
flowchart LR
    subgraph A["Asking sandbox"]
      agent["agent<br/>mcp__ops__delegate · wait · send"] --> children(["linked child<br/>on the roster"])
      children --> client["link client<br/>link card's token"]
    end
    subgraph B["Taking sandbox"]
      doors["link doors<br/>/link/*"] --> tasks(["task<br/>role · approval · limits"])
      tasks --> turn["unattended turn<br/>own worktree, lands here"]
    end
    editor["Owner's editor<br/>signed in to both"] -. "pairs once" .-> client
    editor -. "mints the link" .-> doors
    client -->|"HTTPS, the far sandbox's own address"| doors
```

**Contacts first (2026-11-27).** Between two sandboxes that speak `s2s/1` (each answers `GET /s2s/identity`), what a link
carried is a contact's grants: its terms under their own names, its tasks as `task.*`
messages with their status pushed, its records and operating as calls. A link already proves both sandboxes to each
other, so an existing one becomes such a contact by itself, with no pairing again
([`links/upgrade/`](../../_sandbox/sandbox/src/links/upgrade)), and the editor's pairing makes a contact instead of
minting a link toward such a sandbox. The `/link/*` doors are kept only for daemons that do not speak `s2s/1`
(2026-11-27).

## Shared files

A contact's `files` grant (2026-12-14) shares named folders of one sandbox with another: the source of truth stays where
it is, and the receiving sandbox keeps a read-only copy it can grep and read without asking again. It is what a "company
brain" sandbox gives each person's own sandbox. The code is [`s2s/files/`](../../_sandbox/sandbox/src/s2s/files), the
shapes and limits [`s2s-files.ts`](../../_shared/sandbox-contract/src/schemas/s2s-files.ts).

```dag
{ "title": "One shared file, both ways", "direction": "LR",
  "nodes": [{ "id": "brain", "label": "Sharing sandbox", "note": "folders, the truth", "accent": "2" },
            { "id": "mirror", "label": "refs/mirrors/<contact>", "note": "read-only copy", "accent": "1" },
            { "id": "agent", "label": "A turn there", "note": "rg, cat, change_files", "accent": "neutral" }],
  "edges": [{ "from": "brain", "to": "mirror" }, { "from": "agent", "to": "mirror", "dashed": true }, { "from": "agent", "to": "brain" }] }
```

- **The sharing side decides everything, on every call.** The grant names folders, never the whole workspace. A
  person-scoped contact reaches only what of them that person's own areas there hold, and changes only where that person
  may edit. Reach is worked out afresh per call, so an area edited or a grant narrowed holds from the next call. A path
  is held to that reach as spelled and as it really lands on disk, so a link inside a shared folder leads nowhere out
  of it; a `.git` and the sandbox's own configuration are never reached.
- **The copy is a cache, not a second checkout.** It lives on the reference shelf, which no repository tracks. A sync
  lists what the sharing side holds (paths, sizes, sha256), fetches only what differs, and verifies every file's hash
  before writing it. Anything else in the folder (a file changed by hand, a stray, a link) goes to the trash and is
  counted as `reverted`. There is no local edit state to merge, so there are no merge conflicts to resolve.
- **Changes go to the source, checked against what was read.** `change_files` sends creates, replaces, edits and
  deletes in one call. Each replace or delete names the sha256 it read, and each edit must find its exact text. If any
  change no longer holds, nothing is written and the conflicts come back, so two people editing never overwrite each
  other silently. A delete goes to the sharing side's trash, and every change lands in its audit trail under the
  person or contact that made it.
- **Freshness is pushed, then pulled.** When something under a shared folder moves, the sharing side sends that
  contact `files.changed`, which carries no paths or bytes, with at most one waiting per contact. The receiving side
  syncs a second later. It also syncs at boot, after its own changes, on `sync_files`, and on an hourly sweep, so a
  lost notice costs at most an hour.
- **A person's files stay with that person.** Every unfenced turn in a sandbox can read its shelf, so a person-scoped
  contact's files are copied only into a sandbox that person owns. Anywhere else the copy is `held-back`, and that
  person's turns reach the files by call (`search_files`, `read_files`).
- **Withdrawn means removed.** When the sharing side refuses (grant withdrawn, or the person no longer on its roster),
  the copy is emptied. When it is unreachable, the copy stays as last synced, and its status says since when.

## A link, or delegating as yourself

Since 2026-11-24 a task can also go to another sandbox without a link, as the person the asking conversation acts for ([account-routing.md](account-routing.md), [`person-tasks.ts`](../../_sandbox/sandbox/src/links/person-tasks.ts)). Each is for a different job:

- **A link** is for unattended work under a role the taking sandbox's owner chose, for a sandbox the person is not in, and for operating or reading a sandbox (`operate`, `records`). Its tasks are the taking owner's, held to the link's terms and approval.
- **A person route** (`agents delegate --to <sandbox>`, `delegate(to, task)` on the `subagents` server) is the person's own work in a sandbox they are already in. It needs no link and waits for no owner's Allow, only the person's one-time pairing. The task runs with their tier, areas, credential reach and model accounts there, and they read it there as theirs. It offers no `operate` and no records.

Both are followed by the same follower on the same roster, and both count toward `LINK_MAX_HOPS`.

## What a task costs

A task opens a conversation, and its first turn carries the taking sandbox's whole turn context: the project map, the instructions, the skills and the tools. The spike on 2026-10-13 drove this sandbox from outside, through its public address, with a control token: authenticate 0.43 s, start 0.30 s, the whole turn about 7 s. Its one-word answer (`pong`) ran on a 98,747-token context, nearly all of it written to the prompt cache on that first turn. So a link is for work worth a turn of its own, not for one-line lookups: batch small questions into one task, and a role with a lean prompt makes every task through its link cheaper.

## Decisions

- **Accounts links withdrawn** (2026-11-11). From 2026-10-29 a link could also carry model accounts: static keys were copied across it, and a Claude sign-in was lent turn by turn, with the lending sandbox keeping the refresh token. It put a lender branch in the Claude token path and made one sandbox's turns depend on another sandbox answering, while connector cards could not travel at all. Static credentials now go through the connections hub on the owner's computer ([capabilities.md](capabilities.md#connections-hub)); a sign-in whose refresh token rotates is signed in on each sandbox. Upgrading retires the accounts-link cards, the links minted only to lend, and the borrowed list.
- **The editor pairs, the platform never does** (2026-10-13). The platform never holds a credential that drives a daemon ([topology.md](topology.md#trust-model)). The owner's editor is the one party already signed in to both sandboxes, so it mints the link on the taking side under the owner's own session there, and fills the card on the asking side ([`linkPairing.ts`](../../_editor/web/src/components/linkPairing.ts)). It offers only the sandboxes the reader owns or maintains, the tier the taking side's own Linked sandboxes section and its `POST /system/links` floor ask for, each with the machine it runs on and whether it answers. Since 2026-11-11 the press that makes the link also adds the card, as the chat card's did: nothing is left to copy. Since 2026-11-27 the same press makes a contact holding the terms as its grants wherever this daemon serves contact pairing and the far one answers it ([`contactPairing.ts`](../../_editor/web/src/components/contactPairing.ts)), and mints a link only toward a daemon from before; an agent's card for a link is then met by that contact. The address and token fields stay under the card's Advanced, so a link another owner minted can still be pasted by hand. An agent's `capabilities request link --target <sandbox>` raises the same pairing inside its card in the chat, with the named sandbox chosen, so one press links them and saves the card (2026-10-15).
- **A waiting task points at its Allow** (2026-10-15). A task that waits for the taking sandbox's owner has no conversation to read yet, so its row on the asking side opens the Linked sandboxes section of that sandbox's Access ▸ Programs ([`linkedSubagent.ts`](../../_editor/web/src/models/fleet/linkedSubagent.ts)), switched to it, rather than an empty transcript. One handed to a contact waits on that sandbox's Messages ▸ Contacts instead, which its row opens (2026-11-27).
- **A link of its own, not a control token.** A `drive` control token would reach the taking sandbox's whole fleet, every transcript and every file. Its prompts would also read as the owner's own words. A link reaches only what it opened, and its words are always marked as outside content.
- **Not a runner.** A runner is the asking sandbox's own container: the conversation, credentials and landing stay with its parent, and runner mode rewrites `/work` from the parent. A linked task is the other way round. It belongs to the taking sandbox, and only its report comes back.
- **Device-like, not a device** (2026-10-13). To the owner, another sandbox is another place their agent can act, held to what that side allows, as a computer is. So it sits under Your devices and on the Devices page, a role picks it on the same devices list, and its tools are named after it. It is not the `device` kind: a device dials in and enforces shell and screen switches on its own machine, while a link is dialled out to, and its terms are a role, an approval and an hourly limit. The first cut was a `delegate(to)` tool in the subagents server, gated by the delegate shelf alone; the owner asked for this instead.
- **Not `spawn`.** `spawn` promises the child's work comes back into the parent's checkout. A linked task's work never does, so it gets its own verb (`delegate`) and its own row kind (`linked`). It shares the lifecycle verbs because supervising it is the same job.
- **No model setting of its own.** A task runs on the model the link's role names, else the taking sandbox's default. Everything about what a link's tasks are is set on the link, on Sandbox ▸ Access ▸ Programs, not on a second page.
- **Unattended on purpose.** Nobody on the taking side is watching, so the task gets no signed-in account unless the link's role carries one, and anything needing consent waits for that sandbox's owner.
- **Two hops at most** (`LINK_MAX_HOPS`). A task that came in over a link, or routed in as a person, may be handed on once more. Past that, both sides refuse, so two sandboxes cannot pass one task back and forth for ever. The asking side counts hops from the root of the parent's family.
- **Records and operating, each off until the taking owner turns it on.** Records let a problem the owner met in one
  sandbox be looked into from another without starting a turn there. They read every conversation but a private one,
  whoever's it is, since sharing is the owner's choice for the whole sandbox. Operating exists because a delegated task
  cannot repair the sandbox's own shared state: its turn works in a checkout of its own, so a repair to the shared
  checkout (a `.git` pointer, a branch the land refuses) lands in the wrong copy, as in targowisko on 2026-11-11, which
  was finally repaired through the host's `docker exec`. Operating runs where a person's shell runs, and a
  person-scoped contact never operates.
- **Speaker, not schema.** A linked task is drawn as the existing `program` speaker, not a new speaker kind. A newer daemon would otherwise send a speaker kind an older editor cannot parse, and the whole transcript would fail with it.

## Links between owners: not yet

Today both sandboxes must be one owner's: pairing needs a session on each, and the link's terms assume the person setting them trusts the other side as their own.

A link between owners (an agency and its client, one team and another) needs three things this design does not have, so it waits for a decision of its own:

1. **An identity for the asking sandbox**, not just a token. The taking side should be able to say "sandbox X of account Y" in its records and its approvals. The platform could sign that the way it signs an email identity assertion: an Ed25519 statement naming the asking sandbox, its account and a nonce, which the taking daemon checks with the platform's public key. Each owner opts in per link, as they opt a person in to email sign-in. The platform would vouch for *who is asking* and still never hold the credential.
2. **Terms that bind the far owner's data**: what a report may carry back (no file contents, a size cap, redaction through the privacy shield), and a record of every task the other owner's agent ran, kept by the taking side and readable by both.
3. **Money**: whose model allowance a task spends. Today it is the taking sandbox's, which is right for one owner and wrong for two.

Until then, a person in the other organization is reached the way people already are: as a member of the sandbox, with their own reach.
