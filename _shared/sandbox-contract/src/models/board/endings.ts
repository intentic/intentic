import { type AudienceFacts, heardBy, type Reader } from "../../schemas/agent-people.js";
import { supervisorIdOf } from "../agent-lanes.js";
import { runStackOf, type StackMember } from "../agent-stack.js";
import { personsSession } from "../agent-standing.js";

// WHO A CONVERSATION'S ENDINGS ANSWER TO, DECIDED ONCE (2026-12-26). places.ts says what waits on a reader; this says whose
// news a finished turn is. Until then the tab's chime, a phone's push, the card's corner and Next Chat That Needs You each
// put it together from the record's fields, a missing one read as "a person sent it", and each a little differently. An
// extension's run names the person it runs for and carries no automation, so main's CI repair rang as a turn its reader
// had sent; a review the reader opened on a card told their phone and not their screen; and the shortcut walked 44
// finished chats on a board where not one was the reader's (33 subagents, 11 runs). Whatever tells somebody that a turn
// ended asks here, and a new way of opening a conversation is given its answer here.

/**
 * `reader`: a person sends its turns, and hears how they end. `agent`: another conversation supervises it, is told how it
 * ended and answers for it. `run`: one run of an automation or of an extension's job, a routine nobody waits up for.
 * `workflow`: a step of a workflow's run, read through that run.
 */
export type AnswersTo = "reader" | "agent" | "run" | "workflow";

/**
 * A person wrote the words its last turn answers: `sent`, they started it, or `steered`, they joined one already running.
 */
export const TYPED_BY = ["sent", "steered"] as const;
export type TypedBy = (typeof TYPED_BY)[number];

/** What says who opened a conversation; a roster card and a stored record both carry it. */
export interface OpenedFacts extends Pick<StackMember, "id" | "origin" | "extension"> {
    readonly startedBy?: string | undefined;
    readonly fresh?: Parameters<typeof supervisorIdOf>[0]["fresh"];
    readonly workflow?: object | undefined;
    /** How a person had a hand in its last turn, off the daemon's record; no card says it. */
    readonly typed?: TypedBy | undefined;
}

/**
 * Who `agent`'s endings answer to. `hears`: whether that conversation is there to hear it; a subagent whose parent is gone
 * or filed away has nobody but its reader. A review or a test a person opened on somebody's work is theirs, although it
 * hangs under the card it judges (personsSession). So is a turn they sent themselves in a subagent's own chat or in an
 * automation's or an extension's: a parent is not told of one (the daemon's subagents/child-report.ts), and nobody else
 * waits for it. Joining a subagent's turn leaves it its parent's, who still gets the report.
 */
export const answersTo = (agent: OpenedFacts, hears: (id: string) => boolean): AnswersTo => {
    if (agent.workflow !== undefined) {
        return "workflow";
    }
    if (agent.typed === "sent") {
        return "reader";
    }
    const supervisor = personsSession(agent) ? undefined : supervisorIdOf(agent);
    if (supervisor !== undefined && hears(supervisor)) {
        return "agent";
    }
    return runStackOf(agent) === undefined || agent.typed === "steered" ? "reader" : "run";
};

/** Whether a turn of `agent`'s that ended well is news to this reader: theirs to wait on, and not turned off. */
export const endingHeard = (agent: OpenedFacts & AudienceFacts, reader: Reader, hears: (id: string) => boolean): boolean =>
    answersTo(agent, hears) === "reader" && heardBy(agent, reader, "finished");
