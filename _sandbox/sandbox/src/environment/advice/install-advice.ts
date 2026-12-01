import type { InstallAdvice, InstallOwner } from "@intentic/sandbox-contract/schemas/environment";

// What the Environment card advises for a runtime install nobody has answered yet, from facts the daemon already holds:
// how many sessions installed it, whether the container has it now, when it was last installed, and whether a workspace
// file installs it by itself (install-owners.ts). Advice only: the owner still presses Add or Dismiss.

// How long nobody installing a tool the container lacks means nobody needs it: every container since was rebuilt
// without it, and no session missed it enough to install it again.
export const STALE_MS = 14 * 24 * 60 * 60_000;

export interface AdviceFacts {
    readonly sessions: number;
    readonly live: boolean;
    readonly lastAt: number;
    // Drafted or declined: the owner has answered, and advice would argue with the answer.
    readonly answered: boolean;
    readonly owner: InstallOwner | undefined;
}

export const isStale = (facts: Pick<AdviceFacts, "live" | "lastAt">, now: number): boolean => !facts.live && now - facts.lastAt > STALE_MS;

// The strongest reason first: a file that installs the tool says more than its history does, and a script (which puts it
// back whenever a run needs it) more than a Dockerfile (which installs it somewhere else).
export const adviseInstall = (facts: AdviceFacts, now: number): InstallAdvice | undefined => {
    if (facts.answered) {
        return undefined;
    }
    if (facts.owner !== undefined && !facts.owner.image) {
        return { verdict: "dismiss", reason: "repo-script", path: facts.owner.path };
    }
    if (isStale(facts, now)) {
        return { verdict: "dismiss", reason: "unused" };
    }
    if (facts.owner !== undefined) {
        return { verdict: "dismiss", reason: "project-image", path: facts.owner.path };
    }
    if (facts.live && facts.sessions >= 2) {
        return { verdict: "add", reason: "recurring" };
    }
    // Shown with one session only while live, so a row here that is not live is one several sessions installed, which
    // a rebuild has since cleared and nobody has needed again.
    return { verdict: "wait", reason: facts.live ? "one-session" : "gone" };
};

// Rows installed by one shared command, as one batch: `apt-get install a b c` records a, b and c with the same command.
// Any command in common joins two rows, and joining is transitive, so a batch later re-run with one package more stays
// one batch. Each row maps to its batch's first row's tool, in the order given; a row alone maps to nothing.
export const groupInstalls = (entries: readonly { readonly tool: string; readonly commands: readonly string[] }[]): Map<string, string> => {
    const parent = entries.map((_entry, index) => index);
    const root = (index: number): number => {
        let at = index;
        while (parent[at] !== at) {
            at = parent[at]!;
        }
        return at;
    };
    const firstWith = new Map<string, number>();
    entries.forEach((entry, index) => {
        for (const command of entry.commands) {
            const seen = firstWith.get(command);
            if (seen === undefined) {
                firstWith.set(command, index);
                continue;
            }
            const [low, high] = [root(seen), root(index)].toSorted((left, right) => left - right);
            parent[high!] = low!;
        }
    });
    const sizes = new Map<number, number>();
    entries.forEach((_entry, index) => sizes.set(root(index), (sizes.get(root(index)) ?? 0) + 1));
    const groups = new Map<string, string>();
    entries.forEach((entry, index) => {
        const head = root(index);
        if ((sizes.get(head) ?? 0) > 1) {
            groups.set(entry.tool, entries[head]!.tool);
        }
    });
    return groups;
};
