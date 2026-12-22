# Contacts between sandboxes

Every other sandbox one sandbox reaches is a **contact**: another sandbox, any owner's, pinned to the key it showed
([cryptography.md](cryptography.md)). A contact speaks either for **the sandbox** as itself, or for **one person**, as
that person's own route between two sandboxes they are in. What a contact may do in a sandbox is that sandbox's
**grants** for it, set there and only told to the other side
([`s2s-identity.ts`](../../_shared/sandbox-contract/src/schemas/s2s-identity.ts)).

```dag
{ "title": "One contact, both ways", "direction": "LR",
  "nodes": [{ "id": "agent", "label": "Agent", "note": "contacts send · task · report", "accent": "1" },
            { "id": "outbox", "label": "Outbox", "note": "signed, retried a week", "accent": "neutral" },
            { "id": "door", "label": "Other sandbox", "note": "checks its grants", "accent": "2" },
            { "id": "thread", "label": "Thread", "note": "Messages", "accent": "neutral" },
            { "id": "task", "label": "Task", "note": "own conversation, lands there", "accent": "neutral" }],
  "edges": [{ "from": "agent", "to": "outbox" }, { "from": "outbox", "to": "door" },
            { "from": "door", "to": "thread" }, { "from": "door", "to": "task" },
            { "from": "task", "to": "outbox", "dashed": true }] }
```

An agent reaches every contact with one command, `contacts` ([`bin/contacts`](../../_sandbox/sandbox/bin/contacts)):

| Verb | What goes | Carried as |
| --- | --- | --- |
| `contacts send` | words and up to 20 files | a message into a thread over there; to a sandbox the person is in and that is no contact by that name, over their own contact there, which their card asks for once |
| `contacts task` | work, run in a conversation of its own over there | `task.*` messages under the contact's `task` grant; else an older sandbox's link card; else the person's own contact there |
| `contacts report` | a problem, for whichever of the owner's sandboxes claims a project | a `report` message, the platform naming the claimant ([account-routing.md](account-routing.md)) |
| `contacts forward` | a person's message that reached the wrong sandbox | nothing from here: a card, and their own press from their editor |

The `task` grant decides everything about a task, on the taking side: the role it wears (`actsAs`), whether it runs as
the person or as one of that sandbox's services (`runAs`), whether each task waits for its owner, and how many turns an
hour it may start. A person-scoped contact's task runs as that person, with their tier, areas and accounts there.

Each contact that gives this sandbox anything is also one tool server, `mcp__<contact>__…`, composed from what its
grants allow (`delegate`, the records tools, the shared files' tools, `run_command` and its two file tools where it
may be operated) plus `about` ([`contact-mounts.ts`](../../_sandbox/sandbox/src/s2s/contacts/contact-mounts.ts)).
Sending, reporting and forwarding are the command's alone, so a contact adds no tools beyond what it grants.

In the editor a contact is a conversation on the Messages page, and what it may do here is its Info. An older sandbox
(below) is listed there too, under its own heading, with its terms in the same switches.

**Contacts first (2026-11-27).** Between two sandboxes that take contacts (each answers `GET /s2s/identity`), what a link
carried is a contact's grants: its terms under their own names, its tasks as `task.*`
messages with their status pushed, its records and operating as calls. A link already proves both sandboxes to each
other, so an existing one becomes such a contact by itself, with no pairing again
([`links/upgrade/`](../../_sandbox/sandbox/src/links/upgrade)), and the editor's pairing makes a contact instead of
minting a link toward such a sandbox. Since 2026-12-21 the daemon refuses to mint one toward it too. The `/link/*` doors
are kept only for daemons from before contacts, until [v1.437.0 is the floor](#retiring-links).

**Said into a running conversation (2026-12-21).** `contacts send --wake <conversation>` names one of the person's own
conversations over there. The message carries it (`wake` on the `message` payload), is filed as any other, and is also said
into that conversation while a turn of it runs
([`message-wake.ts`](../../_sandbox/sandbox/src/s2s/messages/message-wake.ts)); it never starts one. Only a person-scoped
contact may ask it, and only for that person's own conversation, or the message is refused. A build from before files the
message and says it nowhere.

**One model (2026-12-19).** Until then an agent learned eight ways to reach another sandbox (`sandboxes send`,
`messages send`, `inbox`, a link card's `delegate`, `agents delegate --to`, a contact's task grant, `projects report`,
`agents redirect`), though the code already carried all of them as contacts' messages. The command, the seeded skill and
the editor now say one noun. The older names stay as quiet aliases that run `contacts`; the link card left the Devices
page and the catalog, and the Linked sandboxes section left Access ▸ Programs, both for Messages.

## Older sandboxes

A sandbox running a build from before contacts takes tasks only, over a **link**: a token its owner minted, held as a
`link` capability card on the asking side and as an inbound link on the taking side, with the same terms a task grant
holds. A link toward a sandbox that takes contacts becomes one by itself and is retired. Until then:

- the asking side's card is a row under Older sandboxes on Messages, with its state, and `contacts task` reaches it by its
  name, as `mcp__<card>__delegate` does;
- the taking side's inbound link is a row there too, its terms in the switches a contact's grants use and a waiting task's
  Allow and Decline under them;
- one minted by hand, for a sandbox the editor cannot pair from here, is made in Add contact ▸ Older sandboxes, which shows
  its address and token once, and a token from another owner is pasted the same way.

### Retiring links

Links end when the daemon floor (`OLDEST_SUPPORTED_DAEMON`) reaches **v1.437.0** (2026-12-03), announced on 2026-12-21 as
`NEXT_DAEMON_FLOOR` ([`daemon-floor.ts`](../../_shared/sandbox-contract/src/state/daemon-floor.ts)). Contacts began in
v1.433.0, but v1.433.0 to v1.436.0 speak only their first protocol (`s2s/1`), which every daemon since refuses, so a floor
there would leave those four with neither. Until the raise, the update card tells the owner of an older daemon that support
for it is ending. The raise deletes every branch tagged `compat(daemon<1.437.0)`, which
[`compat-floor-plan.mjs`](../../_tools/scripts/release/compat-floor-plan.mjs) lists: the `/link/*` and `/system/links` doors
and their store, the link card and its tool server, the follower that polls a link, the upgrade into contacts, and Older
sandboxes in the editor. An unupgraded link stops working then; the two sandboxes are paired again as contacts.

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

## Scoped to the sandbox, or to a person

Since 2026-11-24 work can also go to another sandbox as the person the asking conversation acts for
([account-routing.md](account-routing.md)); since 2026-11-27 that person's one-time pairing is their own person-scoped
contact. `contacts task <name>` looks, in order, for a contact this conversation may use, an older sandbox's link card, and
a sandbox the person is in, by the platform's word on which one they mean, over their contact there
([`linked-destinations.ts`](../../_sandbox/sandbox/src/links/linked-destinations.ts) `cardOrPersonDestination`):

- **A sandbox-scoped contact** is for unattended work under a role the taking sandbox's owner chose, for a sandbox the
  person is not in, and for operating or reading a sandbox (`operate`, `records`). Its tasks are that owner's, held to
  the grant and its approval.
- **A person-scoped contact** is the person's own work in a sandbox they are already in. It waits for no owner's Allow,
  only the person's one-time pairing, and the task runs with their tier, areas, credential reach and model accounts
  there, read there as theirs. It never operates. `--as-me` prefers it where the sandbox holds both.

Both are filed in one book on the taking side and run by the same code
([`link-tasks.ts`](../../_sandbox/sandbox/src/links/link-tasks.ts)), are followed on the same roster on the asking side, and
count toward `LINK_MAX_HOPS`.

## Changing a message, and who is writing

A message already in a thread can change on both sides (2026-12-22,
[`change-message.ts`](../../_sandbox/sandbox/src/s2s/messages/change-message.ts)). Only a person changes one, from the
Messages page; an agent reads the result in `messages`.

| Change | Carried as | What the other side does |
| --- | --- | --- |
| a reaction, on either side's message | `message.reactions`: every emoji that side has on it now (up to 12) | replaces that side's set |
| new words for a message the person sent | `message.edit`: the whole new text | replaces the words and marks the message edited |
| writing, or stopped | the call `chat.typing` | shows it for ten seconds after it was last said |

- **A change carries the whole of what now stands, dated.** Of two about one message the later one wins, whichever arrives
  first, so presses made while the other sandbox sleeps collapse into one entry in the outbox. A change is held to the
  contact's `message` grant, and one to a message the other side deleted does nothing there.
- **Editing words that have not left yet** changes the waiting message itself, and nobody sees an edit.
- **Writing is never stored or retried.** It is said when somebody starts and every four seconds they go on, over the
  calls door, and dropped if the contact does not answer.
- **An older sandbox refuses the new kinds** (`unknown_kind`). The change stays on this side and the message says it did
  not get there and why. Writing is simply not shown.

## What comes back from a task

A task's closing message is its report, pushed back as `task.update` with every move of its status. Everything else
comes back as the task's own messages (2026-12-20):

- **Files go by message, bound to the task.** The opening words of a contact's task name the command (`contacts send
  <contact> <file>…`) while the asking sandbox takes messages from this one. A message the task's conversation, or a
  subagent of it, sends to the contact that handed the task over carries the task's request id (`task` on the
  `message` payload, [`task-of-turn.ts`](../../_sandbox/sandbox/src/links/contacts/task-of-turn.ts)). The asking side
  files it in the contact's thread as any message, and also under the task: the row says it arrived, the report lists
  each message and its files with the `messages take` that copies them out, and one that arrives after the report is
  said to the parent on its own ([`contact-children.ts`](../../_sandbox/sandbox/src/links/contact-children.ts)
  `heardFiles`). The send is still the taking owner's outward action, held to their guardrails as any agent's send. A
  build from before reads such a message without its task.
- **A failed task can come back to life.** A task's turn that stops on a wall its sandbox re-runs past by itself (a
  spent allowance, an outage) still settles as failed, its error saying that the same turn runs again and when
  (`taskFailureWords`). The asking side takes a newer status after a settled one, so the re-run's start makes the record
  live again and its ending is the report the parent hears.
- **An operated shell is not a turn.** `run_command` runs as a person's terminal, naming no conversation, so the contact
  and thread lists answer it 403 with why rather than an empty list. Sending from that sandbox is a task's.

## What a task costs

A task opens a conversation, and its first turn carries the taking sandbox's whole turn context: the project map, the instructions, the skills and the tools. The spike on 2026-10-13 drove this sandbox from outside, through its public address, with a control token: authenticate 0.43 s, start 0.30 s, the whole turn about 7 s. Its one-word answer (`pong`) ran on a 98,747-token context, nearly all of it written to the prompt cache on that first turn. So a link is for work worth a turn of its own, not for one-line lookups: batch small questions into one task, and a role with a lean prompt makes every task through its link cheaper.

## Decisions

- **Accounts links withdrawn** (2026-11-11). From 2026-10-29 a link could also carry model accounts: static keys were copied across it, and a Claude sign-in was lent turn by turn, with the lending sandbox keeping the refresh token. It put a lender branch in the Claude token path and made one sandbox's turns depend on another sandbox answering, while connector cards could not travel at all. Static credentials now go through the connections hub on the owner's computer ([capabilities.md](capabilities.md#connections-hub)); a sign-in whose refresh token rotates is signed in on each sandbox. Upgrading retires the accounts-link cards, the links minted only to lend, and the borrowed list.
- **The editor pairs, the platform never does** (2026-10-13). The platform never holds a credential that drives a daemon ([topology.md](topology.md#trust-model)). The owner's editor is the one party already signed in to both sandboxes, so it mints the link on the taking side under the owner's own session there, and fills the card on the asking side ([`linkPairing.ts`](../../_editor/web/src/components/linkPairing.ts)). It offers only the sandboxes the reader owns or maintains, the tier the taking side's `POST /system/links` floor asks for, each with the machine it runs on and whether it answers. Since 2026-11-11 the press that makes the link also adds the card, as the chat card's did: nothing is left to copy. Since 2026-11-27 the same press makes a contact holding the terms as its grants wherever this daemon serves contact pairing and the far one answers it ([`contactPairing.ts`](../../_editor/web/src/components/contactPairing.ts)), and mints a link only toward a daemon from before; an agent's card for a link is then met by that contact. A link another owner minted can still be pasted by hand, in Add contact ▸ Older sandboxes. An agent's `capabilities request link --target <sandbox>` raises the same pairing inside its card in the chat, with the named sandbox chosen, so one press links them and saves the card (2026-10-15).
- **A waiting task points at its Allow** (2026-10-15). A task that waits for the taking sandbox's owner has no conversation to read yet, so its row on the asking side opens that sandbox's Messages page ([`linkedSubagent.ts`](../../_editor/web/src/models/fleet/linkedSubagent.ts)), switched to it, rather than an empty transcript: the contact's conversation holds its Allow, and an older sandbox's link is listed there with its own (2026-12-19; before, a link's Allow was on Access ▸ Programs).
- **A link of its own, not a control token.** A `drive` control token would reach the taking sandbox's whole fleet, every transcript and every file. Its prompts would also read as the owner's own words. A link reaches only what it opened, and its words are always marked as outside content.
- **Not a runner.** A runner is the asking sandbox's own container: the conversation, credentials and landing stay with its parent, and runner mode rewrites `/work` from the parent. A linked task is the other way round. It belongs to the taking sandbox, and only its report comes back.
- **Device-like, not a device** (2026-10-13). To the owner, another sandbox is another place their agent can act, held to what that side allows, as a computer is: a role picks a link card on the same devices list, and its tools are named after it. It is not the `device` kind: a device dials in and enforces shell and screen switches on its own machine, while a link is dialled out to, and its terms are a role, an approval and an hourly limit. The first cut was a `delegate(to)` tool in the subagents server, gated by the delegate shelf alone; the owner asked for this instead.
- **On Messages, not Devices** (2026-12-19). Once links became contacts, a link card on the Devices page and an inbound link on Access ▸ Programs were the same relationship in three places under two nouns. They are listed with the contacts now, an older sandbox under its own heading. A role still picks a link card on its devices list, since that is where it reaches what the turn may use.
- **Not `spawn`.** `spawn` promises the child's work comes back into the parent's checkout. A handed-over task's work never does, so it gets its own verb (`contacts task`, `delegate` on a contact's server) and its own row kind (`linked`). It shares the lifecycle verbs because supervising it is the same job.
- **Send, report and forward stay out of the tool servers** (2026-12-19). One server per contact holds only what its grants allow, since every tool rides every turn's context; the verbs that need no grant over there are the command's.
- **No model setting of its own.** A task runs on the model its grant's role names, else the taking sandbox's default. Everything about what a contact's tasks are is set on its grant, on the contact's Info in Messages, not on a second page.
- **Unattended on purpose.** Nobody on the taking side is watching, so the task gets no signed-in account unless the link's role carries one, and anything needing consent waits for that sandbox's owner.
- **Two hops at most** (`LINK_MAX_HOPS`). A task that came in from another sandbox, by any carrier, may be handed on once more. Past that, both sides refuse, so two sandboxes cannot pass one task back and forth for ever. The asking side counts hops from the root of the parent's family.
- **Records and operating, each off until the taking owner turns it on.** Records let a problem the owner met in one
  sandbox be looked into from another without starting a turn there. They read every conversation but a private one,
  whoever's it is, since sharing is the owner's choice for the whole sandbox. Operating exists because a delegated task
  cannot repair the sandbox's own shared state: its turn works in a checkout of its own, so a repair to the shared
  checkout (a `.git` pointer, a branch the land refuses) lands in the wrong copy, as in targowisko on 2026-11-11, which
  was finally repaired through the host's `docker exec`. Operating runs where a person's shell runs, and a
  person-scoped contact never operates.
- **Files back by message, not by a side channel** (2026-12-20). On 2026-12-20 an agent in this workspace ordered clips
  from shinobi-society for X posts. The task's report could carry only words, so the clips took a detour: `devices copy`
  from the task (shinobi-society reaches none of the owner's computers), a share link (the platform keeps none), a
  probe file in shinobi-society's internet-public `public/`, and `messages send` from an operated shell (which read "No
  contacts yet" though the two had been contacts for weeks) all failed, and the clips went as an orphan commit on a
  GitHub branch of shinobi-society's workspace repository. The message kind already carried 20 files and 10 MB; what was
  missing was the task knowing it, the message knowing its task, and the asking side's report naming it. A second
  carrier for files (an attachment on `task.update`, a pull over a call) was not added: the message already has the
  outbox's week of retries, the receiver's grant, its thread and `messages take`.
- **A settled contact task takes a newer status** (2026-12-20). The same day, the second batch of clips failed over
  there on a Claude usage limit at 19:22, was re-run by shinobi-society at 21:50 and finished at 23:08, but this side
  had settled it as failed and ignored every later `task.update`: the parent never heard the report, and its notes
  said the batch was never made. Only a newer version reopens a settled task, since a live task's version may step back
  by its parking bit.
- **Speaker, not schema.** A linked task is drawn as the existing `program` speaker, not a new speaker kind. A newer daemon would otherwise send a speaker kind an older editor cannot parse, and the whole transcript would fail with it.

## Between owners

A contact is not tied to one owner: any sandbox reached by its address (a platform host or an own domain) can be one,
found through the directory or named by hand. What the old "links between owners" design waited for is now held by
contacts:

1. **An identity for the asking sandbox.** Every message is signed by the sender's key set, and the receiving side pins
   that key at the handshake, so its records and approvals name "sandbox X at address Y" whatever the platform says. A
   key changed without proof from the pinned one holds the contact both ways until a person trusts the new key.
2. **Terms the receiving owner sets.** Grants are decided only on the receiving side, and a contact request is accepted
   by a person's press there. Reports, records and files each need their own grant, and every read of records and
   change to shared files is logged there.
3. **Whose allowance a task spends.** A task still runs on the taking sandbox's allowance. Between owners that is the
   taking owner's choice, made when they give the `task` grant (with `approve` to see each one first); nothing bills
   the asking owner.

What contacts between owners do not do: share an organisation's roster (a person in the other organisation is still
reached as a member of a sandbox, with their own reach), or carry a model account or a credential.
