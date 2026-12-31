import { accountContract } from "@intentic/sandbox-contract/contracts/account.contract";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import type { Services } from "../composition.js";
import { routeCallerOf } from "../links/route-caller.js";
import { askerOf } from "../s2s/askers.js";
import { sendGuardOf } from "../s2s/messages/send-guard.js";
import { askerDepsOf } from "../s2s/s2s-wiring.js";
import { accountOutboxOf } from "./account-outbox.js";
import { type DropAsMessageDeps, sendDrop } from "./messages/drop-as-message.js";
import { reachAs } from "./person-contact.js";
import { routeClientOf } from "./route-client.js";
import { titleOf } from "./report-fingerprint.js";
import { claimedHere } from "../system/project-claims.js";
import { projectSuggestions } from "./project-suggestions.js";

// The sending side's calls, for the `contacts` and `projects` commands on the agent's PATH: report a problem to
// whichever sandbox on the owner's account claims a project, read what is still waiting, list this sandbox's own claims
// and the projects its repos could claim, and send a note and files to a sandbox named as the account names it
// (messages/drop-as-message.ts).
// One outbox per daemon, shared with the drain the boot schedulers run (account-outbox.ts startAccountOutbox).

// Who is asking is the proven conversation and the people it acts for (links/route-caller.ts): a report from no
// proven conversation goes naming nobody, and one from a conversation acting for several people names none of them.

const dropDepsOf = (services: Services): DropAsMessageDeps => ({
    s2s: services.s2s,
    guard: sendGuardOf(services),
    reach: (conversationId, person, sandbox) => reachAs(services, { conversationId, person, sandbox, scope: "drop" }),
    locateForOwner: async (sandbox) => {
        const person = await services.ownerEmail();
        const located = person === undefined ? undefined : await routeClientOf(services).routeTo({ scope: "drop", person, sandbox });
        return located?.ok === true ? located.value : undefined;
    },
});

export const createAccountRoutes = (services: Services) => {
    const i = implement(accountContract).$context<OrpcContext>();
    return {
        report: i.report.handler(async ({ input, context }) => {
            const caller = await routeCallerOf(services, context.headers);
            if (caller.refused !== undefined) {
                throw new ORPCError("FORBIDDEN", { message: caller.refused });
            }
            return accountOutboxOf(services).send(input.project, input.report, { conversationId: caller.conversationId, person: caller.person });
        }),
        drop: i.drop.handler(async ({ input, context }) => {
            const caller = await routeCallerOf(services, context.headers);
            const asker = caller.refused === undefined ? await askerOf(askerDepsOf(services), context) : undefined;
            if (asker?.kind !== "turn") {
                throw new ORPCError("FORBIDDEN", {
                    message: caller.refused ?? "A note goes to another sandbox from a turn that proves which conversation it is: nothing was sent.",
                });
            }
            return sendDrop(dropDepsOf(services), asker, caller.person, input);
        }),
        outbox: i.outbox.handler(async () => {
            const entries = await accountOutboxOf(services).list();
            return {
                waiting: entries.map((entry) => {
                    const what = entry.kind === "report" ? { project: entry.project, title: titleOf(entry.report) } : { project: entry.target, title: entry.note ?? "a drop" };
                    const row = { id: entry.id, ...what, times: entry.times, firstAt: entry.firstAt, nextAt: entry.nextAt };
                    return entry.lastError === undefined ? row : { ...row, lastError: entry.lastError };
                }),
            };
        }),
        projects: i.projects.handler(async () => {
            const claims = await claimedHere(services.config);
            if (!claims.ok) {
                throw new ORPCError("BAD_GATEWAY", { message: claims.problem });
            }
            return { projects: [...claims.projects] };
        }),
        // What this workspace could claim, whatever is claimed already: the reader compares against the claims they hold.
        suggestProjects: i.suggestProjects.handler(async () => ({ projects: await projectSuggestions(services.workspace.root) })),
    };
};
