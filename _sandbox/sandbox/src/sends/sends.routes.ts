import { sendsContract } from "@intentic/sandbox-contract/contracts/sends.contract";
import { SEND_FILE_BYTES_MAX, type SendSource, type SendTarget } from "@intentic/sandbox-contract/schemas/sends";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { noteAudit } from "../audit/audit-http.js";
import { callerEditFence } from "../auth/caller-fence.js";
import type { Services } from "../composition.js";
import { refusedWith } from "../http/refusal.js";
import { askerOf, mayUse } from "../s2s/askers.js";
import { sendAs } from "../s2s/messages/asker-send.js";
import { messagesDepsOf } from "../s2s/messages/messages.routes.js";
import { daemonAddressing } from "../s2s/s2s-slice.js";
import { DOWNLOADS_FOLDER } from "../workspace/downloads/landing.js";
import { fenceOpens } from "../workspace/layout/workspace-fence.js";
import { type SendEnd, SendFailed, type SendProgress } from "./jobs.js";
import { findSource, type FoundSource, type OpenedSource, type SourceDeps } from "./sources.js";
import { addressProblem, type SandboxWay, sendHere, sendToContact, sendToSandbox } from "./targets.js";

// `sends.*`: what "Send to…" starts, lists and stops. What the caller may not read or send to is refused before a job is
// made, so it is said where they pressed; what goes wrong after is the job's own to say.

export type SendsRoutesDeps = SourceDeps & Pick<Services, "sends" | "s2sIdentity" | "config"> & Parameters<typeof messagesDepsOf>[0];

const actorOf = (context: OrpcContext): string => context.identity?.email.toLowerCase() ?? "";

// What the audit log keeps of one: where the files went, and which computer they were read off.
const placeOf = (to: SendTarget): string => (to.kind === "here" ? DOWNLOADS_FOLDER : to.kind === "sandbox" ? new URL(to.url).host : to.contact);
const fromOf = (source: SendSource): string => (source.kind === "computer" ? source.computer : source.kind);

const sandboxWay = (services: Pick<Services, "s2sIdentity" | "config">): SandboxWay => ({
    fetch: async (url, init) => fetch(url, init),
    hostProblem: daemonAddressing(services.config).problem,
    sender: async () => (await services.s2sIdentity.document()).name,
});

export const createSendsRoutes = (services: SendsRoutesDeps, way: SandboxWay = sandboxWay(services)) => {
    const i = implement(sendsContract).$context<OrpcContext>();
    const messages = messagesDepsOf(services);

    // Settles that this caller may send there; an ORPC refusal where not.
    const allowed = async (context: OrpcContext, to: SendTarget, files: number): Promise<void> => {
        if (to.kind === "here") {
            if (!fenceOpens(callerEditFence(context.actor.reach), DOWNLOADS_FOLDER)) {
                throw refusedWith(403, "Downloads is outside your access to this sandbox.");
            }
            return;
        }
        if (to.kind === "sandbox") {
            const problem = addressProblem(way, to.url);
            if (problem !== undefined || to.passes.length !== files) {
                throw refusedWith(400, problem ?? "a pass is needed for each file");
            }
            return;
        }
        const [asker, row] = await Promise.all([askerOf(messages.askers, context), services.s2s.contacts.get(to.contact)]);
        // An agent sends through `contacts`, which the owner's rules weigh (send-guard.ts); this is a person's press.
        if (asker.kind !== "person" || row === undefined || !mayUse(asker, row.scope)) {
            throw refusedWith(404, `no contact ${to.contact} you may send to here`);
        }
    };

    const deliver = async (context: OrpcContext, to: SendTarget, sources: readonly OpenedSource[], progress: SendProgress): Promise<SendEnd> => {
        switch (to.kind) {
            case "here":
                return sendHere(services.workspace.root, sources, progress, callerEditFence(context.actor.reach) !== undefined);
            case "sandbox":
                return sendToSandbox(way, to, sources, progress);
            case "contact":
                return sendToContact(
                    {
                        large: services.s2s.large,
                        historyRoot: services.config.historyRoot,
                        now: Date.now,
                        send: async ({ contact, text, thread, subject, replyTo, chat }, carried) =>
                            sendAs(
                                services.s2s,
                                messages,
                                await askerOf(messages.askers, context),
                                { to: contact, text, thread, subject, replyTo, chat, files: [] },
                                carried,
                            ),
                    },
                    to,
                    sources,
                    progress,
                );
        }
    };

    const carry = async (context: OrpcContext, to: SendTarget, found: readonly FoundSource[], progress: SendProgress): Promise<SendEnd> => {
        const opened: OpenedSource[] = [];
        try {
            for (const source of found) {
                opened.push(await source.open(progress.signal));
            }
            const large = opened.find(({ size }) => size > SEND_FILE_BYTES_MAX);
            if (large !== undefined) {
                throw new SendFailed(`${large.name} is larger than 10 GB, the most one file may be.`);
            }
            progress.sized(opened.reduce((sum, { size }) => sum + size, 0));
            return await deliver(context, to, opened, progress);
        } finally {
            for (const source of opened) {
                await source.done?.();
            }
        }
    };

    return {
        list: i.list.handler(({ context }) => ({ sends: services.sends.list(actorOf(context)) })),
        start: i.start.handler(async ({ input, context }) => {
            await allowed(context, input.to, input.sources.length);
            const found: FoundSource[] = [];
            for (const source of input.sources) {
                found.push(await findSource(services, context, source));
            }
            noteAudit({
                target: placeOf(input.to),
                details: { files: found.map(({ name }) => name), from: [...new Set(input.sources.map(fromOf))] },
            });
            return services.sends.start(
                actorOf(context),
                found.map(({ name }) => name),
                async (progress) => carry(context, input.to, found, progress),
            );
        }),
        stop: i.stop.handler(({ input, context }) => {
            if (!services.sends.stop(actorOf(context), input.id)) {
                throw refusedWith(404, "that send is over, or is not yours");
            }
            return { ok: true as const };
        }),
    };
};
