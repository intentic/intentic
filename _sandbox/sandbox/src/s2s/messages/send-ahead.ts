import { retry, sleep } from "@intentic/base/async";
import { S2S_PART_BYTES, type S2sLargeFile } from "@intentic/sandbox-contract/schemas/s2s";
import type { CallContact, CallResult } from "../calls/call-client.js";
import type { CallHandlers } from "../calls/call-door.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import type { LargeFiles } from "./large-files.js";
import type { Attempted } from "./outbox-rules.js";

/* A MESSAGE'S LARGE FILES, SENT AHEAD OF IT (2026-12-28), a part to a call (`message.part`): each file goes on from what the
 * contact already holds, so a sending cut off by a night's sleep or a restart costs the part it was in. The message itself
 * follows once they are all over there, so its delivery means the same as any other's. */

// A part that got no answer is asked again this many times before the attempt ends and the outbox waits its turn.
const TRIES = 4;
const AGAIN_MS = 2_000;
// How often a message's thread is told how far its files are.
const TOLD_EVERY_MS = 2_000;

export interface SendAheadDeps {
    readonly call: CallContact;
    readonly large: Pick<LargeFiles, "part">;
    readonly now: () => number;
    // How many bytes of the message's large files are over there.
    readonly told: (row: ContactRow, message: string, bytes: number) => Promise<void>;
}

type Held = CallResult<"message.part">;

const attemptedOf = ({ status, message, code }: Extract<Held, { ok: false }>): Attempted => ({ status, error: message, code });
// No answer, or one from something in between: the contact may still be there.
const passing = (answer: Held): boolean =>
    !answer.ok && answer.code === undefined && (answer.status === 0 || answer.status === 502 || answer.status === 504);

class Unanswered extends Error {
    constructor(readonly answer: Held) {
        super("the contact did not answer");
    }
}

const GONE: Attempted = { status: 409, error: "its files are no longer here to send" };

export const sendAhead =
    ({ call, large, now, told }: SendAheadDeps) =>
    async (row: ContactRow, message: string, files: readonly S2sLargeFile[]): Promise<Attempted | undefined> => {
        let before = 0;
        let toldAt = 0;
        const askOnce = async (input: Parameters<typeof call<"message.part">>[2]): Promise<Held> => {
            const answer = await call(row, "message.part", input);
            if (passing(answer)) {
                throw new Unanswered(answer);
            }
            return answer;
        };
        const ask = async (input: Parameters<typeof askOnce>[0]): Promise<Held> => {
            try {
                return await retry(async () => askOnce(input), {
                    attempts: TRIES,
                    delayMs: (tries) => AGAIN_MS * tries,
                    wait: async (ms) => sleep(ms, { unref: true }),
                });
            } catch (error) {
                if (error instanceof Unanswered) {
                    return error.answer;
                }
                throw error;
            }
        };
        for (const [file, { size }] of files.entries()) {
            const which = { message, file, size };
            let answer = await ask({ ...which, at: 0 });
            while (answer.ok && answer.value.held < size) {
                const at = answer.value.held;
                const part = at % S2S_PART_BYTES === 0 ? await large.part({ ...which, contact: row.id }, at) : undefined;
                if (part === undefined) {
                    return GONE;
                }
                answer = await ask({ ...which, at, data: part.toString("base64") });
                if (answer.ok && answer.value.held <= at) {
                    return { status: 503, error: "it did not keep what it was sent" };
                }
                if (answer.ok && now() - toldAt >= TOLD_EVERY_MS) {
                    toldAt = now();
                    await told(row, message, before + answer.value.held);
                }
            }
            if (!answer.ok) {
                return attemptedOf(answer);
            }
            before += size;
        }
        return undefined;
    };

/** The receiving half: a part kept where its file ends so far, or how much of it is here. */
export const partHandler = (large: Pick<LargeFiles, "held" | "put">): CallHandlers => ({
    "message.part": async ({ message, file, size, at, data }, { row }) => {
        const which = { contact: row.id, message, file, size };
        const put = data === undefined ? { held: await large.held(which) } : await large.put(which, at, Buffer.from(data, "base64"));
        return "refused" in put ? { status: put.refused, body: { error: put.error } } : { status: 200, body: put };
    },
});
