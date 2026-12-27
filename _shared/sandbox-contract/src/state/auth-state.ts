import { STATE_DIR } from "@intentic/constants";
import type { StateFile } from "./state-portability.js";
import type { WorkspaceStatePath } from "./workspace-state.js";

// The auth root holds AI-provider logins, the sandbox's secret vaults and the trust files a turn must not edit (mode
// 0600, off the file routes, tree walk and search index). It lives at `.intentic/secrets/auth/` unless AGENT_AUTH_DIR
// moved it, and the workspace table names it once, as a `secret` directory. This table classifies what is inside, so
// an export does not carry this sandbox's own keys and pairings with the credentials, and does not drop the owner's
// restrictions with them either. auth-state-coverage.test.ts in the daemon keeps it complete.
//
// The default for a path no entry claims is `secret`, the class of the directory itself: a provider home (`claude/`,
// `codex/`, `cliproxy/`, `opencode/`…) is a login, and a new provider lands secret by construction.
//
// The classes follow the history table's precedent. A restriction the owner set is `carry`: a secret that travels must
// not arrive ungated. A yes the owner gave (a grant, a release, a widened rule) is `identity`, like the hook and extension
// approvals there: a trust decision the target's owner makes again.

// Where the auth root sits inside the workspace when AGENT_AUTH_DIR does not move it; a declared workspace path.
export const AUTH_ROOT_IN_WORKSPACE = `${STATE_DIR}/secrets/auth/` as const satisfies WorkspaceStatePath;

// Auth-root-relative paths, forward-slash, matched by prefix; a directory keeps its trailing slash.
export const AUTH_STATE_FILES: readonly StateFile[] = [
    /* ---- the owner's restrictions: no credential in them, and loosened if left behind ---- */

    // Which credentials need a named person's click (secrets/credential-gates.ts).
    { path: "credential-gates.json", portability: "carry" },
    // Where each secret may be sent (secrets/guards/host-guards.ts).
    { path: "secret-hosts.json", portability: "carry" },
    // (2026-12-02) What the sandbox stops for: the posture and the owner's answers per use case and per item (the daemon's
    // guardrails/guardrails-store.ts). Carried: left behind, a Secure sandbox would arrive in Comfort, the loosest reading.
    { path: "guardrails.json", portability: "carry" },
    // (2026-12-24) Whom no agent is started on by itself, and until when (the daemon's blocks/blocks-store.ts): left behind,
    // a sender flagged for abuse would start agents on the target.
    { path: "blocks.json", portability: "carry" },
    // The privacy shield's policy: whether it masks, what it looks for, which providers it trusts.
    { path: "privacy-shield.json", portability: "carry" },
    // The execution boundary agents run in (workload/domain/agent-domain-policy.ts).
    { path: "agent-domain.json", portability: "carry" },
    // (2026-12-16) Not a restriction, but carried with them: the group each secret was filed under and how it came to be
    // here (the daemon's secrets/notes/secret-notes.ts), names and words only, which the target's Secrets page reads the same.
    { path: "secret-notes.json", portability: "carry" },
    // Who may open the sandbox's previews from outside (auth/previews/preview-guard.ts); its signing key stays on the history
    // volume and never travels.
    { path: "preview-guard.json", portability: "carry" },

    /* ---- credentials and what holds their values ---- */

    { path: "sandbox-secrets.json", portability: "secret" },
    { path: "capability-secrets.json", portability: "secret" },
    { path: "extension-secrets.json", portability: "secret" },
    // This sandbox's one inbound wake secret, which every contact granted `wake` holds, and the wake secrets contacts
    // handed it (the daemon's s2s/contacts/s2s-secrets.ts).
    { path: "s2s-secrets.json", portability: "secret" },
    // The links this sandbox shared with their secrets, and a password share's master key (the daemon's
    // share-links/share-links-store.ts): whoever holds one opens that link's copy.
    { path: "share-links.json", portability: "secret" },
    // The personal data the shield masked, by token, and the pictures it painted over.
    { path: "privacy-vault.json", portability: "secret" },
    { path: "privacy-images/", portability: "secret" },
    // Values the shield let through, with the text around them, and the hardening proposals waiting on them
    // (privacy/leaks/leak-store.ts): personal data, so it goes where the vault goes.
    { path: "privacy-leaks.json", portability: "secret" },
    { path: "ssh-keys/", portability: "secret" },
    // An update's pre-images of the files above; a vault's copy is a vault.
    { path: "converting/", portability: "secret" },

    /* ---- yeses the owner gave here: decided again on the target ---- */

    // Sandbox-wide permissions ("Always: <line>") and each conversation's own (roles/owner-grants.ts,
    // conversation-grants.ts); a conversation's card simply asks again, so only the sandbox-wide ones carry a note.
    { path: "owner-grants.json", portability: "identity", note: "Give sandbox-wide permissions again from the Access tab." },
    { path: "conversation-grants.json", portability: "identity" },
    // An approver's release of a gated credential for one conversation.
    { path: "credential-releases.json", portability: "identity" },
    // Programs a secret may be typed into unasked; unset, every typing asks.
    { path: "secret-programs.json", portability: "identity", note: "Allow programs to receive secrets again from Secrets." },
    // Per-card credential rules and raw delivery, the owner's widening of a connector's own rules.
    { path: "credential-policy.json", portability: "identity", note: "Set a connection's credential rules and delivery again from Connections." },
    // (2026-11-25) Which secrets each managed stack may receive, from which repository, on which computer (the daemon's
    // secrets/stack-grants.ts).
    { path: "stack-grants.json", portability: "identity", note: "Let each managed stack receive its secrets again from Deployments." },
    // (2026-12-08) The sites the owner lets agents use in the browser this sandbox shows on their screen (the daemon's
    // browser/tools/apps/screen-browser-sites.ts): a yes about their own signed-in browser, which the target asks again.
    { path: "screen-browser-sites.json", portability: "identity", note: "Let agents use sites in your browser again from Access, Allowed." },
    // (2026-11-25) The key this sandbox marks secret values with (HMACs, never a value: the daemon's
    // secrets/marks/secret-marks.ts), which tell a rotated secret from the one a stack was deployed with. Meaningless under
    // any other key, so a target mints its own, and each stack's marks start again with its next deploy.
    { path: "secret-marks.json", portability: "identity" },

    /* ---- this sandbox's own keys, and what it is paired with ---- */

    // The keyring keypair the owner's computers pinned their shares to; only the public halves ever leave.
    { path: "keyring-keys.json", portability: "identity", note: "Passwords shared from your computers are shared again with the new sandbox." },
    // What each connected computer's keyring said, the entries copied to this sandbox's key, deliveries waiting for a
    // computer, and the needs raised to them.
    { path: "keyring-devices.json", portability: "identity" },
    { path: "keyring-copies.json", portability: "identity" },
    { path: "keyring-sync-mailbox.json", portability: "identity" },
    { path: "keyring-needs.json", portability: "identity" },
    // (2026-12-22) What each paired phone is held to, with the code that releases it (the daemon's
    // phones/rules/phone-rules-store.ts): it belongs to a phone paired here, and a phone pairs with the target anew.
    { path: "phone-rules.json", portability: "identity", note: "Set each phone's rules again from Connections once it is paired there." },
    // What this sandbox saved to the connections hub and what it made from hub entries shared here (hub/): entry names
    // and the cards they became, no credential.
    { path: "connection-hub.json", portability: "identity" },
    // This sandbox's sandbox-to-sandbox key sets and its recovery key's public half (the daemon's s2s/identity/): a copy
    // elsewhere is another sandbox, so it makes its own, and contacts see a new key there.
    {
        path: "sandbox-identity.json",
        portability: "identity",
        note: "Contacts see a new key: recover the old identity with its recovery key, or ask them to trust the new one.",
    },
    // The credential broker's signing key and the privacy gateway's token key, each minted on first use.
    { path: "broker-session.key", portability: "identity" },
    { path: "privacy-gateway.key", portability: "identity" },
    // (2026-12-27) Seals what the copies this sandbox makes from another one keep to themselves until they are put away (the
    // daemon's copies/engine/target/job-store.ts); the copies stay behind, so the key does.
    { path: "copies.key", portability: "identity" },
    // The organisation policy the platform hands this sandbox; the target's platform hands its own.
    { path: "org-policy.json", portability: "identity" },

    /* ---- regenerated by the target ---- */

    // Seat refusals the provider answered, and the model catalogs fetched for each runtime.
    { path: "claude/seats.json", portability: "derived" },
    { path: "claude/models.json", portability: "derived" },
    { path: "cursor/models.json", portability: "derived" },
    { path: "devin/models.json", portability: "derived" },
    { path: "gemini/models.json", portability: "derived" },
    // Each custom endpoint's last discovered model list, fetched again from the endpoint.
    { path: "endpoints/", portability: "derived" },
    // Models the provider refused on a translator credential as off its plan (agent/providers/translator-models.ts):
    // a cache that expires in days, and the target learns its own from its first refusal.
    { path: "translator-refused-models.json", portability: "derived" },
    // Each translator credential's last model list (agent/providers/translator-models.ts), so a boot judges plans before
    // the translator answers: the target reads each list again at its first look at the account rows.
    { path: "translator-plan-models.json", portability: "derived" },
    // Routed accounts the provider is waiting on their owner to verify, with its page for each
    // (agent/providers/translator-verification.ts): the target asks the provider again at its first read of each account.
    { path: "translator-verification.json", portability: "derived" },
    // Values a computer released for one use each, for masking only; never outlive the process handed them.
    { path: "keyring-released.json", portability: "derived" },
    // The shell script and socket OpenCode runs commands through, written at boot.
    { path: "opencode-shell/", portability: "derived" },
];
