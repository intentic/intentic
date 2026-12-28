import { familyRootOf } from "../../auth/principal.js";
import type { Services } from "../../composition.js";
import type { TaskBook } from "../task-book.js";

/* WHICH CONTACT'S TASK A TURN WORKS ON (2026-12-20): a message a task's own conversation sends to the contact that
 * handed it the task is bound to that task (`task` on the message), so the asking side files its files under the task and
 * its report names them (contact-children.ts heardFiles). Before, a task had only its closing words to give back: on
 * 2026-12-20 shinobi-society's clips for honey-g3q5 went through a branch pushed to GitHub after `devices copy`, a share
 * link, a public folder and a send from an operating shell had each failed. */

export interface TaskOfTurnDeps {
    readonly contactTasks: Pick<TaskBook, "ownerOf">;
    // Who started a conversation (its entry's `startedBy`): how a subagent names the conversation that spawned it.
    readonly startedBy: (conversationId: string) => string | undefined;
}

export interface TurnTask {
    // The contact that handed the task over, by its id here, and its own request id for the task.
    readonly contact: string;
    readonly requestId: string;
}

/** The contact's task a turn works on: its conversation's own, or, for a subagent the task spawned, its family root's. */
export const taskOfTurn = async (deps: TaskOfTurnDeps, conversationId: string): Promise<TurnTask | undefined> => {
    const owned = await deps.contactTasks.ownerOf(familyRootOf(deps.startedBy, conversationId));
    return owned === undefined ? undefined : { contact: owned.id, requestId: owned.task.requestId };
};

/** The same, read off this daemon: its contacts' tasks, and its registry's word on who started a conversation. */
export const taskOfTurnIn =
    (services: Pick<Services, "contactTasks" | "agents">) =>
    (conversationId: string): Promise<TurnTask | undefined> =>
        taskOfTurn({ contactTasks: services.contactTasks, startedBy: (id) => services.agents.entry(id)?.identity.startedBy }, conversationId);
