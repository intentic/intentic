import type { Services } from "../../composition.js";
import { onLinkTaskStatusNudge } from "../link-task-status-wait.js";
import { rosterReader } from "../../auth/members/member-caller.js";
import type { TaskList } from "../task-book.js";
import { type LinkServices, linkTaskDepsOf, NO_ORIGIN, noteLinkFamilyMoved, noteLinkTurnSettled, noteLinkTurnStarted, startUnstartedTasks } from "../link-tasks.js";
import { registerAskingKinds } from "../../s2s/tasks/asking.js";
import { createTaskPusher } from "./task-push.js";
import { contactOriginOf, contactStatusOf, registerTakingKinds, type TakingDeps } from "./taking.js";

/* TASKS BETWEEN CONTACTS, wired to this daemon (2026-11-27): the taking side's
 * kinds (taking.ts) over the contacts' task book, the status each pushes back (task-push.ts), the asking side's
 * `task.update` and late refusals (asking.ts), the turns' own endings moving a contact's task, and at boot every task
 * filed but never started started, and every status pushed again. Registered before the outbox starts draining, so no answer
 * from before a restart goes unheard. */

export type ContactTaskServices = LinkServices &
    Pick<Services, "s2s" | "contactTasks" | "contactSends" | "linkedChildren" | "events" | "ownerEmail" | "members" | "agents">;

/** The taking side's task code off the daemon's services, over the contacts' book. */
export const takingCodeOf = (services: ContactTaskServices): Pick<TakingDeps, "link" | "personOf"> => ({
    link: linkTaskDepsOf(services, services.contactTasks),
    personOf: async (email) => (await rosterReader(() => services)()).callerOf(email),
});

/** Starts both sides of contacts' tasks; answers the stop. */
export const startContactTasks = (services: ContactTaskServices): (() => void) => {
    const { logger } = services;
    const code = takingCodeOf(services);
    const pusher = createTaskPusher({
        contacts: services.s2s.contacts,
        book: services.contactTasks,
        status: (row, task) => contactStatusOf(code, row, task),
        outbox: services.s2s.outbox,
        now: Date.now,
        logger,
    });
    const deps: TakingDeps = { ...code, hear: services.s2s.hear, push: pusher.push };
    const book = { links: code.link.links, logger };
    const entryOf = (id: string) => services.agents.entry(id)?.identity;
    const familyMoved = (conversationId: string): void => noteLinkFamilyMoved(entryOf, conversationId);
    const stops = [
        registerTakingKinds(services.s2s.kinds, deps),
        registerAskingKinds(services.s2s.kinds, services.s2s.outbox, services.contactSends, services.linkedChildren, services.s2s.onHeard),
        onLinkTaskStatusNudge(pusher.nudge),
        // A run parking on a card is nudged by the daemon's one subscription (noteLinkTurnAwaiting reads no book).
        services.events.subscribe("run.settled", (settled) => noteLinkTurnSettled(book, settled)),
        services.events.subscribe("run.started", (started) => noteLinkTurnStarted(book, started)),
        // What its state does not say: its subagents coming and going, and its work landing or held off.
        services.events.subscribe("run.began", ({ conversationId }) => familyMoved(conversationId)),
        services.events.subscribe("run.settled", ({ conversationId }) => familyMoved(conversationId)),
        services.conversations.observe((conversationId, event) => {
            if (event.kind === "turn-not-coming") {
                familyMoved(conversationId);
            }
        }),
        services.events.subscribe("workspace", (event) => {
            if (event.event === "agent.landed") {
                familyMoved(event.agentId);
            }
        }),
        pusher.start(),
    ];
    // Each under its contact's grant as it is now; one whose contact is gone, or no longer granted tasks, fails instead.
    const originOf = async ({ id }: TaskList) => {
        const row = await services.s2s.contacts.get(id);
        return row === undefined ? NO_ORIGIN : contactOriginOf(code.personOf, row);
    };
    void startUnstartedTasks(code.link, originOf).catch((error: Error) => logger.warn({ err: error }, "contact: tasks filed before a restart not started"));
    void pusher.resume().catch((error: Error) => logger.warn({ err: error }, "contact: task statuses not pushed after a restart"));
    return () => {
        for (const stop of stops) {
            stop();
        }
    };
};
