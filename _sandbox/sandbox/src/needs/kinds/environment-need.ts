import type { AppManager, NixCoverage,EnvironmentNeed } from "@intentic/sandbox-contract/schemas/environment";
import type { Need, NeedAsk, NeedSubject } from "@intentic/sandbox-contract/schemas/needs";
import type { Answered, AskContext, Gone, Met, NeedKindHandler, Resolved } from "../need-kinds.js";
import { opt } from "../../opt.js";
import { type AppDeclaration, appProblem, appSteps } from "../../environment/apps/apps.js";
import type { ToolStanding } from "../../environment/environment.js";
import { uncoveredOf } from "../../environment/nix/nix-coverage.js";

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
    // Apps installed by name (environment/apps/apps.ts): recorded in the runtime-install ledger as asked for by this
    // conversation, where their steps stand, and taking them back out.
    readonly declareApp: (manager: AppManager, name: string, conversationId: string) => Promise<void>;
    readonly appDeclaration: (name: string) => Promise<AppDeclaration | undefined>;
    readonly removeApp: (name: string) => Promise<void>;
    // A hand-written block retired for the Nix profile (`environment retire`, environment/nix/nix-coverage.ts): its
    // approved steps by its exact name, what every block gives against what the profile gives, the attributes the
    // workspace declares, and taking the block out (the Environment card's own removal).
    readonly approvedBlock: (name: string) => Promise<string | undefined>;
    readonly coverage: () => Promise<NixCoverage>;
    readonly declaredNix: () => Promise<readonly string[]>;
    readonly retire: (block: string) => Promise<void>;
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

const removedFor = (tool: string): Met => ({
    result: `${tool} is out of the sandbox image's steps: the next rebuild leaves it out.`,
    use: [`Install ${tool} again with \`environment install ${tool}\` if it is needed after all.`],
});

const retiredFor = (tool: string, note?: string): Met => ({
    result:
        `${tool} is out of the sandbox image's steps: the Nix profile gives what it gave, and the next rebuild leaves it out. ` +
        `Until then the image's copy still runs wherever it sits ahead of the profile on PATH (/usr/local/bin, a directory its ENV PATH added).${ 
        note === undefined ? "" : ` ${note}`}`,
    use: ["Use the profile's commands; `environment nix list` shows what it carries."],
});

const refused = (code: string, message: string): Resolved => ({ kind: "refused", code, message });

const listed = (names: readonly string[]): string => names.join(", ");

// RETIRING A HAND-WRITTEN BLOCK FOR THE NIX PROFILE (2026-12-09). Taking out steps someone wrote stays the owner's call,
// on a card like adding them (or the guardrails' yes), but an agent may ask once the profile demonstrably stands in for
// them: every attribute it names declared and in the current generation, and every command and variable the block gives
// (nix-coverage.ts) given by the profile too, or named in `without` on purpose. Anything else is refused with what is
// missing, and nothing is filed.
const resolveRetirement = async (deps: EnvironmentNeedDeps, block: string, replacedBy: readonly string[], without: readonly string[]): Promise<Resolved> => {
    const steps = await deps.approvedBlock(block);
    if (steps === undefined) {
        return refused(
            "not_approved",
            `No approved block of the sandbox image is named "${block}": \`environment retire --check\` lists them. A step still waiting on its card is declined there instead.`,
        );
    }
    const coverage = await deps.coverage();
    const built = coverage.profile?.packages;
    if (built === undefined) {
        return refused("no_profile", "This sandbox has no Nix profile to stand in for it yet: `environment nix add` the packages that replace it first.");
    }
    const declared = await deps.declaredNix();
    const missing = replacedBy.filter((attr) => !declared.includes(attr) || !built.includes(attr));
    if (missing.length > 0) {
        return refused(
            "not_in_profile",
            `${listed(missing)} ${missing.length === 1 ? "is" : "are"} not declared and built in the Nix profile: \`environment nix add ${missing.join(" ")}\` first, then ask again.`,
        );
    }
    const entry = coverage.blocks.find((each) => each.block === block);
    const uncovered = entry === undefined ? [] : uncoveredOf(entry);
    const left = uncovered.filter((name) => !without.includes(name));
    if (entry !== undefined && left.length > 0) {
        const commands = entry.commands.filter((command) => left.includes(command.name)).map((command) => `${command.name} (${command.at ?? "?"})`);
        const variables = entry.variables.filter((variable) => left.includes(variable.name)).map((variable) => variable.name);
        const gives = [commands.length > 0 ? `commands ${listed(commands)}` : "", variables.length > 0 ? `variables ${listed(variables)}` : ""].filter(Boolean);
        return refused(
            "not_covered",
            `${block} gives what the Nix profile does not: ${gives.join("; ")}. Nothing was filed. Add the packages that give them (\`environment nix add …\`) and ask again, ` +
                `or, where the workspace does without one or the base image has it anyway, name it in --without ${left.join(",")} and say why in --why.`,
        );
    }
    const accepted = uncovered.filter((name) => without.includes(name));
    const subject: EnvironmentNeed = { kind: "environment", tool: block, steps: steps.trim(), remove: true, replacedBy: [...replacedBy], ...opt("without", accepted.length > 0 ? accepted : undefined) };
    return { kind: "raise", subject, title: `Move ${block} from the sandbox image to its Nix profile` };
};

// An app installed by name: the daemon writes its steps, files them like any proposal, and marks the ledger.
const resolveApp = async (deps: EnvironmentNeedDeps, manager: AppManager, tool: string, context: AskContext): Promise<Resolved> => {
    const problem = appProblem(manager, tool);
    if (problem !== undefined) {
        return refused("invalid", `Nothing was proposed: ${problem}.`);
    }
    const steps = appSteps(manager, tool);
    const filed = await deps.propose(tool, steps);
    if ("problem" in filed) {
        return refused("invalid_steps", `Nothing was proposed: ${filed.problem}.`);
    }
    await deps.declareApp(manager, tool, context.conversationId);
    const subject: EnvironmentNeed = { kind: "environment", tool, steps: steps.trim(), app: manager };
    return { kind: "raise", subject, title: `Add ${tool} to the sandbox image` };
};

// Taking an app back out: a draft nobody approved yet is simply withdrawn; approved steps are the owner's, so
// taking them out is a card like adding them was (or the guardrails' yes).
const resolveRemoval = async (deps: EnvironmentNeedDeps, manager: AppManager, tool: string): Promise<Resolved> => {
    const declared = await deps.appDeclaration(tool);
    if (declared === undefined) {
        return { kind: "met", message: `${tool} is not among the sandbox image's steps, so no rebuild brings it back.` };
    }
    if (!declared.app) {
        return refused(
            "not_an_app",
            `${tool}'s steps in the image were not written by \`environment install\`, so they are not taken out this way: the owner removes them on the Environment card (Remove from environment), or, once the Nix profile gives what they did, \`environment retire ${tool} --by <attr>\` asks for it.`,
        );
    }
    if (declared.standing === "proposed") {
        await deps.removeApp(tool);
        return { kind: "met", message: `${tool}'s proposal is withdrawn: nobody had approved it, so the image never had it.` };
    }
    const subject: EnvironmentNeed = { kind: "environment", tool, steps: declared.steps.trim(), app: manager, remove: true };
    return { kind: "raise", subject, title: `Take ${tool} out of the sandbox image` };
};

// Steps proposed for the image's custom section, filed as their draft.
const resolveSteps = async (deps: EnvironmentNeedDeps, tool: string, steps: string | undefined): Promise<Resolved> => {
    if (steps === undefined) {
        return refused("invalid", "Send the steps to propose, or `app` for an app installed by name.");
    }
    const filed = await deps.propose(tool, steps);
    if ("problem" in filed) {
        return refused("invalid_steps", `Nothing was proposed: ${filed.problem}.`);
    }
    const subject: EnvironmentNeed = { kind: "environment", tool, steps: steps.trim() };
    return { kind: "raise", subject, title: `Add ${tool} to the sandbox image` };
};

// One environment ask to its card, or why not: a tool's steps, an app by name or its removal, a retirement for the Nix profile.
const resolveAsk =
    (deps: EnvironmentNeedDeps) =>
    async (ask: NeedAsk, context: AskContext): Promise<Resolved> => {
        if (ask.kind !== "environment") {
            return refused("invalid", "Not an environment ask.");
        }
        if (ask.remove === true && ask.replacedBy !== undefined) {
            return ask.app === undefined && ask.steps === undefined
                ? resolveRetirement(deps, ask.tool, ask.replacedBy, ask.without ?? [])
                : refused("invalid", "A retirement names the block and the attributes that replace it, not steps or an app.");
        }
        if (ask.app !== undefined) {
            if (ask.steps !== undefined) {
                return refused("invalid", "An app's steps are the daemon's to write: send `app` or `steps`, not both.");
            }
            return ask.remove === true ? resolveRemoval(deps, ask.app, ask.tool) : resolveApp(deps, ask.app, ask.tool, context);
        }
        return resolveSteps(deps, ask.tool, ask.remove === true ? undefined : ask.steps);
    };

export const environmentNeed = (deps: EnvironmentNeedDeps): NeedKindHandler => {
    const subjectOf = (need: Need): EnvironmentNeed | undefined => (need.subject.kind === "environment" ? need.subject : undefined);

    return {
        resolve: resolveAsk(deps),
        // Met by any rebuild whose overlay carries the tool, however it was approved (this card, the Environment card's
        // Approve all, one approval among several before one rebuild); declined when it was turned down or taken out
        // somewhere else, rather than offering an Approve that has nothing left to approve.
        check: async (need): Promise<Met | Gone | undefined> => {
            const subject = subjectOf(need);
            if (subject === undefined) {
                return undefined;
            }
            if (subject.remove === true && subject.replacedBy !== undefined) {
                return (await deps.approvedBlock(subject.tool)) === undefined ? retiredFor(subject.tool) : undefined;
            }
            if (subject.remove === true) {
                return (await deps.appDeclaration(subject.tool)) === undefined ? removedFor(subject.tool) : undefined;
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
            // Out of the overlay at once: the profile already stands in for it, so nothing breaks meanwhile. The rebuild is
            // what takes the image's copy away, the card's Rebuild after a person's yes, started as for an addition after
            // the guardrails'.
            if (subject.remove === true && subject.replacedBy !== undefined) {
                await deps.retire(subject.tool);
                const note = by.guardrails === true ? await deps.rebuildUnasked?.(await deps.composedHash()) : undefined;
                return { status: "met", ...retiredFor(subject.tool, note) };
            }
            // Out of the overlay at once; the container already lost it when the app was removed, so nothing waits on a
            // rebuild, which only stops bringing it back.
            if (subject.remove === true) {
                await deps.removeApp(subject.tool);
                return { status: "met", ...removedFor(subject.tool) };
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
            // A removal turned down leaves the app's approved steps where they are.
            if (subject !== undefined && subject.remove !== true) {
                await deps.reject(subject.tool);
            }
        },
        nextTurn: () => false,
        // A removal is its own question: it must not be read as the same ask as the install it undoes.
        key: (subject: NeedSubject) => (subject.kind !== "environment" ? "" : `${subject.remove === true ? "remove:" : ""}${subject.tool.toLowerCase()}`),
    };
};
