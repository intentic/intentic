# Account-level routing

One person is in several sandboxes: their own, and others where they were given a tier. Account-level routing lets one of those sandboxes send something to another without the person carrying it by hand. The platform says where the other sandbox is and signs a short pass saying who is asking. What travels goes straight from one daemon to the other, so the platform never holds it.

```mermaid
flowchart LR
    subgraph A["Sending sandbox"]
      cli["contacts report · projects claim"] --> outbox(["outbox<br/>retried for a week"])
    end
    platform(["Platform<br/>directory + notary"])
    subgraph B["Receiving sandbox"]
      door["/account/report<br/>checks the pass"] -->|"fires door"| inbox(["issues inbox<br/>the issues extension"])
    end
    outbox -->|"connect token:<br/>who claims this project?"| platform
    platform -->|"address + signed pass"| outbox
    outbox -->|"HTTPS, the pass in a header"| door
```

A report is keyed on the sending sandbox's owner and the project's claim. Everything else (a drop, a read, a task) is keyed on the person a conversation acts for, by one rule:

> An agent acting for a person may move things between sandboxes only where that person could do it by hand, with their own access in each.

The outbox, the pairings and the inbox are on the history volume, out of the agents' reach.

**Messages first (2026-11-27).** Where both sandboxes speak `s2s/1` (the target answers `GET /s2s/identity`), a report and a drop travel as messages between contacts: the platform still says which sandbox claims a project and where it is, and introduces the two once for reports, and nothing after. A person's route pairing becomes their own person-scoped contact by itself, and a new one is made as a contact. What this page describes stays for a sandbox from before, and its doors keep answering one: the pass-admitted `/account/*` doors are kept only for daemons that do not speak `s2s/1` (2026-11-27). Since 2026-12-19 an agent reaches all of it through one command, `contacts` (`send`, `task`, `report`, `forward`; [links.md](links.md)), the older names running it.

The daemon's side is [`account-routing/`](../../_sandbox/sandbox/src/account-routing) (the outbox, the pass-admitted doors and the checks they share in [`admit-route.ts`](../../_sandbox/sandbox/src/account-routing/admit-route.ts), the pairings, drops, reads and redirects) and, for a task handed on as a person, [`person-tasks.ts`](../../_sandbox/sandbox/src/links/person-tasks.ts). The platform's directory and route are [`projects/`](../../_platform/api/src/projects), the pass and its scopes [`sandbox-pass.ts`](../../_shared/sandbox-contract/src/protocol/doors/sandbox-pass.ts), and shared run-outs [`pool-signals.ts`](../../_sandbox/sandbox/src/agent/providers/accounts/pool-signals.ts) with the platform's [`pool-signals.routes.ts`](../../_platform/api/src/pool-signals/pool-signals.routes.ts).

## Decisions

- **A directory and a notary, never a mailbox** (2026-11-17). Report content (stacks, paths, what an agent saw) goes daemon to daemon and never rests on the platform.
- **Claims are the owner's** (2026-11-17). A daemon proposes a claim on a card and never makes one, since a claim decides where the owner's other sandboxes send what they see.
- **Crossing an organisation is allowed and labelled** (2026-11-24). Refusing it was the alternative; the owner chose to see it instead.
- **Routed as the person, not the owner** (2026-11-24). Keyed on the sending sandbox's owner, a member's conversation in a shared sandbox spent the owner's reach into sandboxes the member is not in. A person who is in two sandboxes of different owners could not route between them at all.
- **Pass plus pairing** (2026-11-24). A pass naming a person would otherwise let the platform's signature alone read, drop into or act in any sandbox as its people, including owners who sign in with Google. Two alternatives were rejected:
  - Admitting only people the sandbox already accepts the platform's word for (email sign-in) would leave most owners out.
  - Accepting the wider trust would break the trust model.
- **Run-outs stay inside one owner, under a key per owner** (2026-11-24). Every row belongs to the reporting sandbox's owner, unique per owner, fingerprint and pool, and a read answers only the caller's owner's rows. The first version keyed rows by fingerprint alone, a plain sha256 shared by every owner, and answered anyone naming one. That let the platform link the Intentic accounts whose sandboxes held one provider seat, and a hash over a Google email could be confirmed by guessing the address. Two alternatives were rejected:
  - Keying the HMAC with the owner email the daemon is bound to. The address is guessable, so the email hash stays confirmable. It is also not one value across the owner's sandboxes: an unbound sandbox has none, and a changed address splits them.
  - Reading across owners, so a member's own seat in the owner's sandbox and in the member's would hear each other. Each side now learns a run-out at its own next refusal, as before.
- **An unproven send names nobody** (2026-11-24). Reading a send with no proven conversation as the owner's was the alternative; it would let a maintainer's shell or a background job route as the owner, so such a send can only report, unnamed.
- **A task as a person is the person's conversation, drawn as a program's words** (2026-11-24). Its owner is the person and its speaker is the asking sandbox, the one door where an owner does not come from the speaker ([`turn-starter.ts`](../../_sandbox/sandbox/src/seams/turn-starter.ts)). Two alternatives were rejected. A person speaker would read an agent's words as the person typing. No owner would leave it nobody's, outside the person's reach and accounts. It is followed on the links' own follower rather than a second one, so restarts, hops and the roster behave the same.
- **A drop's files are read by the command, not the daemon** (2026-11-24). The daemon reading paths an agent names would let a turn send the daemon's own state (the history volume, the auth root) to another sandbox; the command reads only what the agent itself can.
- **A misdirected message goes on by the person's press, never by the agent** (2026-11-25). Two alternatives were rejected:
  - Forwarding it on the agent's word, as a task routed as the person (`delegate(to)`). It would arrive over there as an agent's words and stay a child of the wrong conversation, with its report coming back here. Making it arrive as the person's words instead would let any agent, a misled one included, speak as them in every sandbox they are in.
  - Prefilling the composer over there and leaving the send to a second press. The card already shows the words verbatim, so a second press adds nothing. The owner chose one press.
- **Redirect capability.** Turn guidance names `contacts forward` (once `agents redirect`, still an alias), which prepares a card for the person to send their original message on to another of their sandboxes, as them.
- **No `operate` over a person route.** Operating a sandbox is a link's term, set by that sandbox's owner, so neither a person route nor the contact a pairing becomes carries it.
- **Fleet keeps its own token** (2026-11-24). Moving the `fleet` card to a grant checked with the connect token would let anyone holding that token and the grantor's address make and remove sandboxes, against the deliberate split between the two credentials ([capabilities.md](capabilities.md#credentials)).

- **Reports and drops ride on messages where both sides speak `s2s/1`** (2026-11-27). The platform introduces two of an owner's sandboxes once, for reports, and drops need the person's own contact, which pairing makes. A drop from a sandbox from before is filed as a message in a thread that names its sender, keyless, rather than as a contact row, which pins a key that sender does not have; keeping the Received card beside the Messages tab was the alternative, and the tab is the one place a sandbox's people read what other sandboxes sent.
