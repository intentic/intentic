import { explain, type Log } from "@intentic/local-agent";
import { HostEnrollmentAnswerSchema, type SyncEnrollmentRequest, SyncEnrollmentAnswerSchema } from "@intentic/sandbox-contract/schemas/devices";
import type { PeerEnrollmentRequest } from "@intentic/sandbox-contract/schemas/hosts";
import { z } from "zod";
import { postWhileWarming, type WarmingAsk } from "../../daemon-base.js";
import type { SyncMode } from "../config.js";
import { hostKeyOf } from "../ssh.js";

const SYNC_NOT_SET_UP = "Desktop sync was not set up.";

const notEnrolled = async (response: Response): Promise<Error> =>
    new Error(explain(SYNC_NOT_SET_UP, `enrolling the sync key failed (${response.status}): ${await response.text()}`));

// Another machine holds sync for this sandbox, and the daemon moves it only on an explicit takeover.
const refuseHeld = async (response: Response): Promise<void> => {
    if (response.status !== 423) {
        return;
    }
    const held = (await response.json().catch(() => ({}))) as { machine?: string };
    const from = held.machine !== undefined ? ` from "${held.machine}"` : "";
    throw new Error(
        explain(
            `Desktop sync is already active on this sandbox${from}.`,
            "one device at a time holds a sandbox's file sync.",
            "run the same command again with --takeover to move it to this device; the other one stops syncing.",
        ),
    );
};

// An enrollment's answer read by its contract.
const answerOf = async <T>(response: Response, schema: z.ZodType<T>): Promise<T> => {
    const answer = schema.safeParse(await response.json());
    if (!answer.success) {
        throw new Error(explain(SYNC_NOT_SET_UP, `the sandbox enrolled this device but its answer could not be read: ${z.prettifyError(answer.error)}`));
    }
    return answer.data;
};

// Enrolls this device's SSH key with the single-use pairing token; a 423 or any other 4xx is the daemon's final answer.
// One redemption takes everything the pairing is good for: setup's connects this device as well, and `connected` keeps
// that link the moment it is answered, since the pairing that made it is spent.
export const enrollKey = async (
    sandboxUrl: string,
    pairToken: string,
    key: string,
    {
        attempts,
        delayMs,
        takeover = false,
        identity,
        say,
        connected = async () => undefined,
    }: {
        attempts?: number;
        delayMs?: number;
        takeover?: boolean;
        // Which computer and which OS install on it is enrolling, so the sandbox joins this enrollment to the same
        // machine's card; an older sandbox ignores both.
        identity?: { readonly machineId: string; readonly environment: string };
        // Where a retry while the sandbox warms up is narrated.
        say?: Log;
        connected?: (device: { readonly id: string; readonly token: string }) => Promise<unknown>;
    } = {},
): Promise<{ syncToken: string; mode: SyncMode; hostKey: string | undefined }> => {
    const request: RequestInit = {
        headers: {
            "content-type": "application/json",
            "x-intentic-pair": pairToken,
            ...(takeover ? { "x-intentic-sync-takeover": "1" } : {}),
        },
        body: JSON.stringify({ key, ...identity } satisfies PeerEnrollmentRequest & SyncEnrollmentRequest),
    };
    const ask = { doing: "enrolling the sync key", say, attempts, delayMs };
    const response = await postWhileWarming(sandboxUrl, "/system/hosts/enroll", request, ask);
    await refuseHeld(response);
    if (!response.ok && response.status !== 401) {
        throw await notEnrolled(response);
    }
    if (response.ok) {
        const { id, token, card, mode, hostKey } = await answerOf(response, HostEnrollmentAnswerSchema);
        if (card !== undefined || mode === undefined) {
            await connected({ id, token });
        }
        // What the daemon granted: "sync" is file sync plus mirroring (one holder), "mirror" is ports only (any number). The
        // sshd host key, when a sandbox hands it over, is what this machine pins for it (ssh.ts, replaceKnownHost).
        if (mode !== undefined) {
            return { syncToken: token, mode, hostKey: hostKeyOf(hostKey) };
        }
    }
    // compat(daemon<1.468.0): that door connects a device and knows nothing of a sync key, whose pairing it calls expired
    // or, when setup's made both, leaves unspent for the door it does have.
    return await enrollKeyAlone(sandboxUrl, request, ask);
};

const enrollKeyAlone = async (sandboxUrl: string, request: RequestInit, ask: WarmingAsk): Promise<{ syncToken: string; mode: SyncMode; hostKey: string | undefined }> => {
    const expired = explain(SYNC_NOT_SET_UP, "the pairing has expired.", "set the sync up again from Devices in your browser for a fresh command.");
    const response = await postWhileWarming(sandboxUrl, "/system/authorized-key", request, { ...ask, expired });
    await refuseHeld(response);
    if (!response.ok) {
        throw await notEnrolled(response);
    }
    const { syncToken, mode = "sync", hostKey } = await answerOf(response, SyncEnrollmentAnswerSchema);
    // The sync token authorizes the port read, the machine report and the SSH transport: without one, fail here, not as a dead session.
    if (syncToken === undefined) {
        throw new Error(
            explain(SYNC_NOT_SET_UP, "the sandbox enrolled this device but returned no sync credential.", "update the sandbox, then enable sync again."),
        );
    }
    return { syncToken, mode, hostKey: hostKeyOf(hostKey) };
};
