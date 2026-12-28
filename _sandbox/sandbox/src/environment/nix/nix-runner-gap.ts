import type { NeedsAction } from "@intentic/sandbox-contract/policy/needs-action";
import type { RunnerFacts } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { type NixProfileProvenance, nixProfileProvenance } from "./nix-profile.js";

/* NO WORK NOBODY PLACED GOES TO A RUNNER WITHOUT THIS SANDBOX'S NIX PACKAGES (2026-12-15). A runner is built from this
   sandbox's image and approved overlay (hosts/flows/runner-up-flow.ts), and parity compares those two. The Nix profile
   (`environment nix`, environment/nix/nix-profile.ts) is neither: its store is a volume of the container's own (which
   `ic runner up` did not mount before 2026-12-15), built there from the declaration this sandbox sends when the runner
   connects and whenever it changes (runners/runner-nix.ts, nix-catch-up.ts).
   On shinobi-society the parent moved its image blocks, Rust among them, into its profile on 12-13. On 12-14 its runner
   on omen was updated at 18:15 and came back with the overlay that no longer carried them and with no /nix, reading
   "current" since its overlay now matched. Three subagents placed there at 19:10 met `cargo: command not found`, were
   cancelled, and the work was redone here (4.5 h, $32.59). So a runner says which packages and declaration digest its
   profile was built from (RunnerFacts `nixPackages` and `nixDeclarationHash`, machine-facts.ts), its card gets a drift
   line while it lacks one or its declaration digest differs from this sandbox's, and no work nobody placed goes there: a
   child (child-placement.ts), a heavy command, a session the composer would start there (fleet-advice.ts). A child named
   onto it is refused with the same sentence instead of failing there later. Only what is known holds a runner back: one
   from before it said, or one not measured yet, is placed as before. */

// The subject of the runner card's line (runner-peer.ts runnerDriftLines).
export const NIX_DRIFT_SUBJECT = "Nix profile";

// Package names said in a sentence; a profile can declare dozens.
const NAMED = 6;

export type ParentNix = readonly string[] | NixProfileProvenance | undefined;
type RunnerNixFacts = Pick<RunnerFacts, "nixPackages" | "nixDeclarationHash">;

const normalizeParent = (parent: ParentNix): NixProfileProvenance | undefined => {
    if (parent === undefined) {
        return undefined;
    }
    return "packages" in parent ? parent : { packages: parent };
};

type NixGap =
    | { readonly kind: "missing"; readonly missing: readonly string[]; readonly noProfile: boolean }
    | { readonly kind: "mismatch"; readonly noProfile: boolean }
    | undefined;

/**
 * Where the runner's Nix profile falls behind this sandbox's: missing named packages, or a declaration provenance digest
 * that differs from this sandbox's (custom expressions, changed definitions of same-name packages, config/flake/helper
 * edits, or removed packages). Undefined while parity matches or cannot be known. Pure.
 */
const nixGap = (rawParent: ParentNix, facts: RunnerNixFacts | undefined): NixGap => {
    const parent = normalizeParent(rawParent);
    if (parent === undefined) {
        return undefined;
    }
    const hasPackages = parent.packages.length > 0;
    const hasHash = parent.declarationHash !== undefined;
    if ((!hasPackages && !hasHash) || (facts?.nixPackages === undefined && facts?.nixDeclarationHash === undefined)) {
        return undefined;
    }
    if (hasPackages && facts?.nixPackages !== undefined) {
        const has = new Set(facts.nixPackages);
        const missing = parent.packages.filter((attr) => !has.has(attr));
        if (missing.length > 0) {
            return { kind: "missing", missing, noProfile: facts.nixPackages.length === 0 };
        }
    }
    if (hasHash && facts?.nixDeclarationHash !== undefined && facts.nixDeclarationHash !== parent.declarationHash) {
        const noProfile = facts.nixDeclarationHash === "" && (facts.nixPackages ?? []).length === 0;
        // A runner builds no profile for a declaration that asks for nothing (nix-catch-up.ts), so it would differ for ever.
        return noProfile && parent.asksNothing === true ? undefined : { kind: "mismatch", noProfile };
    }
    return undefined;
};

const listed = (names: readonly string[]): string => {
    const shown = names.slice(0, NAMED);
    const more = names.length - shown.length;
    const head = more > 0 ? [...shown, `${String(more)} more`] : shown;
    return head.length === 1 ? (head[0] ?? "") : `${head.slice(0, -1).join(", ")} and ${head.at(-1) ?? ""}`;
};

/** What the runner lacks, as a clause after its name; undefined when nothing is known to lack. Pure. */
const nixLackWords = (gap: NixGap): string | undefined => {
    if (gap === undefined) {
        return undefined;
    }
    if (gap.kind === "mismatch") {
        return gap.noProfile
            ? "has no Nix profile matching this sandbox's Nix declaration"
            : "has a stale Nix profile that does not match this sandbox's Nix declaration";
    }
    const what = `this sandbox's Nix ${gap.missing.length === 1 ? "package" : "packages"} ${listed(gap.missing)}`;
    return gap.noProfile ? `has no Nix profile, so it lacks ${what}` : `lacks ${what}`;
};

/** The runner card's line for a runner whose profile does not match this sandbox's Nix declaration, or undefined. Pure. */
export const nixDriftLine = (parent: ParentNix, facts: RunnerNixFacts | undefined): NeedsAction | undefined => {
    const lack = nixLackWords(nixGap(parent, facts));
    return lack === undefined
        ? undefined
        : {
              subject: NIX_DRIFT_SUBJECT,
              detail:
                  `The runner ${lack}, so its turns would not find their tools: no work is placed there automatically until it has them. ` +
                  "A runner is sent this sandbox's Nix declaration each time it connects and builds the packages itself, in the background, when its disk has room for them. One that goes on differing is too old to take the declaration (update it), has no room on its disk, or could not build it.",
          };
};

/**
 * Every runner known to lack what this sandbox's Nix profile provides, by id, with the clause that says what (as
 * nixLackWords). `parent` is this sandbox's profile (parentNixPackages). Pure.
 */
export const lackingRunners = (
    parent: ParentNix,
    runners: readonly { readonly id: string; readonly facts?: RunnerNixFacts | undefined }[],
): ReadonlyMap<string, string> => {
    const lacking = new Map<string, string>();
    for (const runner of runners) {
        const lack = nixLackWords(nixGap(parent, runner.facts));
        if (lack !== undefined) {
            lacking.set(runner.id, lack);
        }
    }
    return lacking;
};

// This sandbox's own profile, as its current generation carries it. Swapped in tests: the /nix of the machine a suite
// runs on says nothing of the case under test.
let readParent = async (): Promise<ParentNix> => await nixProfileProvenance();
export const parentNixForTest = (fake: (() => Promise<ParentNix>) | undefined): void => {
    readParent = fake ?? (async () => await nixProfileProvenance());
};

/** The packages and declaration digest this sandbox's Nix profile was built from; undefined while it has none or it cannot be read. */
export const parentNixPackages = async (): Promise<ParentNix> =>
    // a profile that cannot be read is compared with nothing, so it holds no runner back.
    await readParent().catch(() => undefined);
