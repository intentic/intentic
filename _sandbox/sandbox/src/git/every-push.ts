import type { GitView } from "@intentic/sandbox-contract/schemas/git/git-view";
import type { GitPushes } from "@intentic/sandbox-contract/schemas/git/git-pushes";
import type { Caller } from "../auth/auth.js";
import { listedTo, provenanceOf } from "../auth/fleet-scope.js";
import type { Services } from "../composition.js";
import { opt } from "../opt.js";
import type { PushRuns } from "./ops/push-run.js";

// EVERY COPY'S LAST PUSH (git-pushes.contract.ts `pushes`). The shared tree's pushes are the daemon's own set and each
// copy keeps its own (git.routes.ts routesInView), so a page that reloaded, or another one, had to ask each repository
// of each copy whether it pushes, and knew no copy to ask. This answers for all of them at once: what a page follows
// while one goes, and the verdict it brings back after a reload. A conversation's copy is answered to whoever is shown
// that conversation.

/** One copy's pushes: the copy (undefined for the shared tree) and the push runs it keeps. */
interface CopyPushes {
    readonly view: GitView | undefined;
    readonly pushRuns: Pick<PushRuns, "held">;
}

/** Whether the caller is shown the conversation `id`, or none is named: one that is gone is nobody's to read. */
export const conversationShownTo = (services: Pick<Services, "agents">, caller: Caller | undefined, id: string | undefined): boolean => {
    if (id === undefined) {
        return true;
    }
    const entry = services.agents.entry(id);
    return entry !== undefined && listedTo(caller, provenanceOf(entry));
};

/** The `pushes` route's answer, for a caller. */
export type PushesFor = (caller: Caller | undefined) => GitPushes;

/** Every push the copies built so far (`copies`, read at each ask) hold, as a caller may read them. */
export const everyPush =
    (services: Pick<Services, "agents">, copies: () => Iterable<CopyPushes>): PushesFor =>
    (caller) => ({
        pushes: [...copies()]
            .filter((copy) => conversationShownTo(services, caller, copy.view?.agent))
            .flatMap((copy) => copy.pushRuns.held().map((run) => ({ ...opt("view", copy.view), run }))),
    });
