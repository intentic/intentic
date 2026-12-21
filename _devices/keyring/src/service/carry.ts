import { readFile } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { KEYRING_RESPONSES, type KeyringOp, type KeyringRequest, type KeyringResponse } from "../protocol.js";
import { type Challenge, type DoorFile, DoorFileSchema } from "./door.js";
import { LineSocket } from "./lines.js";
import { neededPerson, type ProofGate, proofAsked } from "./proof-gate.js";

// The session helper's way to the service for this user's requests (helper.ts): the door file read, a connection
// dialled, one request carried through and its answer back. And what the helper does with an answer the service could
// ask nobody about, because this session has not proved itself yet: it puts the proof up, and the request goes again
// once the proof is in where it may go twice (2026-12-21).

const REQUEST_DEADLINE_MS = 135_000;

export const readDoor = async (path: string): Promise<DoorFile | undefined> => {
    try {
        const parsed = DoorFileSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
        return parsed.success ? parsed.data : undefined;
    } catch {
        // allow(silent-catch): no door yet is the service not having started, which the caller waits out
        return undefined;
    }
};

export const dial = (door: DoorFile): Socket => ("port" in door ? connect({ host: "127.0.0.1", port: door.port }) : connect(door.socket));

// One request carried to the service and its answer back, parsed as the op's own (protocol.ts).
export const throughDoor = async (door: DoorFile, request: KeyringRequest): Promise<KeyringResponse<KeyringOp>> => {
    const socket = dial(door);
    const lines = new LineSocket(socket);
    await new Promise<void>((resolve, reject) => {
        socket.once("connect", resolve);
        socket.once("error", reject);
    });
    lines.send({ door: door.token, as: "request" });
    lines.send(request);
    const answer = await lines.nextOf(KEYRING_RESPONSES[request.op], REQUEST_DEADLINE_MS);
    lines.end();
    return answer ?? { ok: false, code: "unavailable", refusal: "Passwords' service did not answer: is it running?" };
};

// The requests that go again once this session proved itself: the person's own, from this computer. Not a sandbox's
// release, typing or pairing, whose grant or nonce is spent by the first try; their agent asks again itself.
const AGAIN_AFTER_PROOF: ReadonlySet<KeyringOp> = new Set<KeyringOp>([
    "unlock",
    "reveal",
    "copy",
    "history",
    "restore",
    "fill-window",
    "fill-value",
    "answer-need",
    "askpass",
    "git-credential",
    "add",
    "edit",
    "share",
    "set-settings",
    "add-hello",
    "set-master-password",
    "purge",
    "capture-batch",
]);

// How long such a request waits for the proof: inside the pipe client's own 130 s, leaving the request time to ask.
const PROOF_WAIT_MS = 90_000;

export interface Carrying {
    readonly doorFile: string;
    // What a request is told when no service is behind the door.
    readonly noService: string;
    readonly gate: ProofGate;
    readonly log: (message: string) => void;
    // What the service last asked this session to prove itself with, for where to tell the person to look.
    readonly method: () => Challenge["method"] | undefined;
    // A request this helper carried and the service's answer to it (followRememberApps).
    readonly seen?: (request: KeyringRequest, answer: KeyringResponse<KeyringOp>) => void;
    readonly proofWaitMs?: number;
}

/**
 * The helper's pipe: each request of this user's programs carried through the service's door. One the service could
 * ask nobody about, because this session has not proved itself yet, puts the proof up, and goes again once it is in
 * where it may go twice (AGAIN_AFTER_PROOF); otherwise its answer says where to look. Exported for its test.
 */
export const carryRequest =
    ({ doorFile, noService, gate, log, method, seen, proofWaitMs = PROOF_WAIT_MS }: Carrying) =>
    async (request: KeyringRequest): Promise<KeyringResponse<KeyringOp>> => {
        const door = await readDoor(doorFile);
        if (door === undefined) {
            return { ok: false, code: "no-keyring", refusal: noService };
        }
        const answer = await throughDoor(door, request);
        seen?.(request, answer);
        // Nobody at the screen yet: the service's own "nobody is signed in to ask" is the truth, and the helper
        // proves itself once someone is.
        if (gate.proven || gate.away || !neededPerson(answer)) {
            return answer;
        }
        // Nobody here to ask yet: this session proves itself now, and a request that can go twice waits for that and
        // goes again, so the person sees what they asked for after the one proof.
        log(`${request.op} needed a person: asking this session to prove itself`);
        gate.want();
        if (AGAIN_AFTER_PROOF.has(request.op) && (await gate.whenProven(proofWaitMs))) {
            const again = await readDoor(doorFile);
            if (again !== undefined) {
                const retried = await throughDoor(again, request);
                seen?.(request, retried);
                return retried;
            }
        }
        return { ...answer, refusal: proofAsked(method()) };
    };
