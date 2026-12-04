import { join } from "node:path";
import type { GitRunner } from "@intentic/base/git";
import type { IsolatedAgent } from "../../registry/agents-store.js";
import { anchorOf } from "../agent-changes.js";
import { refusal } from "./apply-refusal.js";
import { classifyDelta } from "./classify-delta.js";
import { writePatch } from "./land-patch.js";
import { UNDERIVED } from "../rederive.js";

// THE WHOLE BRANCH, WHEN THE REMAINDER CANNOT GO IN (2026-12-04). The remainder past the last land (`landedTip..tip`)
// presumes the tree still holds that land. Once it does not (the landed work discarded, or committed and reverted), the
// remainder refuses wherever it re-touches what was taken out, and no rebase clears that: the main line never moved,
// so the resolve turn rebases onto the commit the branch already stands on and the land refuses again, as often as
// Resolve is pressed (cactus-b29f: the same two paths every time, while Land again would have gone in clean). The whole
// branch from where it sits on the main line is the delta then, as Land again carries it, taken only where it goes in
// and the remainder could not: work taken out on purpose stays out whenever the new work lands without it. The land
// (../land.ts wholeBranchPlan) and the live re-reading of its refusal (outstanding-conflicts.ts) both fall back so.

// The whole branch's anchor, where it differs from the remainder's; undefined when there is no earlier land to measure
// past, or the remainder already spans everything.
export const wholeAnchorOf = async (
    placement: IsolatedAgent["placement"],
    refDir: string,
    mainLine: string,
    tip: string,
    from: string,
    landedTip: string | undefined,
    base: string,
    git: GitRunner,
): Promise<string | undefined> => {
    if (landedTip === undefined || from !== landedTip) {
        return undefined;
    }
    const whole = await anchorOf(placement, refDir, mainLine, tip, undefined, base, git);
    return whole === from || whole === tip ? undefined : whole;
};

// Whether `from..tip` goes into the tree with nothing blocked: applies whole, or only content the tree already holds
// refuses. Read-only, the check a `check` land gates on.
export const landsClean = async (main: string, from: string, tip: string, patchDir: string, repo: string, git: GitRunner): Promise<boolean> => {
    const patchPath = join(patchDir, `${repo.replaceAll("/", "_")}.whole.patch`);
    if ((await writePatch(main, patchPath, [from, tip, ...UNDERIVED], git)) === 0) {
        return false;
    }
    const refused = await refusal(main, patchPath, "forward", git);
    return refused === undefined || (await classifyDelta(main, from, tip, patchDir, repo, refused, git)).blocked.length === 0;
};

// A land door's span as a land that wrote the whole branch somewhere must read it: from that whole delta's anchor, so
// what reconciles after the land (a moved manifest's install) also sees the earlier work it put back.
export const widenedSpan = <T extends { readonly repo: string; readonly from: string }>(
    span: readonly T[],
    outcome: { readonly wholeBranch?: readonly { readonly repo: string; readonly from: string }[] | undefined },
): T[] => {
    const wider = new Map((outcome.wholeBranch ?? []).map(({ repo, from }) => [repo, from]));
    return span.map((entry) => {
        const from = wider.get(entry.repo);
        return from === undefined ? entry : { ...entry, from };
    });
};
