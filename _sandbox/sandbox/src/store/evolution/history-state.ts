import { type StateFile, stateFileFor } from "@intentic/sandbox-contract/state/state-portability";
import { HISTORY_DOCUMENT_FILES } from "./history-documents.generated.js";

// /history holds daemon state outside /work's `.intentic/`: real git dirs (in-tree .git is a pointer file), the fleet's
// database and each conversation's directory, ledgers, checkpoint scopes, isolated checkouts. Nothing here is watched,
// unlike `.intentic`. Whether each path travels in an environment bundle is said in two places, never twice:
// - a stored document says it on its own definition (`portability`, documents.ts), and the index generator writes those
//   into history-documents.generated.ts, refusing a history document that does not say;
// - everything else the daemon, the image or the host writes there is listed below, and history-state-coverage.test.ts
//   fails on a path the source builds that no entry claims, and on an entry nothing builds.
// 2026-10-20: the documents used to be listed here too, by hand, in the contract; a document added without its line
// broke CI twice (attempts 12 and 19). The list is the daemon's own, since nothing outside it reads /history.

// historyRoot-relative paths, forward-slash, matched by prefix; a directory keeps its trailing slash so it can't
// prefix-match a sibling file. A document inside a directory listed here (audit/, engines/, conversations.db) declares
// the same class as the directory, which the coverage test holds it to.
export const HISTORY_FILES_WITHOUT_DOCUMENT: readonly StateFile[] = [
    /* ---- the machinery a restored workspace is inert without ---- */

    // Every repo's real git dir, including root's own; missing it breaks a repo outright. Branches live here too.
    { path: "gits/", portability: "carry" },
    // Checkpoint timeline (one bare repo per scope); lets "restore to before that turn" still reach back.
    { path: "scopes/", portability: "carry" },
    // The fleet and everything keyed by a conversation that must agree with it: each card's record, its checkout's
    // per-repo provenance, what each message restores to, its turn in flight and its armed watches, plus automation
    // fires in flight. Packed as a snapshot taken for the bundle, never as the live file and its WAL, and landed row
    // by row into the target's own database. Watches carry safely: they hold no credential, only names.
    { path: "conversations.db", portability: "carry" },
    // One directory per conversation: its transcript, what its last turn was told before its own words, and a fenced
    // conversation's own runtime session store (what `.intentic/records/sessions/claude/` holds for every other).
    // Carried whole, like the conversation it is.
    { path: "conversations/", portability: "carry" },
    // The long tool outputs those transcripts name rather than hold, stored once by content for every record naming
    // them; a transcript without them keeps only each output's start.
    { path: "blobs/", portability: "carry" },
    // The audit trail (one hash-chained file per month, the checkpoint retention leaves, the forwarder's cursor and the
    // audit settings last seen). Carried: an office's trail has to survive the sandbox moving, and a fresh chain on the
    // target would read as the old one having been deleted.
    { path: "audit/", portability: "carry" },
    // Routing as a person, as older builds kept it: the files of a drop still waiting
    // in the outbox, beside its entry (account-outbox/, which carries), and the drops other sandboxes left in this one's
    // inbox, each a folder with its manifest, which a boot step moves into threads (drop-threads.ts). Both carry: a moved
    // sandbox still sends what it owed and still holds what it was handed.
    { path: "account-outbox-staged/", portability: "carry" },
    { path: "account-inbox/", portability: "carry" },
    // Contacts and messages: the message store, threads, outbox and envelope ids taken,
    // with what each message says sealed under the at-rest key (s2s/store/s2s-db.ts). Packed as a snapshot with every
    // sealed value opened, since the target has neither this sandbox's at-rest key nor its identity, and landed row by row
    // into the target's own database, sealed again there.
    { path: "s2s.db", portability: "carry" },
    // Builds before s2s.db kept the files of a waiting send and of every message here; the boot step that moves them in
    // (s2s/store/s2s-import.ts) reads them, and a later boot removes them once its marker says the move finished. Left
    // out of a bundle: the database's snapshot carries what they hold, and they are plain.
    { path: "s2s-outbox-staged/", portability: "derived" },
    { path: "s2s-files/", portability: "derived" },
    // A message's files too large for the store's rows (s2s/messages/large-files.ts), sealed under this sandbox's at-rest key.
    { path: "s2s-large/", portability: "derived", note: "Files of more than 10 MB in messages stay behind: save the ones you want into the workspace first." },
    // What each paired phone reported and how far it was read (phones/rules/phone-signals-store.ts). Left behind with the
    // pairing it belongs to: a phone pairs with the target anew and counts from its start there.
    { path: "phone-signals/", portability: "identity" },
    // What used each PC on Intentic OS that hands it over (hosts/os-usage/usage-store.ts), left behind with its link: linked
    // to the target, a PC hands over what its own system still has, up to 14 days.
    { path: "os-usage/", portability: "identity" },

    // The sealed copies of the shared links this sandbox serves itself (share-copies.json lists them), good at its own
    // address alone.
    { path: "share-copies/", portability: "identity" },

    /* ---- regenerated by the target ---- */

    // Deliberately omitted: the branch lives in gits/, the registry in conversations.db; regenerated on the next turn.
    {
        path: "worktrees/",
        portability: "derived",
        note: "Each conversation re-attaches its checkout from its branch on its next turn.",
    },
    // Search phrase index, derived from the conversations' transcripts; rebuilt by the first boot's backfill instead.
    { path: "said-index/", portability: "derived", note: "Rebuilt from the carried transcripts by the first boot's backfill." },
    // Each selected checkout's own checkpoint timeline (history/history-slice.ts), beside the worktrees it snapshots: a
    // worktree is re-attached on the target, so its restore points stay behind with the checkout they were taken in.
    { path: "checkout-history/", portability: "derived", note: "Restore points for edits made in a branch's or agent's checkout stay behind." },
    { path: "overlays/", portability: "derived" },
    // The home folders apps keep their settings, data and sign-ins in, mounted over the container's own
    // (app-state/homes/place-homes.ts). Secret: Discord's and Slack's sessions are files in them.
    {
        path: "app-homes/",
        portability: "secret",
        note: "Your apps' settings, data and sign-ins travel only when credentials are included. Without them, sign in to each app again on the target.",
    },
    // What apps with no name to install them by were installed from: a .deb, an AppImage, a packed folder
    // (native-apps/debian/kept-installs.ts). Programs, with nothing of their user in them; the target installs from it.
    { path: "app-installs/", portability: "carry" },
    // Snapshots of the apps' state taken before agent turns (app-state/snapshot-store.ts): browser profiles with their
    // logins, app settings and data. Restore points for this sandbox's own apps, like the checkouts' above.
    {
        path: "app-state/",
        portability: "derived",
        note: "App-state snapshots stay behind with the browser profiles they copy, which do not travel either.",
    },
    // Read-only checkouts of the commits conversations compare against (worktrees/bases/base-checkouts.ts), and the
    // staging folders a new checkout's seeded build output is assembled in (build-outputs/warm-seed.ts): made again on
    // the next ask, and nothing a bundle needs.
    { path: "bases/", portability: "derived", note: "A base checkout is made again by the next `base` that asks for its commit." },
    { path: "warm-seeds/", portability: "derived" },
    { path: "logs/", portability: "derived" },
    { path: "trash/", portability: "derived" },
    { path: ".isolation-probe", portability: "derived" },
    // That the desired-state repo's secrets were copied into the sandbox's own store (secrets/desired-state-secrets.ts),
    // names only. Left behind with the store it was copied into: a target copies into its own.
    { path: "desired-state-secrets.moved", portability: "derived" },
    // A copy from another sandbox under way: what is fetched and what it replaced (copies/engine/target/job-store.ts), beside
    // its job. What arrived is its own path by then.
    { path: "copies/items/", portability: "derived" },
    // Finished bundles, excluded so an export doesn't pack every prior export in; kept off /work, unwatched.
    { path: "exports/", portability: "derived" },
    // Each transcript as it was before this format converted it, zstd-compressed: a local way back, never read here.
    { path: "backups/", portability: "derived" },
    // A running app's or browser's folders held still while another sandbox copies them (copies/kinds/app-kind.ts): gone once
    // they were read, and with the first copy after a restart. Holds sign-ins, like what it was copied from.
    { path: "copies/packing/", portability: "derived" },
    // Bundles being taken in, mid-review; excluded as someone else's. Deleted on apply/abandon, swept after a crash.
    { path: "arrivals/", portability: "derived" },
    // The agent engines this sandbox installed beside the image's own, each with its pointer file; reinstalled on demand.
    { path: "engines/", portability: "derived" },
    // The last disk measurement (system/resources/storage/disk-storage.ts), kept so a restart still shows one, dated. About
    // this machine's volumes, so a moved sandbox measures its own.
    { path: "storage-scan.json", portability: "derived" },
    // The artifacts each conversation's messages name (sessions/record/named-artifacts.ts), read off their records again when lost.
    { path: "named-artifacts.json", portability: "derived" },
    // The contract's routes as this build fingerprints them (system/hello/route-surface.ts), worked out again by any other build.
    { path: "route-surface.json", portability: "derived" },
    // What remote turns on this sandbox's runners booked that no usage frame has accounted for yet
    // (agent/run/settle/runner-spend.ts); about this sandbox's own runs, and lost, a restart only nets fewer of them.
    { path: "runner-spend-booked.json", portability: "derived" },
    // When this daemon is a runner, the trees its parent's offloaded lines run in (runners/offload/offload-trees.ts):
    // checked out again from the parent's commits on the next lease.
    { path: "offload/", portability: "derived" },
    // The rust-cache pack's SCCACHE_DIR (image-packs/rust-cache.Dockerfile): compiler output, rebuilt on demand.
    { path: "cache/sccache/", portability: "derived" },
    // The agents' small, recent files in /tmp, copied here by the stop before a replaced container and put back by the next
    // boot, which removes them (system/boot/restarts/carried-scratch.ts). About this container's turns.
    { path: "cache/carried-scratch/", portability: "derived" },
    // Each repository's files written ahead for the next conversation (conversations/worktrees/lifecycle/spare-checkouts.ts),
    // which the next boot removes and makes again.
    { path: "cache/spare-checkouts/", portability: "derived" },

    /* ---- the unprivileged agent's execution domain (the daemon's workload/domain/agent-domain-view.ts) ---- */

    // The agent's own HOME and the per-runtime homes beside it: what the agent keeps outlives a recreate, which includes
    // any login a command-line tool it ran saved there. `secret` for that, since the daemon cannot tell one from the rest.
    {
        path: "agent-home/",
        portability: "secret",
        note: "Sign the agent's own command-line tools in again where it used them.",
    },
    {
        path: "agent-homes/",
        portability: "secret",
        note: "Sign the agent's own command-line tools in again where it used them.",
    },
    // Container storage a domain's runtime filled, pulled again on demand.
    { path: "agent-containers/", portability: "derived" },
    // Each domain view's staging directory (`agent-domain-` and a random suffix), removed when its domain ends.
    { path: "agent-domain-", portability: "derived" },

    /* ---- credentials ---- */

    // The ssh alias dir ~/.ssh/intentic-hosts symlinks to: per-host config, each key's public half, password files, and a
    // key with a passphrase. Every other private key is in the key store under the auth root (ssh-keys/).
    {
        path: "ssh-hosts/",
        portability: "secret",
        note: "Re-add each ssh host on the Connections page, its key does not travel.",
    },
    // The container sshd's host key (docker-entrypoint.sh generates it once): the sandbox's SSH identity, which desktop
    // sync pins. A private key, so it stays; the target makes its own on first boot.
    {
        path: "ssh-host-keys/",
        portability: "secret",
        note: "Clear this sandbox's old host key from your computer's known_hosts before syncing it again.",
    },
    // The cli-proxy's config, which holds the routed subscriptions' provider tokens.
    {
        path: "translator/",
        portability: "secret",
        note: "Sign the routed AI subscriptions in again on the Agent tab.",
    },

    /* ---- identity: what binds this sandbox to its owner, its browsers and its host ---- */

    // Signs every browser session cookie; carrying it would let the holder mint sessions against the target.
    { path: "session-secret", portability: "identity", note: "Sign in again, the target signs its own sessions." },
    // Signs the passes members open guarded previews with (auth/previews/preview-guard.ts); the target signs its own, and a
    // member's browser fetches a fresh pass the next time it opens one.
    { path: "preview-pass.key", portability: "identity" },
    // Signs the media manifests shown pages keep (agent/pages/page-media.ts); a page carried to the target is shown
    // without its video and audio until it is shown again there.
    { path: "page-media.key", portability: "identity", note: "Pages that played video or audio show it again once re-shown." },
    // The platform's id for this sandbox's row, as its announce last said (system/boot/platform-row.ts): the target is
    // its own row, and learns its own id at its first announce.
    { path: "platform-row.json", portability: "identity", note: "The target learns its own platform id when it first announces." },
    // The copy of this sandbox's name and logo the platform last answered (system/presentation/presentation-store.ts): a bundle carries the
    // platform's own answer in its manifest instead, and the target hears its row's when it first announces.
    { path: "presentation.json", portability: "identity" },
    // The platform's identity key as an announce last taught it (auth/platform/platform-identity-key.ts): the target
    // learns its own platform's at its first announce.
    { path: "platform-identity-key.pem", portability: "identity" },
    // Its hsig/1 twin as an announce last taught it (auth/platform/platform-hybrid-key.ts), whose presence is also the
    // evidence that the platform mints this daemon the hybrid tokens: the target learns its own at its first announce.
    { path: "platform-identity-key-pq.txt", portability: "identity" },
    {
        path: "browser-access-disabled",
        portability: "identity",
        note: "Account-deletion retirement belongs to the source sandbox; the imported copy starts with fresh browser access.",
    },
    // Hashes the networks anonymous callers came from (blocks/caller-network.ts).
    { path: "caller-network.key", portability: "identity", note: "A block on a network a visitor came from holds only here: make it again there." },
    { path: "automation-holds.key", portability: "identity", note: "A held wake that was counting down arrives waiting for your yes instead." },
    // Each connected computer's uplink token and media key (hosts/remote/remote-keys.ts), kept so its remoted is let back
    // in after a container restart. Bound to this sandbox's netd: the target mints a pair the first time a screen opens.
    { path: "remote-keys/", portability: "identity", note: "Open a computer's screen once on the target to start its remote access again." },
    { path: "local-cert/", portability: "identity" },
    // A Tailscale VPN's tailscaled state, the node's keys among it (vpn/tailscale.ts): a machine on the owner's tailnet.
    {
        path: "tailscale/",
        portability: "secret",
        note: "Press Connect on each Tailscale VPN and sign it in to the tailnet again; the old machine can be removed from the admin console.",
    },

    /* ---- the state engine's own bookkeeping (the daemon's store/evolution/state-journal.ts) ---- */

    // Pre-images of the history files an update's conversions changed; `secret` since identity files are among them.
    { path: "converting/", portability: "secret", note: "An update's undo record stays with the sandbox it happened on." },
    // Which conversion episodes are open or recently committed, and earlier addresses awaiting removal.
    { path: "state-journal.json", portability: "derived" },
    // Every conversation the import of the pre-1.308 layout settled (the daemon's conversations/registry/pre-1308-import.ts),
    // so one deleted after its import is not brought back from the old files still on disk. About this volume only.
    { path: "pre-1308-import.json", portability: "derived" },

    /* ---- written beside the daemon, by the image, the host's ic and the package manager ---- */

    // The terminal's typed history (the image's HISTFILE, made by docker-entrypoint.sh): the owner's own, kept so its
    // suggestions survive a rebuild. `secret`, since a typed line can hold a pasted token.
    { path: "shell/", portability: "secret" },
    // ic's copy of its records for this sandbox (ic's sandbox/mirror.blood): its channel and rollback target, the machine
    // that keeps it, its backups and repairs. About the machine it runs on, so the target's ic writes its own.
    { path: ".ic/", portability: "identity" },
    // pnpm's package store for installs in a checkout under /history, kept at the top of the mount pnpm finds it on.
    { path: ".pnpm-store/", portability: "derived" },
];

// The whole table the bundle and the storage view classify /history by: every path no document claims, and every
// document a directory above does not already claim.
export const HISTORY_STATE_FILES: readonly StateFile[] = [
    ...HISTORY_FILES_WITHOUT_DOCUMENT,
    ...HISTORY_DOCUMENT_FILES.filter((file) => stateFileFor(file.path, HISTORY_FILES_WITHOUT_DOCUMENT) === undefined),
];
