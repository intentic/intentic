import type { CallRelay } from "@intentic/api-contract/ingress";
import { DEFAULT_REMOTE_ICE_SERVERS } from "@intentic/sandbox-contract/schemas/remote-access";
import type { LiveIce } from "@intentic/sandbox-contract/schemas/s2s";
import type { Config } from "../../env.config.js";
import { opt } from "../../opt.js";
import { callIngress } from "../../system/platform-client.js";

// HOW TWO BROWSERS IN A LIVE CALL FIND EACH OTHER: public STUN, and the platform's relay (TURN) for the networks that let
// nothing straight through. The relay's passes are asked for once and used until half their life is gone, so a call never
// waits for the platform: the editor asks as a conversation opens, and by the time anybody presses Call they are here.

// How long a platform that has no relay, or could not be asked, is left alone.
const NONE_MS = 60 * 60_000;
const FAILED_MS = 60_000;
const ASK_MS = 5_000;

export interface LiveRelay {
    readonly ice: () => Promise<LiveIce>;
}

interface Passes {
    readonly relay: CallRelay | undefined;
    readonly askAgainAt: number;
}

export const createLiveRelay = (ask: () => Promise<CallRelay | undefined>, now: () => number): LiveRelay => {
    let held: Passes | undefined;
    let asking: Promise<Passes> | undefined;
    const fresh = async (): Promise<Passes> => {
        try {
            const relay = await ask();
            const has = relay !== undefined && relay.iceServers.length > 0;
            const life = has ? Math.max(FAILED_MS, ((relay.until ?? now() + NONE_MS) - now()) / 2) : NONE_MS;
            return { relay: has ? relay : undefined, askAgainAt: now() + life };
        } catch {
            // Not reached: whatever is held still works while it lasts, and a call without a relay is still a call.
            const kept = held?.relay?.until !== undefined && held.relay.until > now() ? held.relay : undefined;
            return { relay: kept, askAgainAt: now() + FAILED_MS };
        }
    };
    return {
        ice: async () => {
            if (held === undefined || now() >= held.askAgainAt) {
                asking ??= fresh().finally(() => {
                    asking = undefined;
                });
                held = await asking;
            }
            const { relay } = held;
            return {
                iceServers: [...DEFAULT_REMOTE_ICE_SERVERS.map((server) => ({ ...server, urls: [...server.urls] })), ...(relay?.iceServers ?? [])],
                relay: relay !== undefined,
                ...opt("until", relay?.until),
            };
        },
    };
};

/** The platform's relay under this daemon's connect token; none for a daemon with no platform, or one from before relays. */
export const platformRelay = (config: Config) => async (): Promise<CallRelay | undefined> => {
    if (config.platform.url === "" || config.connectToken === "") {
        return undefined;
    }
    const answer = await callIngress(config, { route: "callRelay", input: {}, signal: AbortSignal.timeout(ASK_MS) });
    if (answer.status >= 500) {
        throw new Error(answer.refusal ?? `the platform answered ${answer.status}`);
    }
    return answer.data;
};
