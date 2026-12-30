import { experimentArm } from "@intentic/agent-context/experiments";
import type { SkillTrial } from "@intentic/sandbox-contract/schemas/results";
import type { Services } from "../composition.js";
import { rootConversationOf } from "../conversations/people/root-conversation.js";
import { liveRunOf } from "../conversations/actor/conversation-holdings.js";
import { speaksOfSkill, typedByPerson, workOf } from "./persons-work.js";
import { recordSkillUses } from "../store/skills/skill-uses.js";
import { readResultLedger, recordReach, recordSkillsHad, trialKey } from "./result-ledger.js";
import { trialReading } from "./result-tally.js";

/* HOLDING A SKILL UNDER TEST OUT OF HALF THE CONVERSATIONS THAT REACH FOR IT (2026-12-30).

   Which skills help cannot be read off who loaded them: of 26 conversations here that changed the editor's interface, all 26
   had loaded `house-ui`, so there was no work without it to compare. A test makes that half.

   THE DRAW IS MADE AT THE DOOR, when an agent first reaches for the skill, and not as the conversation opens. Both halves
   are then conversations that wanted it, alike in everything but the answer they got; drawn at the start, most of either
   half would be work the skill has nothing to do with, and the difference would drown in it. The skill stays listed in both,
   so what is measured is its text and not its one line.

   A conversation is out of the test, and simply given the skill, where a person's words speak of it or of skills at all (they
   asked for it, or the work is on the skill itself), where it began before the test did (it may have read it already), where
   nobody would say how it turned out, and once the test has its answer. The words are read before the draw is written, so
   that rule falls on both halves alike. Said later on, the skill is given from then on and the conversation stays counted in
   the half it was drawn into: moved over, every one a person was unhappy enough to ask for it in would leave the held half.

   A subagent shares its root's draw (rootConversationOf), or a parent would be told of the rules its child was refused.

   The Claude Code loop only, whose hook sees a call before it runs (skill-trial-hooks.ts). On any other loop the skill is
   given and nothing is drawn. A runner has no ledger to file a draw in, so there too it is given. */

export type SkillTrialsDeps = Pick<Services, "agents" | "config" | "conversations" | "logger" | "runnerParent" | "sandboxSettings" | "transcripts">;

// The share of the conversations that reach for it a test holds the skill out of. Half gets to an answer soonest.
const HELD_OUT = 0.5;

const saidToIt = async (deps: SkillTrialsDeps, id: string): Promise<string> =>
    [...(await deps.transcripts.rows({ id })), ...(liveRunOf(deps.conversations, id)?.rows ?? [])]
        .filter(typedByPerson)
        .map(({ text }) => text)
        .join("\n");

// `draw` where the agent stands at the door now; read back afterwards, a conversation nobody drew is in neither half.
const heldOut = async (deps: SkillTrialsDeps, conversationId: string, trial: SkillTrial, draw: boolean): Promise<boolean> => {
    const { historyRoot } = deps.config;
    const root = rootConversationOf(deps.agents.entry(conversationId), (id) => deps.agents.entry(id));
    const entry = root === undefined ? undefined : deps.agents.entry(root);
    if (root === undefined || entry === undefined || workOf(entry) === undefined || entry.identity.forkedFrom !== undefined || entry.createdAt < Date.parse(trial.since)) {
        return false;
    }
    if (speaksOfSkill(await saidToIt(deps, root), trial.skill)) {
        return false;
    }
    const ledger = await readResultLedger(historyRoot);
    const drawn = ledger.conversations[root]?.trials?.[trialKey(trial)];
    if (drawn !== undefined || !draw || trialReading(ledger, trial).outcome !== "running") {
        return drawn?.held === true;
    }
    return (await recordReach(historyRoot, root, trial, !experimentArm(`skill:${trialKey(trial)}`, root, HELD_OUT))).held;
};

const heldOf = async (deps: SkillTrialsDeps, conversationId: string, skills: readonly string[], draw: boolean): Promise<readonly string[]> => {
    if (skills.length === 0 || deps.config.historyRoot === "" || deps.runnerParent.current !== undefined) {
        return [];
    }
    try {
        const { skillTrials } = await deps.sandboxSettings.get();
        const held: string[] = [];
        for (const trial of skillTrials.filter(({ skill }) => skills.includes(skill))) {
            if (await heldOut(deps, conversationId, trial, draw)) {
                held.push(trial.skill);
            }
        }
        return held;
    } catch (error) {
        deps.logger.warn({ err: error, conversationId, skills }, "skills: a test's half could not be read, the skill was given");
        return [];
    }
};

/** Of the skills a call would load, the ones this conversation goes without, drawn now where it never reached for one before.
 *  A skill whose test cannot be read is given. */
export const skillsHeldOut = (deps: SkillTrialsDeps, conversationId: string, skills: readonly string[]): Promise<readonly string[]> => heldOf(deps, conversationId, skills, true);

/** What a settled turn's calls loaded, counted: a use of each skill it had, and that its conversation had it. A call that was
 *  refused is still a call in the turn's frames, so what is held out is taken off here. */
export const recordTurnSkills = async (deps: SkillTrialsDeps, conversationId: string, loaded: readonly string[]): Promise<void> => {
    const { historyRoot } = deps.config;
    const held = await heldOf(deps, conversationId, loaded, false);
    const had = loaded.filter((skill) => !held.includes(skill));
    await recordSkillUses(historyRoot, had);
    const root = rootConversationOf(deps.agents.entry(conversationId), (id) => deps.agents.entry(id));
    if (root !== undefined && deps.runnerParent.current === undefined && workOf(deps.agents.entry(root)) !== undefined) {
        await recordSkillsHad(historyRoot, root, had);
    }
};
