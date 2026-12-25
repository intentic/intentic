import { SESSION_PROOF_HEADER, SESSION_PROOF_REFUSED } from "@intentic/sandbox-contract/policy/session-proof";
import { z } from "zod";
import type { SandboxTarget } from "../sandbox/sandboxTarget";
import { heldDeviceSigner } from "./deviceKey";

// How a call presents itself to a daemon: its bearer, and, for a session bound to this browser's key (deviceKey.ts), the
// proof that key signs for that one request. Every call that carries a session goes through here.

/** What was presented, carried with the token instead of re-derived on a 401: re-reading storage after the fact can race a
 *  renewal or another window's invalidate that already replaced it. */
export interface SandboxBearer {
    readonly token: string;
    readonly kind: "session" | "google";
    // The session answers only to requests this browser's key signed.
    readonly bound?: true | undefined;
}

// How far ahead of this browser's clock each sandbox's is, as the daemon last said: a proof is dated by the daemon's, or
// a laptop whose clock is a few minutes off would be asked to sign in over and over.
// allow(module-state): per sandbox id, a number
const skews = new Map<string, number>();

/** Notes the daemon's clock off an answer that carries it. */
export const noteDaemonClock = (sandboxId: string, now: number): void => void skews.set(sandboxId, now - Date.now());

/** The headers `bearer` is presented with, for one request: a proof is taken once. */
export const bearerHeaders = async (
    target: Pick<SandboxTarget, `sandboxId` | `connectToken`>,
    bearer: SandboxBearer,
): Promise<Record<string, string>> => {
    const signer = bearer.bound === true && target.sandboxId !== undefined ? await heldDeviceSigner(target.sandboxId) : undefined;
    return {
        authorization: `Bearer ${bearer.token}`,
        ...(target.connectToken === undefined ? {} : { "x-intentic-connect": target.connectToken }),
        ...(signer === undefined
            ? {}
            : { [SESSION_PROOF_HEADER]: await signer.proof(bearer.token, Date.now() + (skews.get(target.sandboxId ?? ``) ?? 0)) }),
    };
};

const ProofRefusalSchema = z.object({ reason: z.literal(SESSION_PROOF_REFUSED), now: z.number() });

/** Whether a 401's body says only that the request was not signed well, and this browser holds the key to sign another by
 *  the clock the daemon named. No for a browser that lost its key: its session is over. */
export const mayProveAgain = async (target: Pick<SandboxTarget, `sandboxId`>, bearer: SandboxBearer, body: unknown): Promise<boolean> => {
    const refusal = ProofRefusalSchema.safeParse(body);
    if (!refusal.success || bearer.bound !== true || target.sandboxId === undefined || (await heldDeviceSigner(target.sandboxId)) === undefined) {
        return false;
    }
    noteDaemonClock(target.sandboxId, refusal.data.now);
    return true;
};

/** The same question of a response, whose body stays readable. */
export const provenAgain = async (target: Pick<SandboxTarget, `sandboxId`>, bearer: SandboxBearer, response: Response): Promise<boolean> =>
    response.status === 401 &&
    bearer.bound === true &&
    // allow(silent-catch): a 401 whose body is not JSON is something in front of the daemon, and names no reason
    mayProveAgain(
        target,
        bearer,
        await response
            .clone()
            .json()
            .catch(() => undefined),
    );

/** One call to a daemon as `bearer`, sent once more where only its proof was refused. For the few calls that are not made
 *  through the sandbox client (sandboxAuthFetch.ts), whose own headers and retries this leaves out. */
export const fetchAs = async (
    target: SandboxTarget,
    bearer: SandboxBearer,
    path: string,
    init: RequestInit & { readonly headers?: Record<string, string> },
): Promise<Response> => {
    const send = async (): Promise<Response> =>
        fetch(`${target.base}${path}`, { ...init, headers: { ...init.headers, ...(await bearerHeaders(target, bearer)) } });
    const answer = await send();
    return (await provenAgain(target, bearer, answer)) ? send() : answer;
};
