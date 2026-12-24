import type { NeedsAction } from "@intentic/sandbox-contract/policy/needs-action";
import type { RunnerFacts } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { nixProfilePackages } from "./nix-profile.js";

/* NO WORK NOBODY PLACED GOES TO A RUNNER WITHOUT THIS SANDBOX'S NIX PACKAGES (2026-12-15). A runner is built from this
   sandbox's image and approved overlay (hosts/flows/runner-up-flow.ts), and parity compares those two. The Nix profile
   (`environment nix`, environment/nix/nix-profile.ts) is neither: its store is a volume of the container's own (which
   `ic runner up` did not mount before 2026-12-15), built there from the declaration this sandbox sends when the runner
   connects and whenever it changes (runners/runner-nix.ts, nix-catch-up.ts).
   On shinobi-society the parent moved its image blocks, Rust among them, into its profile on 12-13. On 12-14 its runner
   on omen was updated at 18:15 and came back with the overlay that no longer carried them and with no /nix, reading
   "current" since its overlay now matched. Three subagents placed there at 19:10 met `cargo: command not found`, were
   cancelled, and the work was redone here (4.5 h, $32.59). So a runner says which packages its profile has (RunnerFacts
   `nixPackages`, machine-facts.ts), its card gets a drift line while it lacks one of this sandbox's, and no work nobody
   placed goes there: a child (child-placement.ts), a heavy command, a session the composer would start there
   (fleet-advice.ts). A child named onto it is refused with the same sentence instead of failing there later. Only what
   is known holds a runner back: one from before it said, or one not measured yet, is placed as before. */

// The subject of the runner card's line (runner-peer.ts runnerDriftLines).
export const NIX_DRIFT_SUBJECT = "Nix profile";

// Package names said in a sentence; a profile can declare dozens.
const NAMED = 6;

/**
 * The packages of this sandbox's Nix profile the runner's lacks, by its last facts: undefined while that is not known
 * (this sandbox has no profile, or the runner never said), empty when it has them all. Pure.
 */
const nixMissing = (parent: readonly string[] | undefined, facts: Pick<RunnerFacts, "nixPackages"> | undefined): string[] | undefined => {
    if (parent === undefined || parent.length === 0 || facts?.nixPackages === undefined) {
        return undefined;
    }
    const has = new Set(facts.nixPackages);
    return parent.filter((attr) => !has.has(attr));
};

const listed = (names: readonly string[]): string => {
    const shown = names.slice(0, NAMED);
    const more = names.length - shown.length;
    const head = more > 0 ? [...shown, `${String(more)} more`] : shown;
    return head.length === 1 ? (head[0] ?? "") : `${head.slice(0, -1).join(", ")} and ${head.at(-1) ?? ""}`;
};

/** What the runner lacks, as a clause after its name ("has no Nix profile, so…", "lacks…"); undefined when nothing is known to lack. Pure. */
const nixLackWords = (missing: readonly string[] | undefined, facts: Pick<RunnerFacts, "nixPackages"> | undefined): string | undefined => {
    if (missing === undefined || missing.length === 0) {
        return undefined;
    }
    const what = `this sandbox's Nix ${missing.length === 1 ? "package" : "packages"} ${listed(missing)}`;
    return (facts?.nixPackages ?? []).length === 0 ? `has no Nix profile, so it lacks ${what}` : `lacks ${what}`;
};

/** The runner card's line for a runner whose profile lacks this sandbox's packages, or undefined. Pure. */
export const nixDriftLine = (parent: readonly string[] | undefined, facts: Pick<RunnerFacts, "nixPackages"> | undefined): NeedsAction | undefined => {
    const lack = nixLackWords(nixMissing(parent, facts), facts);
    return lack === undefined
        ? undefined
        : {
              subject: NIX_DRIFT_SUBJECT,
              detail:
                  `The runner ${lack}, so its turns would not find their tools: no work is placed there automatically until it has them. ` +
                  "A runner is sent this sandbox's package list each time it connects and builds the packages itself, in the background, when its disk has room for them. One that goes on lacking them is too old to take the list (update it), has no room on its disk, or could not build them.",
          };
};

/**
 * Every runner known to lack what this sandbox's Nix profile provides, by id, with the clause that says what (as
 * nixLackWords). `parent` is this sandbox's profile (parentNixPackages). Pure.
 */
export const lackingRunners = (
    parent: readonly string[] | undefined,
    runners: readonly { readonly id: string; readonly facts?: Pick<RunnerFacts, "nixPackages"> | undefined }[],
): ReadonlyMap<string, string> => {
    const lacking = new Map<string, string>();
    for (const runner of runners) {
        const lack = nixLackWords(nixMissing(parent, runner.facts), runner.facts);
        if (lack !== undefined) {
            lacking.set(runner.id, lack);
        }
    }
    return lacking;
};

// This sandbox's own profile, as its current generation carries it. Swapped in tests: the /nix of the machine a suite
// runs on says nothing of the case under test.
let readParent = async (): Promise<readonly string[] | undefined> => await nixProfilePackages();
export const parentNixForTest = (fake: (() => Promise<readonly string[] | undefined>) | undefined): void => {
    readParent = fake ?? (async () => await nixProfilePackages());
};

/** The packages this sandbox's Nix profile was built from; undefined while it has none or it cannot be read. */
export const parentNixPackages = async (): Promise<readonly string[] | undefined> =>
    // allow(silent-catch): a profile that cannot be read is compared with nothing, so it holds no runner back.
    await readParent().catch(() => undefined);
