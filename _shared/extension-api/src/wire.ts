// THE PARTS OF THE WIRE CONTRACT AN EXTENSION MAY IMPORT: the bare @intentic/sandbox-contract and these subpaths. The
// contract is versioned with the product release (1.4xx) and an extension takes `^1.x` of it, so a subpath listed here
// stays: it may join in any release, and leaves only in a major of the extension API while an extension outside this
// repository imports it. What the listed schemas say is held elsewhere: contract.lock.json records every one, and
// _tools/checks/contract-shrink.mjs refuses a narrowed one nobody declared. So a change to the contract, or a subpath
// joining this list, needs no extension API version.
//
// Held to it: the `_extensions/**` lint override in .oxlintrc.json (keep the two
// lists equal), and the kit's published `intentic-kit-check`, which reads this module from the extension-api installed
// beside the extension. _tools/checks/extension-kit.mjs runs the same check over the standalone checkouts beside this
// repository, so dropping a subpath one of them imports fails there.
//
// Taken on 2026-11-23 from what the in-repo `_extensions/*` and the standalone checkouts import. `chores` left on
// 2026-12-21, with no major: the maintenance extension had carried its own copy since 2026-11-26, and no listed
// extension imported it. `state/fixes/auto-fix` left the same day it joined, for `api.problems` (2.92.0) and
// `state/fixes/job-on-ladder`.
export const EXTENSION_WIRE = [
    "@intentic/sandbox-contract",
    "@intentic/sandbox-contract/app-routes",
    "@intentic/sandbox-contract/batch-runs",
    "@intentic/sandbox-contract/capability-env",
    // (2026-12-22) What a script on a stranger's page shares with the reporter's: its script tag, its refusals, its proof of
    // work. The Visitor chat's widget reads it, with `sse` below, instead of the copies it carried outside this repository.
    "@intentic/sandbox-contract/embed",
    "@intentic/sandbox-contract/ids/conversation-ids",
    // (2026-12-03, 2.61.0) The face and the three-word name a key wears, so the Network feed draws a signer as the editor
    // draws the same sandbox in Messages.
    "@intentic/sandbox-contract/ids/key-face",
    "@intentic/sandbox-contract/message-limits",
    "@intentic/sandbox-contract/models/agent-catalog",
    "@intentic/sandbox-contract/oauth/google-workspace",
    "@intentic/sandbox-contract/policy/capability-env",
    "@intentic/sandbox-contract/policy/command-run",
    "@intentic/sandbox-contract/policy/keyring-origins",
    "@intentic/sandbox-contract/policy/role-capability",
    // (2026-12-24) What an input came in as, for the sandbox's blocks: a listener message's and a problem's `parameters`.
    "@intentic/sandbox-contract/protocol/doors/input-parameters",
    "@intentic/sandbox-contract/protocol/doors/listener-protocol",
    // (2026-11-28, 2.60.0) The s2s primitives and shapes, so an extension verifies a foreign sandbox's identity document
    // and the records it signed (`verifyIdentity`, `verifyExtensionPayload`) without the daemon.
    "@intentic/sandbox-contract/s2s",
    "@intentic/sandbox-contract/schemas/access-profiles",
    "@intentic/sandbox-contract/schemas/activity",
    "@intentic/sandbox-contract/schemas/agent",
    "@intentic/sandbox-contract/schemas/agents",
    // (2026-12-28) One app in one file (`AppRecipeSchema`), so the Windows apps extension keeps its catalog in the sandbox's shape.
    "@intentic/sandbox-contract/schemas/app-recipe",
    "@intentic/sandbox-contract/schemas/approvals",
    // (2026-12-20, 2.84.0) Every kind of work that starts by itself read on three axes, When / Runs / Lasts
    // (`automationAxes`, `conditionWatchAxes`, `LOOP_AXES`), beside the schemas it reads, so the automations extension
    // reads them rather than computing its own.
    "@intentic/sandbox-contract/schemas/automation-axes",
    // (2026-12-16, 2.76.0) A whole-record save checked against the revision it was made from, and what a stale one is
    // refused with, so the automations extension saves a setting onto the copy the daemon holds rather than over it.
    "@intentic/sandbox-contract/schemas/automation-revisions",
    "@intentic/sandbox-contract/schemas/automations",
    // (2026-12-24, 2.96.0) Whom no agent is started on by itself (`BlockView`), as the automations extension lists them.
    "@intentic/sandbox-contract/schemas/blocks",
    "@intentic/sandbox-contract/schemas/ci",
    "@intentic/sandbox-contract/schemas/git/git",
    "@intentic/sandbox-contract/schemas/git/git-history",
    "@intentic/sandbox-contract/schemas/history",
    "@intentic/sandbox-contract/schemas/keyring",
    // (2026-12-21, 2.88.0) What an app source answers the Apps view and is asked (`api.apps.serve`).
    "@intentic/sandbox-contract/schemas/native-apps",
    "@intentic/sandbox-contract/schemas/ports",
    "@intentic/sandbox-contract/schemas/public",
    "@intentic/sandbox-contract/schemas/revisions",
    "@intentic/sandbox-contract/schemas/roles",
    "@intentic/sandbox-contract/schemas/s2s",
    "@intentic/sandbox-contract/schemas/services",
    "@intentic/sandbox-contract/schemas/share",
    "@intentic/sandbox-contract/schemas/shared",
    "@intentic/sandbox-contract/schemas/terminal",
    "@intentic/sandbox-contract/schemas/workspace/workspace-graph",
    "@intentic/sandbox-contract/schemas/workspace/workspace-repos",
    "@intentic/sandbox-contract/session-names",
    // (2026-12-22) The incremental parser of a streamed answer, which the Visitor chat's widget reads its replies with.
    "@intentic/sandbox-contract/sse",
    "@intentic/sandbox-contract/state/fix-attempt-plan",
    // (2026-12-30) What an agent's closing message says it came to, and how the next one is told of it.
    "@intentic/sandbox-contract/state/fix-closing",
    "@intentic/sandbox-contract/state/fix-stance",
    // (2026-12-21) Whether one of its own jobs is on a rung (`jobOnLadder`), the owner's switch for what it starts by itself.
    "@intentic/sandbox-contract/state/fixes/job-on-ladder",
    // (2026-12-31) Whether a branch only moves versions (`bumpsVersions`), whose failure is routine and not the reader's to hurry.
    "@intentic/sandbox-contract/state/fixes/version-bump",
    "@intentic/sandbox-contract/time",
    "@intentic/sandbox-contract/workspace-state",
] as const;

export type ExtensionWireSpecifier = (typeof EXTENSION_WIRE)[number];

/** Whether an import specifier names the wire contract at all, allowed or not. */
export const namesWireContract = (specifier: string): boolean =>
    specifier === `@intentic/sandbox-contract` || specifier.startsWith(`@intentic/sandbox-contract/`);

const allowed: ReadonlySet<string> = new Set(EXTENSION_WIRE);

/** Whether an extension may import `specifier` from the wire contract. */
export const isExtensionWire = (specifier: string): boolean => allowed.has(specifier);
