# Access

Every turn acts for someone, and what it may reach is decided by who that is and what it wears: the people who wrote in its conversation, or the service an unattended run acts as, each held to an access profile, and the role it wears, held to every access profile that lists it. A role otherwise only shapes who the turn speaks as and how it behaves.

```mermaid
flowchart TB
    subgraph chain["Who the conversation acts for (latched, never shrinks)"]
        people["people<br/>everyone who wrote in it"]
        services["services<br/>runAs of an automation, sender rule,<br/>link or control token"]
    end
    services -->|"acts for"| steward["its steward<br/>a person on the roster"]
    people --> hard
    steward --> hard
    services -->|"held to"| profile["its access profile"]
    profile --> hard
    role["the role it wears"] -->|"held to"| roleProfile["every profile listing it in roles"]
    roleProfile --> hard
    org["organisation ceiling<br/>tools · AI accounts"] --> hard
    hard["Reach = intersection of every limit<br/>credentials · AI accounts · tools · fence"]
    hard --> accounts["role picks the signed-in accounts<br/>it speaks through, inside reach"]
    accounts --> gates["credential gates: an approver's click,<br/>inside reach"]
    gates --> turn(["turn"])
```

## Four nouns

- **A principal** is who a turn acts for. A *person* is the owner or someone on the roster ([`members.ts`](../../_shared/sandbox-contract/src/schemas/members.ts)). A *service* ([`services.ts`](../../_shared/sandbox-contract/src/schemas/services.ts)) is a named non-human, such as "Marketing bot" or "Nightly fixer", that a person stewards. Automations, sender rules, inbound links and control tokens run as a service by naming it in `runAs`.
- **An access profile** ([`access-profiles.ts`](../../_shared/sandbox-contract/src/schemas/access-profiles.ts)) is the hard layer: the areas a holder sees and edits, whether their conversations run agents, the connections and secrets they may spend, the AI accounts their turns may run on, a ceiling on tools, and which assistants a guest talks to. It is named and reusable, and one shape serves both kinds of principal, so an intern and the marketing bot can hold the same one. A person holds one profile or answers of their own written on their row. A service holds one profile or none.
- **A role** is the job a conversation does: prompt, skills, briefing, preferred models, starting folder and the signed-in accounts it speaks through. Everything else it may reach is access: the access profiles that list the card in `roles` join the chain below, so a read-only Reviewer is a card listed by a read-only profile. The link lives on the profile, off the workspace, because the card sits in the tracked `roles.json` where a conversation could edit it. A role never widens what the people or service a turn acts for may reach.
- **An assistant** is how someone reaches an agent. A guest's assistants are the roles their profile lists, or every role that works in their areas. An outward assistant (a website chat, a Discord bot) is a listener automation: its role, the service it runs as, and its sender rules.

## How a turn's reach is worked out

The conversation latches who it acts for as its turns begin ([`identity-latch.ts`](../../_sandbox/sandbox/src/conversations/actor/identity-latch.ts)): `people` grows with each person who asks it for a turn, and `services` with each service a turn runs as. Neither ever shrinks, and a spawned child or a peer's message brings its speaker's along. What the conversation may reach is then the intersection of every limit in that chain ([`principal-chain.ts`](../../_sandbox/sandbox/src/access/principal-chain.ts)), read live on every use:

| Limit | Comes from |
| --- | --- |
| A person | their roster row: the owner every answer, anyone on the roster what their row says (a maintainer runs every tool but may be held to some AI accounts, connections and secrets), someone no longer on the roster nothing. An AI account a person connected themselves is always in their list |
| A service | its steward, as a person above, intersected with its profile. A service, steward or profile that no longer exists reaches nothing |
| The role it wears | every access profile whose `roles` lists the card, read for the role the turn names (or, for an exit mid-turn, the one the conversation's last turn wore). A built-in is listed by none. Each such limit is marked as the role's, the one kind a person can get past, by switching the conversation to another role |
| The organisation | the ceiling a bound sandbox's policy carries, on tools and AI accounts |

That intersection decides four things, each where the daemon already enforced it for people:

- **Credentials**: a capability outside it is never mounted, its variables and skill are left out, and every exit that spends a secret refuses it ([`credential-reach.ts`](../../_sandbox/sandbox/src/secrets/credential-reach.ts)).
- **AI accounts**: a turn naming an account outside it is refused, one left to the sandbox's pick runs inside it, and a conversation remembering one outside it is moved ([`account-reach.ts`](../../_sandbox/sandbox/src/agent/run/decide/account-reach.ts)). The editor reads the same list off `GET /members/self` and applies the same rule ([`aiReach.ts`](../../_editor/web/src/models/providers/aiReach.ts)), so nothing is found out at Send. A provider none of whose accounts the person may use is "not shared with you": the model picker folds it behind one row and refuses its rows, with no Connect beside them. A new chat opens on a model they may use. A chat sitting on a model they may not use says so above the composer, offering another model, or a request to the owner when nothing is theirs. A model counts as spent when the person's own accounts are. The editor reads the person's own row only: an organisation's ceiling and the other people in a shared conversation are held by the daemon alone.
- **Tools**: a turn's shelves are the full toolbox under the ceiling of every limit ([`turn-premise.ts`](../../_sandbox/sandbox/src/agent/run/decide/turn-premise.ts)). No card lifts a shelf. An agent asking for one with `grants request` is shown a card offering the roles that have it when only its role's profile withholds it, and refused when the people or service it acts for are held back, since no role has more than they do ([`grant-need.ts`](../../_sandbox/sandbox/src/needs/kinds/grant-need.ts)).
- **The fence**: a conversation is born inside its starter's areas. A service's run is born inside its steward's areas intersected with its profile's, as area ids. Each turn is narrowed further to the areas of the profiles listing its role ([`roles.ts`](../../_sandbox/sandbox/src/roles/roles.ts) `roleFence`).

Deleting a profile that lists a role is refused like one a person or a service holds: taking it away would widen every conversation wearing that role.

A person pressing an extension's button is a person here too (2026-11-26). A request through `/x/<id>` reaches the extension's backend carrying an assertion of who the daemon verified, minted for that extension and good for two minutes ([`caller-assertion.ts`](../../_sandbox/sandbox/src/extensions/backend/caller-assertion.ts)), and a turn the backend starts with it through POST /agent is that person's: the daemon reads them from the roster at that moment, holds them to the route's floor, and the conversation is born inside their areas and latches them among its people, exactly as if they had sent it. Without the assertion a turn an extension starts stays the extension's own, which acts for the owner. Only the extension the assertion was minted for can present it, beside its own token; a panel, an agent or a person's own bearer cannot, so no program borrows a person's name, and no assertion lifts a person above what their row holds. A backend reading the workspace holds a fenced member to the same folders (`api.caller(request).reaches(path)`).

## Services

A service always acts for its steward, so the oldest rule here still holds for unattended work: an agent never holds more than the person it acts for. A steward is the owner or someone on the roster who runs agents here. The profile narrows that further, and naming one is how unattended work stops reaching everything its steward can.

- Before a fire starts a turn, the daemon checks the service still stands ([`service-standing.ts`](../../_sandbox/sandbox/src/access/service-standing.ts)). One whose steward left the roster, or whose service or profile was deleted, is recorded as skipped with that reason rather than run on nothing.
- An automation save is refused when its role speaks through an account its service's profile leaves out, or when none of the models it may run on is an AI account the service may use: the run could only fail.
- `runAs` left out keeps what unattended work always did: it acts for the sandbox's owner with no profile, and the No accounts role keeps signed-in accounts away from it.

## Profiles on a person

A member's row holds either answers of its own or `profile: <id>`. A row holding a profile carries that profile's answers written out on it, so every reader of the row (the route floors, the authorizer, the platform's copy of the tier, the presence list) reads one shape. Saving a profile rewrites the rows of everyone who holds it and closes their open sockets, as a re-grade does, and answers with each holder's tier so the editor can bring the platform's copy along. A profile cannot make a maintainer: that tier holds the owner's operating authority and is granted to a person, never through something shared. Rights (below) are not in a profile either, for the same reason: they ride beside it on the person's row.

## Who runs which part

Full access (the maintainer tier) runs the sandbox as the owner does, people and access included, their own row too. Someone with access of their own may be given parts of it one at a time, as `manages` on their row ([`members.ts`](../../_shared/sandbox-contract/src/schemas/members.ts) `ManageRightSchema`):

| Right | What it opens |
| --- | --- |
| `people` (People & access) | the roster and the platform's invite records, requests for access, areas, access profiles, who opens previews, another member's passkeys |
| `secrets` (Secrets) | the Secrets page whole: values, approvers, host and program guards, how a command-line tool's credential reaches the agent |
| `privacy` (Privacy shield) | what the shield masks, reading masked values back, teaching and forgetting datasets |
| `ownAccounts` (their own AI accounts) | connecting AI accounts; the ones they connected are theirs to run on whatever their AI accounts list says, and theirs alone to rename or disconnect |

A route that runs one of these parts names it (`right` in its RouteMeta), and `memberRefusal` admits whoever holds it below the route's floor, so the editor and the daemon still answer from one check. People & access below Full access is bounded by `peopleChangeRefusal`, on the daemon and on the platform alike: it never grants Full access, never changes a Full access person's access or its holder's own, and hands out only the rights its holder has. An area its holder is fenced to, and the profile their own access comes from, are changed by the owner or Full access.

Full access also renames the sandbox and changes its logo on the platform. What stays the owner's alone is what is theirs personally: the platform's record of the sandbox (plan, deleting it), adopting it again on the platform, the require-a-passkey switch and its recovery codes, the owner's own passkeys, the owner's computers (typing a secret there, pairing their keyrings, connecting a device) and loosening the network fence, which the machine checks against the owner's passkey.

Who connected each AI account is recorded beside the roster ([`account-connectors.ts`](../../_sandbox/sandbox/src/auth/members/account-connectors.ts)) and shown on every list of accounts, so whoever narrows a person's AI accounts sees whose account each one is.

## Where a person's access ends

A person below the owner opens the same editor, so every place, press and read has to know what they may do before it
is drawn. One check answers that on both sides: the daemon refuses with it ([`member-reach.ts`](../../_shared/sandbox-contract/src/protocol/member-reach.ts)
`memberRefusal`: each route's floor, a guest's list, running agents off), and the editor asks the same function over the
same facts (their tier and `GET /members/self`) through [`useAccess`](../../_editor/web/src/client/sandbox/access/useAccess.ts).
A route whose handler holds a stricter tier declares it as its floor too (`POST /system/passkeys/policy` is the owner's),
so the declaration tells the truth.

- **Nothing is sent that would be refused.** The fetch layer asks the check before every request to the active
  sandbox ([`forecast.ts`](../../_editor/web/src/client/sandbox/access/forecast.ts)) and answers a refusal itself, in the
  daemon's own body marked `predicted`. A read refused that way is `locked`, not failed: never retried, never logged as
  a failure, never drawn as "couldn't load", and the background loader counts it as done. A refusal the editor did not
  foresee asks for the person's access again, since its record is stale, and is reported as `query.refused`.
- **A refusal is said in the app's words.** Its reason (a tier, agents off, a guest's door, a folder outside the areas,
  an organisation's lock) reads as one sentence from [`accessWords`](../../_editor/web/src/client/sandbox/access/accessWords.ts),
  wherever it is drawn, never as "maintainer access required".
- **What it looks like** depends on what was refused. A place the person can never open is not in the rail, the hub,
  the palette or search, and a link to it opens a gate saying who it is for (`AccessGate`), never a silent redirect. A
  place they can read but not change is drawn read-only, its edit controls gone and one quiet line saying why
  (`AccessNote`). The one press they came for becomes an explained substitute (Request land, a read-only composer, a
  card saying whom it waits on); every other press they cannot make is not drawn. A tone is never `danger`: being
  read-only is how the place is for them, not something that broke.
- **They can ask.** The gate and the line carry "Ask for access" (`POST /members/requests`), which records what stood
  in the way and where they were ([`access-requests.ts`](../../_sandbox/sandbox/src/auth/members/access-requests.ts)).
  Whoever runs people and access sees the requests above the roster on Access ▸ People, and the owner sees them counted
  on the sandbox's attention; granting the
  person anything answers theirs, and the asker's own answer says they asked. An organisation's lock and the owner's
  own tier offer no ask: no grant could change them.
- **Checked by walking it.** The demo's daemon holds `?as=<tier>` to the same floors ([`floors.ts`](../../_site/demo/src/floors.ts)),
  and [`demo-access.spec.ts`](../../_tools/e2e/access/demo-access.spec.ts) walks every screen as a maintainer,
  collaborator, viewer and guest, failing on any request the daemon refused and any refusal shown in its words.

## Private conversations

A conversation's words can be sealed to the people its author names ([`seal.ts`](../../_shared/sandbox-contract/src/schemas/seal.ts)). Its work cannot: the diff stays on the board for whoever lands it, and what lands is the team's. Someone who may not read a private conversation sees it the way a shared calendar shows somebody else's private event: whose it is, which lane it stands in, and its diff once there is work to land. They never see its title.

- **The house rule** is the sandbox's (Access ▸ People), and an organisation's policy can fix it (`conversations.mode`). `everyone` is how the sandbox behaved before this existed. `chooses` leaves it to each author. `private` starts every new conversation private. Changing the rule never opens a conversation that is already private: only its author shares one again. Under any rule but `everyone`, each person's home conversation is private to them. The rule and each person's default live on the history volume beside the roster ([`seal-house.ts`](../../_sandbox/sandbox/src/auth/members/seal-house.ts)), out of reach of any workspace write.
- **Who reads one** is decided by one rule for every door ([`seal-scope.ts`](../../_sandbox/sandbox/src/auth/seal-scope.ts)): its readers, someone its author let in for a day, and an opening without asking while it lasts. No tier reads past a seal, the owner and Full access included. A program (a panel, a control token, an agent with no proof of its turn) reads nothing sealed. `visibleTo` in [`fleet-scope.ts`](../../_sandbox/sandbox/src/auth/fleet-scope.ts) means "may read its words" and applies the seal. `listedTo` means "is shown its card" and does not, and the routes that act on work alone (review, land, archive) ask that one ([`agent-lookups.ts`](../../_sandbox/sandbox/src/conversations/agent-lookups.ts)). Every summary leaves the daemon framed for its reader (`framedSummary`), as a sealed card for anyone else.
- **A family shares one seal.** A subagent, a review or test opened on its work, and a fork all carry its words at one remove, so each is born with the root's seal ([`seal-birth.ts`](../../_sandbox/sandbox/src/conversations/seal/seal-birth.ts)), and a change to the root is written onto all of them ([`seal-family.ts`](../../_sandbox/sandbox/src/conversations/seal/seal-family.ts)).
- **Opening one without asking** is the sandbox owner's alone. Full access cannot. It needs a written reason, which its author reads ([`seal-open.ts`](../../_sandbox/sandbox/src/conversations/seal/seal-open.ts)). No passkey: the route takes only a signed-in person, never an agent, a panel or a control token, and the owner's role is the gate. It is read-only for a day. Its author is told at once. The opening stays on the conversation for as long as the conversation is private: no route removes one, and sharing the conversation again is the author's own act. The audit trail keeps every opening for good (`conversation.unseal`). An organisation can ask for a second person with Full access to agree first (`conversations.twoPerson`).
- **A turn reads the fleet as its people** ([`turn-reader.ts`](../../_sandbox/sandbox/src/auth/scope/turn-reader.ts)). Before this, an agent's CLI calls came in with no identity and read every conversation. Now each turn's environment carries an HMAC of its conversation id under a key the daemon holds only in memory (`INTENTIC_TURN_PROOF`, [`workload-stamp.ts`](../../_sandbox/sandbox/src/seams/workload-stamp.ts)). A fleet read counts as that conversation's people only with a valid proof. Without one, the call reads nothing that is a home or private. The doors that act for the turn they are told of believe the name only with its proof too, and refuse one without it (`turnClaimOf`): the `devices` door, the `agents` CLI's children and fleet writes, the `sandboxes`, `wallet`, `secrets`, `needs`, `base`, `extension` and `otp` CLIs (a body naming another conversation is refused the same way; oRPC doors read it through [`proven-turn.ts`](../../_sandbox/sandbox/src/auth/scope/proven-turn.ts)). A shell naming none falls back to the one live turn only where that can only hold it back. A payment no live, proven turn vouches for is never paid unasked, whatever the owner's guardrail for payments allows. 2026-11-24: every turn presents the same agent token, so a bare name let one conversation act as another.
- **The disk.** While anything may be private, or anything still is ([`seal-jail.ts`](../../_sandbox/sandbox/src/conversations/seal/seal-jail.ts)), every turn runs in the sandbox jail with the history volume out of its reach, since a turn that could read `/history` could read every transcript. A shell on the machine beneath the sandbox can still read its files. On a sandbox the owner runs on their own computer, Access ▸ People says so.

## Where it is stored

Profiles and services are on the history volume beside the roster (`identity/access-profiles.json`, `identity/services.json`), and they do not travel with an export bundle. An automation that arrives in another sandbox naming a service that sandbox lacks is skipped with that reason until someone gives it one there.

## Organisations

A bound sandbox's policy may carry profiles of its own and a ceiling ([`organisation.ts`](../../_shared/sandbox-contract/src/schemas/organisation.ts)). The organisation's profiles are listed beside the sandbox's own as read-only, and a local profile cannot take one of their ids. The ceiling (tool shelves switched off, the AI accounts every turn is held to) is one more limit in every turn's chain, the owner's included. Writing profiles and services counts as a change to the Access section, so locking Access locks them too ([`org-locks.ts`](../../_shared/sandbox-contract/src/policy/org-locks.ts)).

## Decisions

- **Posture and access are two things** (2026-10-26). Before this, a role was soft for a watched chat and the only boundary for an unattended one, since a run with no person in its conversation reached every credential and every AI account. The same card meant two things depending on whether anyone was watching, and an automation had no owner to answer for it.
- **A service acts for a person** (2026-10-26). The alternative was a service with authority of its own. Tying it to a steward keeps one rule for all work, makes a leaver's automations stop by construction, and gives spending and audit a person to name.
- **One profile per principal** (2026-10-26), not a union of several: `agents` (off, chat, run, home) has no union that means anything. Sharing one profile between holders is the reuse.
- **Written onto the row** (2026-10-26). Reading a member's profile live at every request was the alternative. Every reader of the roster, the platform's copy of the tier included, would then have had to learn profiles at once, and a profile edit would have moved tiers with nothing telling the platform.
- **Off the workspace** (2026-10-26), unlike areas, which are tracked so their edits show up in review. A profile bounds unattended runs, and a run that could edit the file bounding it would hold nothing; the roster left the workspace on 2026-10-06 for the same reason.
- **The built-in roles stay, as postures** (2026-10-26). The first sketch removed Full access and No accounts. Automations and links already name them, and once the ceiling comes from the chain they are exactly the two postures worth having built in. (2026-11-18: Full access is labelled All accounts, since the Full access tier of a person's access shares the name; its stored id stays `full-access`.)
- **Personas are roles, and a member's access level is a tier** (2026-11-18). "Persona" suggested a personality, and hid that it is the unit a person picks per task: the job a conversation does. Once a role's limits were access, the card was a role in every sense the word has, so it took the name. "Role" then stopped naming a member's access level, which became the tier the docs already called it. What older sandboxes, editors and organisations store or send under the old words is read on purpose: `personas.json` moves to `roles.json` (`roles-store.ts` `movedFrom`) and its kits to `roles/` (`roles-folder-step.ts`), the role routes keep their `/personas` paths, the Roles organisation section keeps the id `personas`, and a chat route asks and answers under both names for a release ([COMPATIBILITY.md](../../COMPATIBILITY.md)).
- **A role's limits are access** (2026-11-18). A card used to carry shelves, connector lists and folders of its own, a second permission system on top of access that a person could lift for one conversation from a card. A refusal then had two possible sources on two screens, one liftable and one not. Those limits moved into access profiles that list the card (`role-access-step.ts` carried every card's into a profile and an area), so every limit is one vocabulary, read in one chain, and a conversation needing more is switched to a role that has it. The link is on the profile rather than the card, for the reason profiles are off the workspace. What a profile cannot say came out of the move as the connections standing that day: a card's connector list meant "these, and nothing of this kind connected later".
- **Access is a state, not an error** (2026-10-26). Before this the editor asked first and drew whatever came back: a
  viewer met red "maintainer access required" notices with a Try again that could never work, a composer that looked
  live, cards saying "Waiting on you" for answers the daemon refused them, hub links that bounced to Overview without a
  word, and a guest's shell polled about two refused reads a second. Gating each surface by hand had already been tried
  (159 places, six treatments, about forty-five phrasings); predicting every refusal from the contract in one place is
  what keeps a new surface from regressing.
- **Managing is not spending** (2026-10-27). Full access (the maintainer tier) used to refuse any list of AI accounts or
  credentials, on the grounds that a person who can open a terminal and reveal secrets would hold a line on a screen
  rather than a boundary. Owners needed people who change every setting, providers included, while their turns run only
  on the accounts picked for them, and the alternative was a member tier that sees almost none of the sandbox. A
  maintainer's row now carries both lists like anyone's and every turn worked for them keeps to them; the terminal and
  revealing a secret still reach past them, which the panel says, so the limit is a rule for people trusted to operate
  the box. A tool ceiling and a profile stay refused on a maintainer.
- **Full access means full, and the parts are grantable one by one** (2026-10-29). Membership used to be the owner's
  alone, on the grounds that a revokable grant must not change who holds grants, and the owner kept secret gates, guards,
  credential delivery, the privacy shield, previews, the agent domain and server codes too. The Access panel offered
  "Full access" to people who could then change neither who gets in nor most of what decides it, and an owner who
  wanted a co-admin had no way to make one. Full access now holds all of it, its own row included; what stays the
  owner's is what is theirs personally. The alternative of a single extra "admin" tier would have kept the
  all-or-nothing the owner asked to be rid of, so the parts are rights a custom access may hold one at a time, and the
  one that hands out access (People & access) is bounded so it cannot be used to mint Full access. Limits set on a
  Full access person are still a rule for people trusted to operate the box, as before: they can now lift them through
  the Access page as well as through a terminal.
- **The sandbox cannot open its own network fence** (2026-10-27). A sandbox's outbound traffic to private networks is
  fenced by `ic` on the host ([`egress.ts`](../../_shared/sandbox-contract/src/schemas/egress.ts)), off by default.
  Tightening it is any maintainer's device op. Loosening it from the editor needs the owner's passkey over the exact
  change: the daemon is inside the boundary the fence draws, so a rule it could relax by itself would hold nothing
  against a turn that owns it. The editor signs the change document, the daemon relays it with the owner keys it holds
  ([`egress/owner-keys.ts`](../../_sandbox/sandbox/src/hosts/egress/owner-keys.ts)), and the machine agent checks the
  signature against the keys it pinned for the sandbox. An owner with no passkey adds one under Access ▸ Sign-in, or
  changes the fence on the machine itself with `ic sandbox egress`.
- **Previews follow the roster** (2026-10-27). With the preview guard on, a pass goes to the owner and to anyone on the roster above a guest, checked when the editor asks for one. A guest reaches its assistants, not the workspace's apps. A pass does not name its holder, so a change that takes someone's previews away replaces the key, and every member's browser fetches a new pass with its next preview. The alternative was netd asking the daemon about each request, which would have put the daemon on the path of every byte a preview loads ([sandbox.md](sandbox.md#the-process)).
- **No separate assistant record** (2026-10-26). An outward assistant is already a listener automation (role, `runAs`, sender rules), and an inward one is a role a profile lists. A third record would have said the same thing twice. Under a guest's own authority the guest's fence still has to hold an assistant's starting folder, so a listed assistant must work in the guest's areas.

- **Words are private, work is shared** (2026-11-04). Hiding a private conversation's diff too was the alternative. Then a private conversation's work could not land, since the person landing it has to read what they apply, and the code would be in the shared repository's branches anyway. A seal therefore covers what a conversation said: title, transcript, prompts, subagents' reports. It does not cover what it changed.
- **The owner is held to a seal too, with one door that leaves a mark** (2026-11-04). Exempting the sandbox's owner was the alternative, since they own the machine. The people who asked for private conversations wanted them private from the owner as well. Pretending nobody could ever open one would have been a promise the machine cannot keep. Opening without asking is the explicit, recorded and told version of what root could do quietly. It is the owner's alone, never Full access's, and never an agent's.

## Key files

- [access-profiles.ts](../../_shared/sandbox-contract/src/schemas/access-profiles.ts): the profile, its tool ceiling, and the roles it holds.
- [services.ts](../../_shared/sandbox-contract/src/schemas/services.ts): the service principal.
- [principal-chain.ts](../../_sandbox/sandbox/src/access/principal-chain.ts): who a conversation acts for, resolved to limits.
- [credential-reach.ts](../../_sandbox/sandbox/src/secrets/credential-reach.ts): credentials and AI accounts within the chain.
- [service-standing.ts](../../_sandbox/sandbox/src/access/service-standing.ts): whether a service may still run.
- [member-reach.ts](../../_shared/sandbox-contract/src/protocol/member-reach.ts): the one check a request meets, asked by the daemon and the editor alike.
