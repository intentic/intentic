import { createHmac } from "node:crypto";
import type { CallRelay } from "@intentic/api-contract/ingress";
import { LiveIceServerSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";
import type { Config } from "../config.js";
import { DAY_MS } from "../durations.js";

/* A PASS FOR THE RELAY two people's browsers fall back to when no network between them lets a call straight through
 * (2026-12-27). Two ways to have one, neither needed: Cloudflare Realtime TURN, whose key this platform holds and which
 * makes a pass per ask; or any TURN server that takes the shared-secret passes coturn calls `use-auth-secret`, made here
 * without asking anybody. With neither there are no passes, and calls go straight or not at all. */

// Longer than any call: a relayed one is refreshed under the pass it began with. A sandbox asks again at half of it.
const PASS_MS = DAY_MS;
const ASK_MS = 5_000;
// A browser tries every address it is handed, and more than a few slow the start of a call: the quickest way first, then
// the two that get out where only the web does.
const WANTED = [/^stun:[^?]+:3478$/, /^turn:[^?]+:3478\?transport=udp$/, /^turn:[^?]+:80\?transport=tcp$/, /^turns:[^?]+:443\?transport=tcp$/];

const CloudflareAnswerSchema = z.object({ iceServers: z.array(LiveIceServerSchema) });

export type CallsConfig = Config[`calls`];
export type RelayFetch = (url: string, init: RequestInit) => Promise<Response>;

const cloudflare = async ({ turnKeyId, turnKeySecret }: CallsConfig, sandboxId: string, now: number, ask: RelayFetch): Promise<CallRelay> => {
    const answer = await ask(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(turnKeyId)}/credentials/generate-ice-servers`, {
        method: `POST`,
        headers: { authorization: `Bearer ${turnKeySecret}`, "content-type": `application/json` },
        // The sandbox's id here, which says nothing to anybody else: whose calls cost what, in Cloudflare's own figures.
        body: JSON.stringify({ ttl: PASS_MS / 1000, customIdentifier: sandboxId.slice(0, 64) }),
        signal: AbortSignal.timeout(ASK_MS),
    });
    if (!answer.ok) {
        throw new Error(`Cloudflare answered ${answer.status} to a relay pass`);
    }
    const { iceServers } = CloudflareAnswerSchema.parse(await answer.json());
    const wanted = iceServers.map((server) => ({ ...server, urls: server.urls.filter((url) => WANTED.some((shape) => shape.test(url))) })).filter((server) => server.urls.length > 0);
    // Should they ever be spelled another way, all of them are better than none.
    return { iceServers: wanted.some((server) => server.username !== undefined) ? wanted : iceServers, until: now + PASS_MS };
};

const sharedSecret = ({ turnUrls, turnSecret }: CallsConfig, sandboxId: string, now: number): CallRelay => {
    const until = now + PASS_MS;
    const username = `${Math.floor(until / 1000)}:${sandboxId}`;
    return {
        iceServers: [{ urls: urlsOf(turnUrls), username, credential: createHmac(`sha1`, turnSecret).update(username).digest(`base64`) }],
        until,
    };
};

const urlsOf = (list: string): string[] =>
    list
        .split(`,`)
        .map((url) => url.trim())
        .filter((url) => url !== ``);

/** A pass for one sandbox's calls; no servers where this platform has no relay. Throws when Cloudflare gives none. */
export const relayPasses = async (config: CallsConfig, sandboxId: string, now: number, ask: RelayFetch = fetch): Promise<CallRelay> => {
    if (urlsOf(config.turnUrls).length > 0 && config.turnSecret !== ``) {
        return sharedSecret(config, sandboxId, now);
    }
    return config.turnKeyId !== `` && config.turnKeySecret !== `` ? cloudflare(config, sandboxId, now, ask) : { iceServers: [] };
};
