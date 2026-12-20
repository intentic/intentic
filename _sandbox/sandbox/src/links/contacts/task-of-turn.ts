import { familyRootOf } from "../../auth/principal.js";
import type { PersonTasksStore } from "../person-tasks-store.js";
import type { ContactTasksStore } from "./contact-tasks-store.js";
import { CONTACT_ROUTE_PREFIX } from "./taking.js";

/* WHICH CONTACT'S TASK A TURN WORKS ON (2026-12-20): a message a task's own conversation sends to the contact that
 * handed it the task is bound to that task (`task` on the message), so the asking side files its files under the task and
 * its report names them (contact-children.ts heardFiles). Before, a task had only its closing words to give back: on
 * 2026-12-20 shinobi-society's clips for honey-g3q5 went through a branch pushed to GitHub after `devices copy`, a share
 * link, a public folder and a send from an operating shell had each failed. */

export interface TaskOfTurnDeps {
    readonly contactTasks: Pick<ContactTasksStore, "linkOf">;
    readonly personTasks: Pick<PersonTasksStore, "ownerOf">;
    // Who started a conversation (its entry's `startedBy`): how a subagent names the conversation that spawned it.
    readonly startedBy: (conversationId: string) => string | undefined;
}

export interface TurnTask {
    // The contact that handed the task over, by its id here, and its own request id for the task.
    readonly contact: string;
    readonly requestId: string;
}

/**
 * The contact's task a turn works on: its conversation's own, or, for a subagent the task spawned, its family root's. A
 * sandbox-scoped contact's task is in the contacts' task book, a person-scoped one's in the person tasks', keyed
 * `contact:<id>`. Undefined for any other conversation.
 */
export const taskOfTurn = async (deps: TaskOfTurnDeps, conversationId: string): Promise<TurnTask | undefined> => {
    const at = familyRootOf(deps.startedBy, conversationId);
    const sandbox = await deps.contactTasks.linkOf(at);
    if (sandbox !== undefined) {
        return { contact: sandbox.linkId, requestId: sandbox.task.requestId };
    }
    const person = await deps.personTasks.ownerOf(at);
    return person?.key.from.startsWith(CONTACT_ROUTE_PREFIX) === true
        ? { contact: person.key.from.slice(CONTACT_ROUTE_PREFIX.length), requestId: person.task.requestId }
        : undefined;
};
