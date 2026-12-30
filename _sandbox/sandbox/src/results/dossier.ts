import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { typedByPerson, withoutSkillTalk } from "./persons-work.js";

// One conversation as the judge reads it (judge.ts): what the person wrote, and what the agent told them, round by round.
// The tool calls, the files and the diffs are left out, since the question is what the person got and not how it was made.
// What the agent says of skills is taken out, or the judge would know which half of a test it reads. Small on purpose: in
// the pilot (30 conversations, 2026-12-30) one came to about 4,000 tokens, and the calls still agreed with a full reading.

// The longest reply of a round is its report and the last one its closing word; each is cut in the middle, keeping both ends.
const PERSON_CHARS = 1_400;
const REPLY_CHARS = 1_400;
const LAST_WORDS_CHARS = 700;
// A long conversation keeps how it opened and how it ended.
const FIRST_PARTS = 4;
const LAST_PARTS = 13;

const cut = (text: string, chars: number): string => {
    const whole = text.trim();
    return whole.length <= chars ? whole : `${whole.slice(0, Math.round(chars * 0.6))} […] ${whole.slice(-Math.round(chars * 0.4))}`;
};

interface Round {
    readonly person: string;
    readonly replies: string[];
}

const roundsOf = (rows: readonly TranscriptRow[]): Round[] => {
    const rounds: Round[] = [];
    for (const row of rows) {
        if (typedByPerson(row) && row.text.trim() !== "") {
            rounds.push({ person: row.text, replies: [] });
        } else if (row.role === "assistant" && row.text.trim() !== "") {
            rounds.at(-1)?.replies.push(row.text);
        }
    }
    return rounds;
};

const partsOf = ({ person, replies }: Round, skills: readonly string[]): string[] => {
    const last = replies.at(-1);
    const main = replies.reduce<string | undefined>((longest, reply) => (longest === undefined || reply.length > longest.length ? reply : longest), undefined);
    const reply = (who: string, text: string | undefined, chars: number): string[] => (text === undefined ? [] : [`${who}: ${cut(withoutSkillTalk(text, skills), chars)}`]);
    return [`PERSON: ${cut(person, PERSON_CHARS)}`, ...reply("AGENT", main, REPLY_CHARS), ...(last === main ? [] : reply("AGENT, LAST WORDS", last, LAST_WORDS_CHARS))];
};

/** The conversation as text, or undefined where nobody typed a word in it. `skills` are the ones under test in it. */
export const dossierOf = (rows: readonly TranscriptRow[], skills: readonly string[]): string | undefined => {
    const parts = roundsOf(rows).flatMap((round) => partsOf(round, skills));
    if (parts.length === 0) {
        return undefined;
    }
    const kept = parts.length > FIRST_PARTS + LAST_PARTS + 1 ? [...parts.slice(0, FIRST_PARTS), "(some rounds left out)", ...parts.slice(-LAST_PARTS)] : parts;
    return kept.join("\n\n");
};
