# Organisations

An organisation is a set of people and the sandboxes they run, all held to one policy that the organisation's admins write. It exists for an office of 20 to 200 people who do not write code, with a small IT department: a Polish municipal office is the case it was designed against. Personal sandboxes stay exactly as they are. Nothing here applies to a sandbox unless an admin who owns it has added it to an organisation.

```mermaid
flowchart LR
    admin["Org admin<br/>Settings ▸ Organisation"] -->|"/rpc org.*"| api(["platform api"])
    api --> db[("Postgres<br/>organisation · org_member<br/>sandbox.orgId")]
    daemon["Sandbox daemon<br/>(bound sandbox)"] -->|"POST /sandbox/org-policy<br/>connect token, every 5 min"| api
    daemon --> file["auth root<br/>org-policy.json"]
    daemon -->|"403 org-locked"| caller["owner · member · agent token · panel"]
    editor["Sandbox hub"] -->|"GET /org/policy"| daemon
```

## As built

Phase 1 (2026-10-13) built the model, the console, delivery and section locks. The governance pass of 2026-10-15 added
pinned settings, a member fence for leavers, a fail-closed holder and the ownership guards. The data is
[`schema.prisma`](../../_platform/prisma/schema.prisma) (`Organisation`, `OrgMember`, `Sandbox.orgId`), the routes are
`org.*` in [`api-contract/organisations.ts`](../../_shared/api-contract/src/organisations.ts), the policy is
[`schemas/organisation.ts`](../../_shared/sandbox-contract/src/schemas/organisation.ts), and the daemon's side is
[`org/`](../../_sandbox/sandbox/src/org). What the code does not say is why it is shaped so:

- **Binding is the owner's act, releasing an admin's.** Only an admin who owns a sandbox binds it, since binding
  constrains the owner; only admins release it, since an owner who could unbind alone would make every lock optional.
  A bound sandbox cannot be deleted, nor its owner's account erased, until an admin releases it: a sandbox restored
  from the trash comes back personal, which would be a way out of every lock. Deleting an organisation sets its
  sandboxes back to personal rather than removing them.
- **Admin changes are taken one at a time.** Every admin change, bind, delete and erasure takes row locks (the
  organisation's, then the sandbox's), and a database trigger refuses to delete a bound sandbox's row; without them,
  every race in [`org-concurrency.e2e.test.ts`](../../_platform/api/src/e2e/org-concurrency.e2e.test.ts) failed on its
  first round. A save names the version it was edited from, so one admin cannot silently undo another's. A caller
  outside an organisation gets the same `NOT_FOUND` as for one that does not exist, so an id reveals nothing.
- **Locks are listed route by route** in [`org-locks.ts`](../../_shared/sandbox-contract/src/policy/org-locks.ts), not
  by contract group: a group mixes the changes a lock is meant to stop with operations it should leave alone (probing a
  connection, leaving a sandbox). The cost is that a route added later stays open until someone lists it, and that
  omission shows in the file's diff. `POST /system/access/disable` is refused on every bound sandbox, since deleting an
  account calls it and on a bound one it would lock a whole department out. A mode a platform does not recognise reads
  as `locked`, so a newer platform's stricter setting is never read as open.
- **Hidden controls what people see, not what the sandbox uses**: the agent still uses the secrets of a hidden Secrets
  section.
- **A pin holds what the daemon reads, not a page.** People can still change a pinned setting, stricter but never
  looser. Applying a preset item never loosens anything and applying it twice changes nothing, which is what makes
  reading through it safe. A daemon skips a group it does not know and reports it `unenforced` rather than refusing the
  whole policy. A save that would undo a pin is refused (`org-pinned`) rather than stored pinned and left on the page as
  a value that did not stick, and since pinned values are written into the files, releasing a pin leaves the stricter
  value in place.
- **Delivery fails closed.** The policy has a route of its own rather than riding the announce answer, which repeats
  only every hour and is shared by every daemon release, so a lock reaches every sandbox within five minutes. Only
  `{ policy: null }` unbinds: a refusal, an unreadable answer or an unreachable platform keeps what is held, so cutting
  a bound sandbox off from the platform never loosens it. With no held file the daemon cannot tell a bound sandbox from
  a personal one, so a change to a lockable route before the platform's first answer since boot waits up to five
  seconds for it, a wait a personal sandbox pays once per boot.
- **The roster stays the daemon's.** The organisation narrows it at every read, so a person it does not admit is
  refused on their next request, and a row written into `members.json` by hand is no way back in. The platform's
  invite routes refuse a sandbox whose organisation holds Access, or the platform's copy of the roster would drift from
  the daemon's frozen one.
- **The hub reads the policy from the daemon, not the platform**, so it draws what the daemon will actually refuse. A
  locked section sits in a disabled `<fieldset>`
  ([`OrgHeldSection.vue`](../../_editor/web/src/features/organisations/OrgHeldSection.vue)), which disables every
  control in it at once without each page having to know about organisations.

> 2026-10-15: phase 1 replaced a held policy only with a newer version. A held file edited to a huge version with empty sections then outlived every later answer, and a platform restored from a backup could never govern its sandboxes again. The platform is now authoritative instead: its answer replaces the held policy whenever the two differ, a lower version included.

### What the protection does not cover

Agents run as root in the sandbox container today: the unprivileged agent domain is refused until it is finished ([`agent-domain-rollout.ts`](../../_sandbox/sandbox/src/workload/domain/agent-domain-rollout.ts)). Anything stored in the container, the auth root included, is therefore within reach of an agent's shell and of anyone with a terminal there. What holds against that:

- The policy in force is in the daemon's memory. Editing or deleting `org-policy.json`, `privacy-shield.json`, `settings.json` or `members.json` changes nothing the running daemon enforces, and pinned values are written back. The owner's `guardrails.json` is held the same way: the daemon keeps answering from what it read at start and wrote since, and writes that back over a changed file.
- A restart is where the file matters. A broken file holds every section read-only. A deleted file waits for the platform's first answer. An edited one is replaced by the platform's next answer. The platform records each of these as a policy reset, except an edit that keeps the version number.

What does not hold:

- The platform guards are row locks and a trigger in the platform's database. Someone with direct database access can still clear `orgId` and then delete the row.
- Erasing an account is two steps: Better Auth's `beforeDelete` runs the erase in one transaction, then deletes the account row. If the same person creates and binds a new sandbox between the two, the row delete is refused by the trigger after the erase has committed. The account is then left without its other sandboxes until an admin releases the new one and the deletion is retried.

- Root can replace the daemon itself, kill it and run something else, or block the platform and then delete the held file and restart. A sandbox that cannot reach the platform after such a restart runs unbound until it can. Nothing inside a container protects against its own root; that needs the agent domain, or a host-side copy of the binding (for example `ic` carrying it into the container environment).
- An extension's CLI that reads `settings.json` itself (the IMAP and Microsoft 365 senders today) reads whatever is on disk between an edit and the write-back. The window is the file watcher's latency, not zero.
- Hiding a section refuses the reveal routes, but other reads still answer. That is deliberate: other parts of the editor depend on those reads.
- The member fence reaches the roster, not the owner. An owner who leaves keeps the daemon's ownership (it is fixed at the first sign-in, `owner.json`), and can still change every part of the sandbox the policy leaves open. Their account and the sandbox cannot be deleted until an admin releases it, which keeps the department's work in place, but handing the sandbox to a colleague has no route yet.
- Removing a person from an organisation without `membersOnly` removes their platform grants only. The daemon's roster keeps them until someone in the sandbox removes them, and with Access locked nobody inside can.

## Later phases

Phases 4 to 6 are not built: each says what it would add.

### Phase 2: what is left of hardening

Pinned settings, read-time enforcement with write-back and drift records, the member fence and the fail-closed holder are built (above). What remains:

- Per-key pins beyond the public-office preset (for example the agent execution domain, once the agent domain ships).
- Marking pinned controls on the settings pages, so a person sees the hold before a save is refused.
- A host-side copy of the binding, so a container restarted without its held file and without the platform still starts bound.

> 2026-10-15: signing the policy with the platform's identity key was planned here and is not built. The policy already arrives over the authenticated channel to the platform. At rest, a signature only stops a held file being forged, and anyone who can forge it can also delete it, which loosens it just as much. The signature would protect nothing until the agent domain takes the auth root out of an agent's reach. Detection on the platform (`orgPolicyResetAt`) and the authoritative refresh were built instead.

### Phase 3: central access profiles and ceiling

Central access profiles and the ceiling are built (2026-10-26). Admins edit them in the organisation console. They travel with the policy over its existing delivery channel. The daemon lists organisation profiles read-only beside local profiles. A local profile cannot take an organisation profile's id. The ceiling is one more limit in every turn's chain, including the owner's.

(2026-12-22) The policy can also carry rules for phones (`phoneRules`). Every phone paired with a bound sandbox holds them beside its own, nobody in the sandbox changes or lifts one, and an edit reaches connected phones as the daemon takes the new policy ([phone-rules.md](phone-rules.md)).

Central role cards and kits remain a later phase. They would carry the organisation's prompts, skills and assistant templates, rather than the access a person or service holds.

### Phase 4: provisioning

- Bulk invite: paste or upload a CSV of addresses with a department and a role. The platform creates the `OrgMember` rows and sends one email each.
- From organisation member to sandbox access: an admin sets a department's default sandbox, tier and area. The platform sends the grant to the daemon through a new admin-signed route, so a locked Access section has a managed way in. `SandboxMember` and the daemon's roster stay the enforced copies.
- Ownership handover: an admin hands a bound sandbox to another member when its owner leaves. The daemon's owner is fixed at first sign-in, so this needs a daemon route that takes a platform-signed handover for a bound sandbox, and a decision about how far the platform may then reassign a machine it does not run.
- Sessions on removal: a removed member's daemon session is refused by the roster check, but it stays valid for its 30 days and works again if they are re-added. Revoking it outright needs per-session revocation, which the daemon does not have.
- Sandbox creation for the organisation: `sandboxes` / `fleet.provision` take an `orgId`, so IT can create one sandbox per clerk, already bound, without creating them one by one.
- Identity: `Organisation` gets an optional identity-provider binding (OIDC issuer, allowed email domains). SSO is decided separately; the model leaves room for it.

### Phase 5: usage attribution and budgets

- The spend ledger ([`providers/usage.ts`](../../_shared/sandbox-contract/src/schemas/providers/usage.ts)) gains the member email and department on each turn. The daemon already knows who started a turn.
- A bound daemon reports daily per-member totals over the connect token. The organisation console shows them by member, department and sandbox.
- Budgets per member and per department, delivered in the policy and enforced at turn admission. A turn over budget is refused before it starts, with a message naming the budget. `maxSpendUsd` on loops stays as it is.

### Phase 6: update control

Policy fields `updates: { channel, freeze, rolloutPercent }`, which the daemon's update policy ([`update-policy.ts`](../../_sandbox/sandbox/src/system/updates/update-policy.ts)) would read before its own switch, with the platform answering `ic` with the pinned image for a frozen organisation. A staged rollout would start with an organisation's pilot sandboxes, chosen by a tag.

## Decisions taken without the owner

These were decided while building and are open to revision:

- **Organisations exist on the hosted platform and on a self-hosted one alike, but only operators can start them by default** (`ORGS_CREATION=operators`). The feature is in the product, but it does not appear on app.intentic.dev for everyone until pricing is decided. A self-hosted office sets `anyone` or lists its IT staff in `ADMIN_EMAILS`. Pricing and plan limits are not modelled.
- **The organisation does not own the sandbox.** Ownership and the connect token stay with a person. An organisation controlling the machine is a larger change, possibly with phase 4's creation-for-the-organisation. Since 2026-10-15 deletion does not stay with the person while the sandbox is bound: deleting it, or erasing the account that owns it, waits for an admin to release it.
- **Pins are whole preset groups, not single settings.** An admin chooses "outgoing messages wait for approval", not twenty action keys. Per-key pins can follow when a buyer needs one.
- **The member fence sends digests, not addresses.** Every bound sandbox gets the whole organisation's member list, so it is sent salted and hashed. A digest of a known address can still be confirmed by anyone who holds the list, so this hides the list, not whether a given person is in it.
- **Locks are per section, not per member tier.** A section an organisation hides is hidden from everyone in the sandbox, the owner included. Organisation admins manage it from the console, not from inside the sandbox.

## Migration

The migrations only add things. Existing sandboxes have `orgId` null, and their daemons are answered `{ policy: null }`, so nothing changes for them. A daemon older than phase 1 never asks for a policy, and the platform holds it to nothing. Before binding a sandbox, check that its daemon reports holding the policy. A platform older than phase 1 answers the daemon's fetch with 404, which the daemon reads as "keep what is held", so a personal sandbox stays personal.

`preset` and `membersOnly` are optional, and the platform leaves them out of a policy that uses neither, so such a policy reads and travels exactly as before. A phase 1 daemon drops both fields when it parses the answer: it enforces the section locks and none of the pins or the member fence. The console cannot tell such a daemon apart yet, so update a sandbox before relying on pins there. A held `org-policy.json` from phase 1 reads unchanged.
