import type { SandboxSummary } from "@intentic/api-contract";
import { procedurePath } from "@intentic/sandbox-contract/protocol/routes";
import { timeAgo } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { z } from "zod";
import { loadContract } from "../client/sandbox/daemon/contract";
import { sandboxJsonAt } from "../client/sandbox/sandboxClient";

// THE READER'S OTHER SANDBOXES, as a pairing offers them (contactPairing.ts): which may be paired from here, the one an
// agent named, what the list says beside each, and the roles one's tasks may wear.

// The roles the far sandbox's tasks may wear, by id and name: all a pairing shows of them.
const RolesAnswerSchema = z.object({ roles: z.array(z.object({ id: z.string(), label: z.string().optional() })) });
export type FarRole = z.infer<typeof RolesAnswerSchema>["roles"][number];

/** The far sandbox's roles, read as the reader there. */
export const rolesAt = async (sandboxId: string): Promise<readonly FarRole[]> =>
    (await sandboxJsonAt(sandboxId, procedurePath((await loadContract()).sandboxContract.roles.list), RolesAnswerSchema)).roles;

// A sandbox's name as an agent may write it: one word, in the alphabet its tools name servers by.
const slugOf = (name: string): string =>
    name
        .toLowerCase()
        .normalize(`NFKD`)
        .replace(/[^a-z0-9_-]+/g, `-`)
        .replace(/^[-_]+|[-_]+$/g, ``)
        .slice(0, 60);

/**
 * The reader's other sandboxes this one may be paired with: one they operate (a sandbox's contacts are a maintainer's to
 * make), with an address to reach it at, and not this one.
 */
export const pairableSandboxes = <Candidate extends { readonly id: string; readonly daemonUrl: string | null; readonly tier: string }>(
    candidates: readonly Candidate[],
    here: string | undefined,
): (Candidate & { readonly daemonUrl: string })[] =>
    candidates.filter(
        (candidate): candidate is Candidate & { readonly daemonUrl: string } =>
            candidate.id !== here &&
            candidate.daemonUrl !== null &&
            candidate.daemonUrl !== `` &&
            (candidate.tier === `owner` || candidate.tier === `maintainer`),
    );

// The sandbox an agent named when it asked for one of the owner's as a contact: by its name, that name as one word, its
// id, or its address. Undefined when nothing, or more than one, answers to it.
export const preferredSandbox = <Candidate extends { readonly id: string; readonly name: string; readonly daemonUrl: string | null }>(
    candidates: readonly Candidate[],
    prefer: string | undefined,
): Candidate | undefined => {
    const wanted = prefer?.trim().toLowerCase() ?? ``;
    if (wanted === ``) {
        return undefined;
    }
    const hostOf = (address: string): string => address.toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, ``).replace(/[/:?#].*$/, ``);
    const matches = candidates.filter(
        (candidate) =>
            candidate.name.toLowerCase() === wanted ||
            slugOf(candidate.name) === wanted ||
            candidate.id.toLowerCase() === wanted ||
            (candidate.daemonUrl !== null && candidate.daemonUrl !== `` && hostOf(candidate.daemonUrl) === hostOf(wanted)),
    );
    return matches.length === 1 ? matches[0] : undefined;
};

// What the picker says beside one of the reader's sandboxes: the machine it runs on, and whether it answers now. Read off
// the platform's row alone, since the far daemon is asked nothing until one is picked (its roles): a hosted machine
// says its own state, one on the reader's computer whether it sleeps there (and whether that computer can wake it), and
// any other when it last checked in, which it does at least hourly while it runs.
export type FarSandboxFacts = Pick<SandboxSummary, `hosted` | `hostReport` | `sleep` | `lastSeenAt`>;

const farMachine = (sandbox: FarSandboxFacts): string | undefined => {
    if (sandbox.hosted !== null) {
        return t(`sandbox.ownSandboxes.cloud`);
    }
    const machine = sandbox.hostReport?.machine.trim() ?? ``;
    return machine === `` ? undefined : machine;
};

// A hosted machine's own word for itself; `unknown`, or none from an older platform, says nothing.
const hostedState = (state: NonNullable<SandboxSummary[`hosted`]>[`state`]): string | undefined => {
    switch (state) {
        case `awake`:
            return t(`sandbox.ownSandboxes.awake`);
        case `asleep`:
            return t(`sandbox.ownSandboxes.asleep`);
        case `starting`:
            return t(`sandbox.ownSandboxes.starting`);
        case `down`:
            return t(`sandbox.ownSandboxes.down`);
        default:
            return undefined;
    }
};

const farState = (sandbox: FarSandboxFacts, now: number): string | undefined => {
    if (sandbox.hosted !== null) {
        return hostedState(sandbox.hosted.state);
    }
    if (sandbox.sleep !== null && sandbox.sleep !== undefined) {
        return sandbox.sleep.wakeable ? t(`sandbox.ownSandboxes.asleep`) : t(`sandbox.ownSandboxes.machineOff`);
    }
    return sandbox.lastSeenAt === null
        ? undefined
        : t(`sandbox.ownSandboxes.heard`, { ago: timeAgo(Date.parse(sandbox.lastSeenAt), { now, days: true }) });
};

/** The picker's note beside a sandbox's name: `rog · last heard 5 min ago`, `Intentic cloud · asleep`. */
export const farSandboxNote = (sandbox: FarSandboxFacts, now = Date.now()): string =>
    [farMachine(sandbox), farState(sandbox, now)].filter((part) => part !== undefined).join(` · `);
