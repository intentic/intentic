import type { SandboxSummary } from "@intentic/api-contract";
import { withTimeout } from "@intentic/base/async";
import { sandboxScopeOf } from "../../client/sandbox/scope/sandboxScopeOf";
import { sleepOfSandbox } from "../../client/sandbox/wake/sandboxAnswer";
import { reachOf } from "../contacts/reach";
import { type OwnSandbox, ownSandboxes } from "./assistantSandbox";

// WHERE THE ASSISTANT COULD LIVE, of the sandboxes the person has: what each holds and who else is in it, asked of the
// sandboxes themselves. One others work in is no place for it, since whatever it reaches would be behind them too. One with
// no project in it is the best: that is a person's own already, while a project's sandbox has an assistant for the project.

export interface AssistantHome {
    readonly sandbox: SandboxSummary;
    /** Why it cannot live there now; undefined where it can. */
    readonly not: `asleep` | `silent` | `shared` | undefined;
    /** The repositories in it. */
    readonly projects: readonly string[];
    /** How many of the others it directs already. */
    readonly directs: number;
}

// The workspace itself, which every sandbox lists beside its repositories.
const WORKSPACE = `root`;
// Asked while the person looks at the card's place, so one that is slow to answer is one that does not.
const ANSWERS_MS = 5_000;

const homeAt = async (sandbox: OwnSandbox, own: readonly OwnSandbox[], person: string): Promise<AssistantHome> => {
    const nothing = { sandbox, projects: [], directs: 0 };
    if (sleepOfSandbox(sandbox) !== undefined) {
        return { ...nothing, not: `asleep` };
    }
    const { rpc } = sandboxScopeOf(sandbox.id);
    try {
        const [{ members }, { repos }, { contacts }] = await withTimeout(Promise.all([rpc.members.list(), rpc.git.repos(), rpc.contacts.list()]), ANSWERS_MS);
        const others = own.filter(({ id }) => id !== sandbox.id);
        return {
            sandbox,
            not: members.length > 0 ? `shared` : undefined,
            projects: repos.filter((repo) => repo !== WORKSPACE),
            directs: reachOf(others, contacts, person).filter(({ by }) => by.length > 0).length,
        };
    } catch {
        // it does not answer, or is too old for one of these: either way nothing can live there now
        return { ...nothing, not: `silent` };
    }
};

/** Each of the person's own sandboxes as a place for it, in the order they came. */
export const assistantHomes = (rows: readonly SandboxSummary[], person: string): Promise<readonly AssistantHome[]> => {
    const own = ownSandboxes(rows);
    return Promise.all(own.map((sandbox) => homeAt(sandbox, own, person)));
};

/**
 * The one to suggest: what already does this for them (a sandbox that came with their PC, one that directs others), else
 * one with no project in it, the last used first. Undefined where every one is a project's, which a new one is better than.
 */
export const suggestedHome = (homes: readonly AssistantHome[], prefer: { readonly own?: string | undefined; readonly recent: readonly string[] }): string | undefined => {
    const can = homes.filter(({ not }) => not === undefined);
    const used = ({ sandbox }: AssistantHome): number => {
        const at = prefer.recent.indexOf(sandbox.id);
        return at === -1 ? Infinity : at;
    };
    const best =
        can.find(({ sandbox }) => sandbox.id === prefer.own) ??
        can.filter(({ directs }) => directs > 0).toSorted((a, b) => b.directs - a.directs)[0] ??
        can.filter(({ projects }) => projects.length === 0).toSorted((a, b) => used(a) - used(b))[0];
    return best?.sandbox.id;
};
