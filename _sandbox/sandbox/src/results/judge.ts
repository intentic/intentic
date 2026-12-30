import { type ConversationResult, CONVERSATION_RESULTS } from "@intentic/sandbox-contract/schemas/results";
import type { RoleAnswer } from "../engines/role-answer.js";

/* HOW A CONVERSATION TURNED OUT FOR THE PERSON, read by a model (the `conversation-results` job).

   Read, because nothing that can be counted says it (2026-12-30): a follow-up is as often a thank-you or the next request as
   it is a complaint, and one conversation in eight here was corrected in ANOTHER one, opened the next morning. In the pilot
   over 30 conversations a model of the medium setup found those; a small one passed them as fine, so the job is medium.

   It is asked what the person wrote and did, and told not to go by the agent's own account of its work, which is good in
   every conversation that ended badly. It never sees which skills were loaded or which half of a test it reads
   (dossier.ts): it says how the work turned out, and the arithmetic (result-tally.ts) says for whom. */

const RULES = `A person works with a coding agent. Below is one piece of work: what they asked, what the agent replied, what they wrote next, and what they opened in other conversations in the two days after. Say how the work turned out for the person. Go by what they wrote and did, never by how good the agent says its work is.

First line, one word:
right       They got what they asked for and never had to correct it: they said nothing more, approved, answered something the agent asked, or went on to something new.
corrected   They had to come back because the work was wrong, broken, incomplete or not what they meant, and then it was put right or they stopped objecting.
failed      They did not get it: they rejected, undid or restarted it, the last thing they said about it is still a complaint, or the agent never delivered it.
unclear     It cannot be told, because nothing was delivered or asked for that could turn out right or wrong.

Second line, \`corrections: <number>\`: how many of their messages told the agent something it did was wrong, broken, missing or not what they meant. A further request, an addition, a choice between options, an answer to the agent's question and a go-ahead are not corrections. One written in another conversation counts where it is plainly about this same work.

Third line, \`why: <one sentence of at most 25 words>\`, quoting their words where they said something about the result.`;

export interface JudgedWork {
    // Undefined where the first line is none of the four words.
    readonly result: ConversationResult | undefined;
    readonly corrections: number;
    readonly why: string;
}

/** `later` is how each conversation they opened in the two days after began, oldest first. */
export const judgePrompt = (work: string, later: readonly string[]): string =>
    `${RULES}\n\nTHE WORK:\n---\n${work}\n---\n\nWHAT THEY OPENED AFTERWARDS, ELSEWHERE:\n${later.length === 0 ? "nothing" : later.map((opening) => `- ${opening}`).join("\n")}\n`;

const WORD = new RegExp(`^[^\\p{L}]*(${CONVERSATION_RESULTS.join("|")})(?!\\p{L})`, "iu");
const WHY_CHARS = 400;

const isResult = (word: string | undefined): word is ConversationResult => CONVERSATION_RESULTS.some((result) => result === word);

export const JUDGE_ANSWER: RoleAnswer<JudgedWork> = {
    what: "how the conversation turned out",
    read: (reply) => {
        const word = WORD.exec(reply.trim())?.[1]?.toLowerCase();
        return {
            result: isResult(word) ? word : undefined,
            corrections: Number(/^\W*corrections\W*(\d{1,3})/imu.exec(reply)?.[1] ?? 0),
            why: (/^\W*why\W*:[\s*]*(.+)$/imu.exec(reply)?.[1] ?? "").trim().slice(0, WHY_CHARS),
        };
    },
    unusable: ({ result }) => (result === undefined ? `did not open with one of: ${CONVERSATION_RESULTS.join(", ")}` : undefined),
};
