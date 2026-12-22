# The platform

The hosted account service: sign-in with Google or a code mailed to any address, the registry that tells a browser where each sandbox is, and the lifecycle and billing of the sandboxes intentic hosts.

```mermaid
flowchart LR
    browser["Editor in the browser"] -->|"/api/auth · /rpc"| api(["platform api"])
    machine["Machine running<br/>the setup command"] -->|"/setup/claim"| api
    daemon["Sandbox daemon"] -->|"/sandbox/announce · /sandbox/adopt<br/>connect token"| api
    host["ic sandbox fix<br/>on the owner's machine"] -->|"/host-report"| api
    api --> db["Postgres<br/>_platform/prisma"]
    api -->|"power · volumes"| fly["Fly Machines API"]
    api --> stripe["Stripe<br/>hosted plan"]
    api -->|"signs grants for"| ingress["Ingress"]
    visitor["A link's visitor"] -->|"SHARE_ORIGIN: /s/… · /v1/shares/…"| api
    api -->|"ciphertext"| store["Share store<br/>directory or R2"]
```

The api is [`_platform/api`](../../_platform/api): its oRPC router ([`router.ts`](../../_platform/api/src/router.ts)) serves the editor, and the plain HTTP routes the machines call (the setup claim, the announce, the host report, the ingress's reachability lookup) are declared in api-contract's ingress table (`PLATFORM_INGRESS`), so the platform and the daemon both reach them by name. (2026-10-05) Each side used to spell those routes by hand, and the boot report's handler dropped the two fields the editor's unreachable and missing-environment notices wait on. The schema is [`schema.prisma`](../../_platform/prisma/schema.prisma), and the public edge a sandbox tunnels to is [`_platform/ingress`](../../_platform/ingress) ([topology.md](topology.md)).

## How a sandbox joins

1. The owner names a sandbox in the editor. The platform writes a `Sandbox` row and mints a setup code ([`setup-code.ts`](../../_platform/api/src/sandbox/setup-code.ts)) valid for thirty minutes.
2. The setup command on the owner's machine redeems it at `/setup/claim` for the connect token, the reachability grant and the ingress address, then starts the container. A claim may name the machine making it (`host`, `os`); the first that does is kept, and the same code claimed by a different machine is refused while it lives, so one command pasted into PowerShell and into WSL cannot start two copies. The same machine running it again is let through, and so is another machine once the first copy has reported its removal.
3. The daemon announces its URL and liveness with the connect token, and opens its tunnel to the ingress. It announces again every hour while it runs, so `lastSeenAt` says when it last ran rather than when it registered, and each announce names which copy of the sandbox it is (an instance id minted once per container start, the machine's name, its side) and, once a turn a person started there has finished without failing, when the first one did, announcing at once when it records that.
4. The editor lists the owner's sandboxes and talks to each daemon directly. The platform is never on that path.

(2026-10-05) A setup code used to be claimable by any number of machines for its thirty minutes, and the daemon went silent once registered. Two containers on one token were then indistinguishable from one, the last announce winning, and a sandbox stopped a month ago read as one up for a month. The platform keeps the last two distinct copies that announced (`seenInstances`), and when their running stretches overlap by ten minutes or more it records since when (`duplicateSince`); the owner's summary names both copies (`duplicateCopies`) until one of them has been silent an hour ([`announce-copies.ts`](../../_platform/api/src/sandbox/announce/announce-copies.ts)). It is the registry's half of one copy per sandbox; netd standing down after repeated displacement is the tunnel's.

(2026-11-11) Knowing there are two copies did not say which should run: a stale copy left on the machine a sandbox moved away from could hold the address while the real one was refused, and its machine's keeper restarted it each time it was stopped. The row now names one active host (`activeHost`, `activeEpoch`): the first copy that announces with a host label holds it, and only an announce carrying a takeover newer than it moves it, the marker `ic` writes into the container's history on a move or `ic sandbox claim` ([`active-host.ts`](../../_platform/api/src/sandbox/active/active-host.ts)). Every announce is answered with whether its copy is the active one; one that is not restarts on standby, with no tunnel and no scheduled work, and `ic sandbox fix` holds it stopped.

When the editor cannot reach a sandbox on the owner's own machine, the machine says why. `ic sandbox fix` checks it (Docker, WSL, disk, container, daemon, tunnel), repairs what it can, and posts what it found to `/host-report` under the sandbox's report key: HMAC-SHA256 over a fixed label keyed with the connect token, which `ic` derives from the container's env. A run started from the editor's recovery panel carries a thirty-minute fix code instead, redeemed at `/host-report/claim` for that key. The platform keeps the newest report of each reporter on the sandbox's row (the machine, its OS and the environment on it, three at most) and shows the newest of them on the owner's sandbox list, with the others beside it (`hostReporters`), so a browser on another device can say what the machine is doing. It never calls the machine; the machine only reports ([`host-report.ts`](../../_platform/api/src/sandbox/host-report.ts)). (2026-10-05) It kept one report, so a PC whose Windows agent and WSL agent both report had each overwrite the other's. Waking a sandbox asleep on the owner's machine goes the same way round: `sandbox.wake` leaves a request, and the machine's keeper collects it at `/host-report/wakes`. (2026-10-19) That ask may be held, up to 25 seconds, until a request arrives, and the replica that took the browser's wake tells the one holding the ask through Postgres `NOTIFY` ([`wake-signals.ts`](../../_platform/api/src/sandbox/local-wake/wake-signals.ts)), so a wake no longer waits out the 15 seconds between two asks.

## Listed on another platform

(2026-12-14) A sandbox has one home platform: the one whose connect token it holds. That platform signed its edge grant,
gave it its id and address, and is the only one whose word it takes for email sign-in. A sandbox may also be listed on
other platforms, so their editors list it for its people and their directories find it. Two cases need this: a sandbox
that develops the platform against a local one and is still opened from app.intentic.dev, and a self-hosted platform's
sandbox that intentic.dev's directory should find.

A listing platform gets a registry row and a directory card, and nothing else:

1. The owner attaches the sandbox there by its address (`sandbox.attach`), as any sandbox behind a domain of its own is
   attached. That alone makes it open from that platform's editor. The daemon still checks every sign-in itself, so its
   `WEB_ORIGIN` must name that editor's origin. The first origin listed is also where its links open.
2. That editor asks the daemon for a consent (`POST /s2s/me/listing/platforms`): a statement signed with the sandbox's
   s2s key, for this platform's api origin and for the asking person's own account, valid for ten minutes
   ([`s2s-listing.ts`](../../_shared/sandbox-contract/src/schemas/s2s-listing.ts),
   [`listing-statement.ts`](../../_shared/sandbox-contract/src/protocol/s2s/listing-statement.ts)). The daemon adds the
   platform to the ones it is listed on.
3. The editor hands the consent and the identity document to its platform (`sandbox.pinIdentity`). The platform pins the
   row to that key, and refuses when it is the sandbox's home or the document's host is not the row's address.
4. While the sandbox is listed, its daemon announces its card to every platform it is listed on, as it does to its home,
   with no connect token (`/directory/listed/announce`). The card and the document are the whole credential, held to the
   pinned key (or the one the document's `prev` says it rotated from) and to the row's address. Turning the listing off,
   or removing the platform on the daemon, sends a signed withdrawal (`/directory/listed/withdraw`).

The sandbox takes nothing from a listing platform: no grant, no identity key, no owner ticket. That platform cannot
wake it, hold its shares, route reports to it or sign anyone in to it. A person whose account signs in only by email
code reaches it from there with a passkey made on that editor, or not at all.

- **One home, not two** (2026-12-14). Announcing to both platforms as equals was rejected. Two homes mean two ids and two
  addresses for one sandbox, and two platforms whose word signs people in, which widens who can sign in as its owner.
  Every route keyed on the connect token (shares, claims, host reports, wake) would also have to choose a platform.
- **A key, not a second token** (2026-12-14). Having the listing platform mint its own connect token and handing it to the
  daemon was rejected. The daemon would hold a second platform's secret, and the s2s id would still not match the row,
  since a sandbox's id comes from its home's token. The signed card already proves who is speaking, and compatibility
  reports already ride on the identity document the same way.
- **The owner's row is the accountability** (2026-12-14). Taking a card from any sandbox that serves one at its address
  was rejected: nobody would answer for a listing, and the platform would have to fetch from sandboxes, which it never
  does. The consent names the account, so nobody else can pin a sandbox's identity to their own row. A newer consent
  for the same key moves the pin, since only that key's holder can sign one.

## When the platform forgets

A registry can lose rows without anyone deleting a sandbox: a restore from an older backup, an api pointed at the wrong
database, a port on a developer's machine answered by another Postgres. Everything downstream acts on the difference
between forgotten and deleted, so the platform keeps the difference explicit ([`recovery.ts`](../../_platform/api/src/sandbox/recovery.ts)):

- **Deleted is recorded, never inferred.** A trigger on `sandbox` writes a `SandboxTombstone` for the tunnel id of every
  deleted row and every rotated token, cascades included. The edge refuses a tunnel only for a recorded id
  (`/api/reachability` answers 404 for those alone, 200 with `known: false` for an id it has no record of), a daemon is
  told 410 rather than 404, and a recorded id is never adopted.
- **Which database this is.** The migration that made `platform_identity` minted one random id for its database, served
  at `GET /api/identity` and on every accepted announce. A deployment that sets `DATABASE_EXPECTED_IDENTITY` refuses to
  start on any other, before its reapers could read a foreign database as a fleet of orphans, and a running api exits
  when the identity under it changes. `pnpm db:up` checks that `DATABASE_URL` reaches the compose service's own
  Postgres before it migrates.
- **The sandbox keeps asking.** A daemon whose registration is refused or unanswered retries for as long as it runs,
  every few seconds at first and every five minutes after; only a 410 ends it. Registered, it announces again every
  hour, and a heartbeat answered 404 puts it back to asking.
- **The editor remembers.** Each device keeps, per account, where every listed sandbox answers (names and addresses,
  never a token). With the platform down it opens them directly, since a daemon checks a Google sign-in itself. A
  person who signs in by email gets in then only on a live daemon session or a passkey, because the assertion comes
  from the platform. With the platform answering an empty list the editor offers the sandboxes back instead of
  onboarding ([`recovery`](../../_editor/web/src/features/sandbox/recovery)).
- **Adoption puts a row back.** The owner presses Reconnect: the editor asks `sandbox.adoptionTicket` for a ten-minute
  ticket naming the sandbox and the account, hands it to the daemon (`POST /platform/relink`, owner-only), and the
  daemon presents it at `POST /sandbox/adopt` with its connect token and the grant this platform signed for it. The
  platform makes the row again only for an id it has no record of, at the address the token derives, for the owner the
  daemon bound. A hosted sandbox comes back as a row without its machine record; giving it a machine again adopts the
  app and the disk the provider still holds (below).
- **Destroyed only on a record.** The daily reapers act on a deletion record and on nothing less
  ([`hosted.ts`](../../_platform/api/src/sandbox/hosted/hosted.ts) `reapHostedOrphans`,
  [`cloudflare.ts`](../../_platform/api/src/sandbox/cloudflare.ts) `reapOrphanDnsRecords`). A Fly app no row names is
  destroyed only when its sandbox's tunnel id is tombstoned, when every machine in it is warm stock this platform built
  and nobody claimed, or when the app is completely hollow with no machines and no volumes (2026-10-24); an app a
  `HostedCleanup` row names is the cleanup sweep's. Any other unknown app is `forgotten`: left standing, and named in
  the hosted health log and the daily admin digest for an operator to decide. A DNS record keyed to a sandbox goes the
  same way. Each pass destroys the oldest of what it may, up to a cap, and leaves the rest for the next; a pass whose
  share of the fleet looks like a wrong database destroys nothing.
- **A lost machine is not a lost disk.** When Fly loses a machine, the row goes (`forgetHostedMachine`) and the app and
  its volume stay. The sandbox's next provision or restart computes the same app name and adopts it: it re-configures a
  machine this platform stamped there, or makes one on the newest volume, and never touches an app holding a machine
  another deployment stamped. The health sweep drops a row whose app or machine Fly answers 404 for, on that 404 alone
  ([`hosted-health.ts`](../../_platform/api/src/sandbox/hosted/hosted-health.ts)).

(2026-10-02) Absence used to mean deletion everywhere: the edge revoked on a missing row, the editor onboarded on an
empty list, and the daemon stopped registering after ten minutes. On the night that made this, a developer's platform
read a sandbox's empty database through a mirrored port, and every one of those turned an intact registry into what
looked like a wiped one.

(2026-10-05) The reapers were the exception left over: an app with no machine row was destroyed for its emptiness, a
DNS record for its missing row, and a pass with more to do than its cap refused to do any of it. So a platform restored
from an older backup would have destroyed the disks of every hosted sandbox made since, a machine Fly lost took its
volume with it at the next daily pass, and a backlog after an outage never cleared.

(2026-10-24) Hollow apps holding neither machines nor volumes (such as from warm pool builds interrupted before volume
or machine creation) were re-admitted to orphan collection without needing a tombstone record, while empty apps that still
hold a volume remain protected as forgotten.

## Hosted sandboxes

Hosted sleep has a durable clock outside the machine (2026-10-18): before idle-stop, the daemon saves its earliest
automation, scheduled message, held countdown or approved action through `POST /sandbox/wake-alarm`. The platform
stores it on `Sandbox` and sweeps every 15 seconds with a two-minute boot lead
([`hosted-wake-alarm.ts`](../../_platform/api/src/sandbox/hosted/wake/hosted-wake-alarm.ts)). An unchanged-deadline
claim and the sweep's advisory lock prevent duplicate attempts across replicas. A started machine has ten minutes to
boot and retract its alarm; a failed start backs off up to half an hour; a suspension, spent hours, a gone machine or a
day overdue drops it, leaving the work to the scheduler's catch-up. Every alarm wake uses the browser's standing,
budget, Fly and metering path, but it is not a person: the free lane's idle collection measures from `personSeenAt`,
which only a browser's wake and the daemon's own `personAt` move. A boot the alarm made sleeps again five quiet minutes
after its work ends, so an hourly chore costs minutes, not the whole idle window. Sleeping through a distant promise
until the next browser visit was rejected; only the daemon's existing schedulers deliver the work, so waking twice does
not create two deliveries.

A request can wake a sleeping hosted machine too (2026-11-27). A hosted machine does not stay awake for its webhook and
listener automations, since every tier is metered by awake hours, and the edge holds and replays nothing, so before this
a webhook or a Slack or Telegram event that arrived while it slept was lost. Now every sleep saves its wake doors with
the alarm: each enabled webhook automation's fire URL, and each extension public route declaring `wakes: true` while an
automation listens on that extension's provider, as a path prefix and the SHA-256 of the secret its requests carry (the
fire token, or the wake secret in the `?wake=` of the URL `api.sleep.wakeUrl` hands out). The platform keeps only the
digests (`Sandbox.wakeDoors`), and the boot's retraction clears them. When a plain request reaches a hosted sandbox
holding no tunnel, the edge asks `POST /api/ingress/wake` with the path and the digests of every query value and bearer
it carries; a door that matches starts the machine through the alarm's own path, unawaited
([`hosted-request-wake.ts`](../../_platform/api/src/sandbox/hosted/wake/hosted-request-wake.ts)), and the sender is
answered 503 with `Retry-After: 60`. That wake is not a person: `personSeenAt` stays, and the boot sleeps again five
quiet minutes after its work, like the alarm's. One start while one boots and 48 a UTC day bound a leaked door. Only a
sender that retries is heard: Slack and Telegram retry, while a GitHub webhook that arrives while the machine sleeps is
lost unless somebody redelivers it. Holding the sender's request open through the boot was rejected: it would tie a
socket on the edge and a Fly start to any stranger's request.

A Discord mention can wake one too, and only for a connection whose owner opted in (2026-11-27). Discord delivers a
message to a bot only down a live gateway connection, with no HTTP push, so the only way to hear one while the machine
sleeps is for the platform to hold that connection. That is the one exception to credentials staying in the sandbox: a
card declaring `sleepWatch` offers a switch, on hosted sandboxes alone and off by default, and as the machine goes to
sleep the daemon hands over the bot token of each connection with it on and a Discord automation on (`POST
/sandbox/sleep-watch`, at most four, and four an account). The platform stores it encrypted under `SECRETS_KEY`
([`crypto.ts`](../../_platform/api/src/crypto.ts), the mechanism the connect token already uses) in `SleepWatch`
([`sleep-watch.ts`](../../_platform/api/src/sandbox/hosted/sleep-watch/sleep-watch.ts)). One replica, under the
exclusive-job lock held for as long as it runs, connects each bot twenty seconds after the hand-over, so the sandbox's
own gateway is gone first, with GUILDS, GUILD_MESSAGES and DIRECT_MESSAGES and never the privileged MESSAGE_CONTENT
([`discord-watch.ts`](../../_platform/api/src/sandbox/hosted/sleep-watch/discord-watch.ts), plain WebSocket, resume and
backoff, 256 connections at most). A mention, a reply to the bot, a direct message or a message in a thread the bot
owns is noted as its channel, message and server ids in `SleepHeard`, never its words, and starts the machine through
the request wake's claim, so the alarm's own path, one start while one boots and the day's 48
([`sleep-watch-worker.ts`](../../_platform/api/src/sandbox/hosted/sleep-watch/sleep-watch-worker.ts)). The connection
stays while the machine boots, noting what else arrives. The token is deleted at the waking daemon's first word (its
announce, its alarm, its ask for what was heard), with the sandbox, when Discord refuses it, when a start is refused for
standing or hours, and a boot's time after a start nobody answered; turning the switch off is done awake, after the
boot already deleted it, and the next sleep hands over only what is still consented. The Discord gateway asks once
what was heard (`POST /sandbox/sleep-watch/heard`, through `api.sleep.heard()`), which hands the notes over and forgets
them, fetches each message and answers it as if it had just arrived. Notes nobody asked for are kept a week. Rejected:
holding the token without the owner's word, which would make the platform a holder of every hosted bot, and keeping the
machine awake for its gateway, which would spend a month's hours in days.

[`hosted.ts`](../../_platform/api/src/sandbox/hosted/hosted.ts) gives each hosted sandbox its own Fly app, machine and volume, booting the same public sandbox image every other lane runs, in a region chosen by where the owner is. The platform starts and stops machines (they stop when idle; a wake also re-applies the config of a machine whose tunnel grant or edge address is missing or stale), resizes and moves them, keeps a pool of warm machines, and meters awake time ([`hosted-usage.ts`](../../_platform/api/src/sandbox/hosted/hosted-usage.ts)): every awake minute is charged either to the account's free hours, one allowance a month shared by every machine the account has that is not on a paid plan, or to one machine's own month while its paid plan is paid for. A sandbox on its owner's own computer is never metered. The tier ladder is in [`hosted-tiers.ts`](../../_tools/constants/src/hosted-tiers.ts).

Every cloud sandbox has a plan: Free, or a paid tier of the ladder ([`plan-change.ts`](../../_platform/api/src/sandbox/hosted/plan/plan-change.ts) decides every change, [`plan-ledger.ts`](../../_platform/api/src/sandbox/hosted/plan/plan-ledger.ts) writes it). The machine row is the ledger: `paid` says its plan is paid for, `planTo`/`planAt` a change waiting. All of an account's paid sandboxes ride one Stripe subscription, a quantity per paid tier, and that quantity always says what the next invoice bills. An upgrade is immediate: the quantity rises with Stripe's proration, and the machine is resized in the background ([`hosted-plan-changes.ts`](../../_platform/api/src/sandbox/hosted/plan/hosted-plan-changes.ts)). A downgrade waits for the renewal date: the quantity falls with no proration, the sandbox keeps its paid size until then, and a job applies the change once the date passes and the machine sleeps (or six hours after, awake). When nothing paid would be left, the subscription is set to end at renewal instead. A first purchase is a Stripe checkout naming its sandbox, upgraded when the payment lands; deleting a sandbox ends its plan at renewal; a plan the account pays for that no sandbox is on (a slot bought before 2026-11-26, a sandbox deleted while Stripe would not answer) is shown on Billing to be put on a sandbox or ended. (2026-11-26: replaced slots bought by tier and machines moved onto them as a second step, which buyers read as a purchase that did nothing. One subscription per sandbox was rejected: N charges a month on N dates, and a Stripe portal listing plans with no sandbox names to cancel by.)

A stranger reaches a hosted sandbox through the editor's cloud entry, `/start/hosted`, which every "Start in your browser" on intentic.dev and pricing's "Start a cloud sandbox" link to, and which Stripe's checkout returns to with the tier it sold ([`hostedEntry.ts`](../../_editor/web/src/router/hostedEntry.ts)). Signed out, it signs in and comes back to itself (`returnTo=/start/hosted…`, an ordinary same-origin path for Google, the typed email code and the emailed link alike). Signed in, it opens the account's own cloud sandbox when there is one, on the screen that window last left it on, so a visitor coming back days later lands in it rather than in an offer of a second; entering a sandbox whose machine Fly stopped asks `sandbox.wake`, and the editor says it is starting while it boots. With none, or with a tier named, it lands on Home's new sandbox dialog with a machine of ours picked. (2026-11-23) The site's browser buttons linked the bare app origin until then, and 54 outside visitors who pressed one in 30 days produced 4 connected sandboxes.

The free machine and the desktop Repair agent need a Google sign-in linked to the account. An account that signs in only by email is told so (`hostedOffer.needsGoogle`) and can link Google, buy a paid plan for the sandbox, or run the sandbox on its own computer.

A hosted sandbox can be made for one folder of the owner's computer, as a sandbox on that computer can. The desktop app's "Work on this with an agent" makes a sandbox on the owner's own computer by default (the app creates the row and mints its setup code with the owner's session); a machine of ours is asked for by name in the editor's setup for the folder (`?machine=hosted`), which asks for a machine with the folder's name where `hostedOffer` answers `projects` (`hostedProvision`'s `project`). The machine boots with that folder as its project (`SANDBOX_PROJECT_DIR=/work/<name>`, as `ic` starts a project container), is built to order rather than taken from the warm pool, and keeps the folder through every config it takes later ([`hosted-project.ts`](../../_platform/api/src/sandbox/hosted/hosted-project.ts)). Once the machine is reachable, the setup page hands the desktop app a sync pairing for it and the app copies the folder in: agents work on the copy, and the owner brings their changes back from the folder's window.

Every change of image a hosted machine takes (a restart onto a new release, an environment rebuild, the wake that heals a stale tunnel, the owner's rollback) goes through one gate ([`state-gate.ts`](../../_platform/api/src/sandbox/hosted/gate/state-gate.ts)): the new image's state planner runs against the machine's volume first, and once the new version starts, the platform waits on its daemon's `/health` and its check-in ([`daemon-health.ts`](../../_platform/api/src/sandbox/hosted/gate/daemon-health.ts)) and puts the machine back on the image it ran if that version crashes, never becomes ready or cannot convert the stored files. The image before the last change is kept on the machine's row, so its owner can go back to it (`hostedRollback`) while the daemon is down; a version applied to a stopped machine is on trial until its next start is judged the same way.

A hosted machine is reached the way every sandbox is: its daemon dials the edge's tunnel with a grant the platform puts in the machine's config, and nothing on Fly routes to the machine (it declares no Fly service, and the edge terminates TLS itself, so there is no Fly proxy to replay through). A hosted sandbox that dials nothing answers the edge's `no-tunnel` verdict, and the editor's wake starts it, re-applying the config first when its grant or edge address is missing or stale. The api's health sweep ([`hosted-health.ts`](../../_platform/api/src/sandbox/hosted/hosted-health.ts)) reads the edge's `/health` for a build stamp and alarms when every hosted sandbox that checked in says its own address does not reach it. It also repairs the one fleet shape it can prove: a row whose app Fly answers 404 for is dropped and mailed once, and a row whose machine is gone inside an app that still stands (read for a rotating slice of the fleet each pass) is dropped and logged, the app kept for the sandbox's next start to adopt. Each drop holds the app's lock and skips a machine mid-build or mid-move.

Once a day the retention sweep holds every person's app to its one machine and one disk ([`hosted-app-shape.ts`](../../_platform/api/src/sandbox/hosted/hosted-app-shape.ts)): a machine of this platform's that the row does not name is destroyed (its volume stays), ten per pass at most; a machine another deployment or nobody stamped, and a volume the row does not name, are reported and left. (2026-10-05) Until then only a build checked an app's shape, and only while it ran.

Background jobs started in [`main.ts`](../../_platform/api/src/main.ts) reap orphaned machines, refill the pool, finish builds, meter usage, watch for abuse and check health.

## Shared links

(2026-12-14) A sandbox can publish a copy of something it holds as a link that opens while the sandbox is off. It encrypts every file before anything leaves it (`ishare/1`, sandbox-contract's [`ishare.ts`](../../_shared/sandbox-contract/src/protocol/crypto/ishare.ts)) and puts the key in the link's fragment, `<origin>/s/<id>#<secret>`, which a browser never sends. The platform keeps and serves ciphertext it cannot open and enforces who may fetch it. That half is the api's [`src/share`](../../_platform/api/src/share); the routes and their shapes are api-contract's [`share-schemas.ts`](../../_shared/api-contract/src/ingress/share-schemas.ts).

- **Off until configured.** `SHARE_ORIGIN` names the origin links are made on. It requires HTTPS except on localhost and a host of its own, never the api's or the editor's, so a viewer page shares neither's cookies nor origin. Unset, every sandbox route answers 503 and nothing is served for the share host. The api serves that host itself. A request whose Host is the share origin's goes to the share app alone ([`share-host.ts`](../../_platform/api/src/share/share-host.ts)), ahead of CORS, cookies, the body limit and every api route, and none of the share app's routes answers on the api's own host. No cookie is ever set there.
- **Storage.** Blobs go to a directory (`SHARE_STORAGE=fs`, the default: `SHARE_DIR`, else `.local/shares`; the self-host compose file mounts a volume) or to an S3-compatible bucket (`SHARE_STORAGE=s3`, meant for Cloudflare R2, through Bun's S3 client), under `shares/<share id>/<blob id>_<nonce>`, the nonce each upload's own, so deleting an earlier upload never takes a later one of the same blob. Each upload reserves its declared length, or the remaining allowance for a blob without a declared length, before streaming to the store outside the api's 1 MiB body limit. The daily sweep releases abandoned uploads after a day without a new upload to that share. Past a file's limit (`SHARE_FILE_MAX_BYTES`, its blob a little larger for the AEAD tags), a share's (`SHARE_MAX_BYTES`) or an account's across all its sandboxes (`SHARE_ACCOUNT_MAX_BYTES`), it answers 413; the contract caps the files in a version (`SHARE_FILES_MAX`).
- **The sandbox's routes** (`/sandbox/shares…`, under the connect token as announce is). Create a share under the sandbox's own id. Upload each blob once (`f<version>-<index>`, `manifest-<version>`). Commit a version: in one transaction the share's row moves, the named blobs go live, and every earlier blob the version does not name is deleted; a blob never uploaded is refused 409. Change what keeps the key; a change of access into, out of or within password is refused 409, since a new password means a new key and comes as a commit of the manifest re-sealed under it, over the same file blobs. Remove it. List the origin, the account's limits and usage, and each share's counts, with who opened it for an invite share. A sandbox reaches only its own shares: another's answers 404 as one that does not exist.
- **Who may open it.** `link`: anyone with the link. `password`: the platform keeps the scrypt salt, handed to any visitor, and the SHA-256 of the password check. A visitor presents the check, compared in constant time, ten tries per client a quarter hour and a hundred per share an hour. `invite`: a sign-in as one of the addresses, by a six-digit code mailed to it, or by a Google ID token where `SHARE_GOOGLE_CLIENT_ID` is set. A code is mailed only to an invited address, but the answer and its rate limits are the same for any address; it is good once, for ten minutes and five tries. A gated share's blobs need a pass: an HMAC (`SHARE_PASS_SECRET`, else derived from `BETTER_AUTH_SECRET`) over the share, the access it was won under, the address for an invite share, and twelve hours. A new password therefore ends every pass, and so does dropping an address from the invite.
- **Viewing.** The viewer's page (`/s/<id>`), its frame and its assets are `@intentic/share-viewer`'s build, which the api's image carries as a dependency; without the build those routes answer 503. Every answer carries the page's CSP, the frame its own, with `no-referrer` and `noindex`. Blobs go out as octet-stream with Range support, with `Cache-Control: private, no-store` so a change of access, a hold or an ending applies on the next request. An open is counted when the manifest is fetched, once per visitor an hour. An invited visitor is counted by address; anyone else by an HMAC of their address and browser under a salt that changes every day and is deleted after two. "Email me when it's opened" mails the owner for a new visitor, at most once per share an hour, naming the address for an invite share and otherwise only the label the owner gave.
- **Ending.** A share past its expiry answers `expired` at once, to whichever request meets it first, and lets its blobs go. The daily retention sweep expires the rest, so blobs are gone within a day without polling. A removed or expired share keeps its row, and its link keeps saying so, for 90 days. Every deleted share (the row dropped after those 90 days, or taken with its sandbox or account by the cascade) leaves a `share_purge` row by trigger. The purge empties the store then, and each sweep retries what failed.
- **Reports.** A visitor may report a share. The report is kept and mailed to `ADMIN_EMAILS`; the reporter may include the link's secret, the only way the platform's people can see what they are asked to judge. The operator panel lists reported shares (`admin.shares`) and holds one (`admin.shareHold`, `admin.shareRelease`). A held share answers `held` to its visitors and its sandbox, keeps its blobs, and opens again as it was when released.

## What it does not do

- It cannot read a shared link's content and never holds its key, except the key a visitor chooses to put in a report.
- It does not relay or inspect agent turns. The desktop app's Repair agent is not a sandbox's agent: its turns run on platform-owned model keys ([`repair`](../../_platform/api/src/repair)). The free trial, which also did, was retired on 2026-12-21.
- It records who is a member of each sandbox, and the daemon enforces it.
- It holds no credential that drives a sandbox the owner runs, and no credential of a sandbox's at all except a hosted
  sandbox's Discord bot token while it sleeps, for a connection whose owner turned that on (above). Its identity assertion opens such a sandbox only for the people its owner opted in to email sign-in, and only with the tier the owner gave them. It can power, resize and destroy only the machines it hosts.
