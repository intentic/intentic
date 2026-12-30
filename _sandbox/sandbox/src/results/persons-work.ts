import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { spokenByPerson } from "@intentic/sandbox-contract/schemas/speaker";
import { type Person, personAsking } from "../conversations/people/participation.js";
import type { PersistedAgent } from "../conversations/registry/agents-store.js";

// Which conversations have a result to speak of, and whose words say it. A result is had by a person, so only by a
// conversation one started: an automation's, an extension's or a program's has nobody who would come back and say it was wrong.

type Started = Pick<PersistedAgent, "identity" | "social" | "seal">;

/** Who a conversation's result is for; undefined where nobody's, or where it is private and no reading of it is kept. A
 *  home conversation runs for as long as its owner does, so it never turns out one way. */
export const workOf = (entry: Started | undefined): Person | undefined => {
    if (entry === undefined || entry.seal !== undefined || entry.identity.home === true || entry.identity.origin !== undefined || entry.identity.extension !== undefined) {
        return undefined;
    }
    return personAsking(entry.identity.startedBy, entry.social.owner);
};

/** Whether a person typed this row, as against the sandbox or an agent speaking in their place. */
export const typedByPerson = (row: TranscriptRow): boolean => row.role === "user" && spokenByPerson(row.speaker) && row.errand === undefined;

const LITERAL = /[^\p{L}\p{N}]/gu;
// A name of two words or more is its own, however it is joined ("house-ui", "house ui", "/house-ui"). A name of one is an
// ordinary word too ("motion", "voice"), so it counts only written as a name: after a slash, or in quotes.
const spelled = (skill: string): RegExp => {
    const words = skill.split("-").map((word) => word.replaceAll(LITERAL, "\\$&"));
    return new RegExp(words.length > 1 ? `(?<![\\p{L}\\p{N}])${words.join("[-\\s]")}(?![\\p{L}\\p{N}])` : `(?:(?<![\\p{L}\\p{N}/])/|["'\`])${words[0] ?? ""}(?![\\p{L}\\p{N}/])`, "iu");
};
const SKILLS = /(?<!\p{L})skill/iu;

/** Whether somebody's words speak of the skill, or of skills at all: work on one has to be able to read it. */
export const speaksOfSkill = (words: string, skill: string): boolean => SKILLS.test(words) || spelled(skill).test(words);

/** The words less every sentence about skills, so a reader cannot tell which half of a test they come from. */
export const withoutSkillTalk = (words: string, skills: readonly string[]): string =>
    words
        .split(/(?<=[.!?])\s+|\n/u)
        .filter((sentence) => !SKILLS.test(sentence) && !skills.some((skill) => spelled(skill).test(sentence)))
        .join("\n")
        .trim();
