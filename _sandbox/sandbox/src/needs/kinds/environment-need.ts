import type { EnvironmentNeed, Need, NeedAsk, NeedSubject } from "@intentic/sandbox-contract/schemas/needs";
import type { Answered, AskContext, Gone, Met, NeedKindHandler, Resolved } from "../need-kinds.js";
import { opt } from "../../opt.js";
import type { ToolStanding } from "../../environment/environment.js";

// A tool the agent needs in the sandbox image (docs/architecture/needs.md): its steps filed as a draft on the main tree
// at once, a card in the chat that asked, one tool approved at a time, and the conversation continued when the running
// container is the one built from that approval.

export interface EnvironmentNeedDeps {
    readonly propose: (tool: string, steps: string) => Promise<{ readonly file: string } | { readonly problem: string }>;
    readonly approve: (tool: string) => Promise<{ readonly hash: string | undefined } | { readonly problem: string }>;
    readonly reject: (tool: string) => Promise<void>;
    // Where the tool stands now (environment.ts toolStanding): built into the running container, a draft still waiting,
    // approved and waiting for a rebuild, or gone.
    readonly standing: (subject: EnvironmentNeed) => Promise<ToolStanding>;
    // The overlay composed now, for a tool found already approved when its card is answered.
    readonly composedHash: () => Promise<string | undefined>;
    // (2026-12-02) After a yes the owner's guardrails gave (`capabilities.proposals`): puts the overlay of `hash` on the
    // running container the way their `sandbox.restart` answer says, and answers what the agent is told happens next.
    // Absent: the rebuild waits for a person, as after a person's Approve.
    readonly rebuildUnasked?: (hash: string | undefined) => Promise<string | undefined>;
}

// What the agent is told after the guardrails' yes when nothing here rebuilds by itself.
export const REBUILD_WAITS =
    "It reaches this container with a rebuild, which restarts the sandbox and waits for the owner's Rebuild press. Carry on with what does not need it; this conversation is continued once the rebuilt container has it.";

const metFor = (tool: string): Met => ({
    result: `${tool} is in the sandbox image now: this container was rebuilt with it.`,
    use: [`Use ${tool} directly; nothing needs installing again.`],
});

const goneFor = (tool: string): string =>
    `${tool} was turned down or taken out on the Environment card, so it will not be added; ask again with \`environment propose\` if it is still needed.`;

export const environmentNeed = (deps: EnvironmentNeedDeps): NeedKindHandler => {
    const resolve = async (ask: NeedAsk, _context: AskContext): Promise<Resolved> => {
        if (ask.kind !== "environment") {
            return { kind: "refused", code: "invalid", message: "Not an environment ask." };
        }
        const filed = await deps.propose(ask.tool, ask.steps);
        if ("problem" in filed) {
            return { kind: "refused", code: "invalid_steps", message: `Nothing was proposed: ${filed.problem}.` };
        }
        const subject: EnvironmentNeed = { kind: "environment", tool: ask.tool, steps: ask.steps.trim() };
        return { kind: "raise", subject, title: `Add ${ask.tool} to the sandbox image` };
    };

    const subjectOf = (need: Need): EnvironmentNeed | undefined => (need.subject.kind === "environment" ? need.subject : undefined);

    return {
        resolve,
        // Met by any rebuild whose overlay carries the tool, however it was approved (this card, the Environment card's
        // Approve all, one approval among several before one rebuild); declined when it was turned down or taken out
        // somewhere else, rather than offering an Approve that has nothing left to approve.
        check: async (need): Promise<Met | Gone | undefined> => {
            const subject = subjectOf(need);
            if (subject === undefined) {
                return undefined;
            }
            const standing = await deps.standing(subject);
            if (standing === "built") {
                return metFor(subject.tool);
            }
            return standing === "gone" ? { gone: goneFor(subject.tool) } : undefined;
        },
        answer: async (need, answer, by) => {
            const subject = subjectOf(need);
            if (subject === undefined || answer.kind !== "approve") {
                return { refused: "An environment proposal is answered by approving it, or declined." };
            }
            // Approved into the overlay; met once a rebuild puts it on the running container. A person's yes leaves the
            // rebuild to the card's Rebuild; the guardrails' starts it as their `sandbox.restart` answer says.
            const working = async (hash: string | undefined): Promise<Answered> => {
                const next = { ...subject, ...opt("approvedHash", hash) };
                return by.guardrails === true
                    ? { status: "working", subject: next, note: (await deps.rebuildUnasked?.(hash)) ?? REBUILD_WAITS }
                    : { status: "working", subject: next };
            };
            // Answered already somewhere else: the card catches up instead of refusing "no draft is waiting".
            const standing = await deps.standing(subject);
            if (standing === "built") {
                return { status: "met", ...metFor(subject.tool) };
            }
            if (standing === "gone") {
                return { status: "declined", result: goneFor(subject.tool) };
            }
            if (standing === "approved") {
                return working(await deps.composedHash());
            }
            const approved = await deps.approve(subject.tool);
            if ("problem" in approved) {
                return { refused: `It cannot be approved: ${approved.problem}.` };
            }
            return working(approved.hash);
        },
        declined: async (need) => {
            const subject = subjectOf(need);
            if (subject !== undefined) {
                await deps.reject(subject.tool);
            }
        },
        nextTurn: () => false,
        key: (subject: NeedSubject) => (subject.kind === "environment" ? subject.tool.toLowerCase() : ""),
    };
};
