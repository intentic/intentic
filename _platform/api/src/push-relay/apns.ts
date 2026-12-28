import { errorMessage } from "@intentic/base/errors";
import { parseJsonOr } from "@intentic/base/json";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import { createPrivateKey, createSign } from "node:crypto";
import { connect, constants } from "node:http2";
import type { Config } from "../config.js";

// The APNs forwarder, the only place that speaks Apple; the verdict split the daemon's pruning depends on:
// delivered: APNs took it.
// dead: the device is gone for good, so the caller deletes the row.
// transient: everything else, including our own bad credential.

// One send's verdict; `reason` (Apple's word, or what failed on our side) rides every transient, for the relay's log.
export type ApnsOutcome = { readonly verdict: "delivered" | "dead" } | { readonly verdict: "transient"; readonly reason: string };

export interface ApnsForwarder {
    // False with no APNs key set; the relay's routes then 404, like the platform's other credential-switched lanes.
    readonly enabled: boolean;
    readonly send: (token: string, notification: PushNotification) => Promise<ApnsOutcome>;
}

// Apple wants provider tokens 20-60 minutes old; re-signing every send would be rejected as too frequent.
const JWT_LIFETIME_MS = 50 * 60_000;

// Must never hold a daemon's fan-out longer than the daemon's own relay timeout (10s), or the answer is wasted.
const REQUEST_TIMEOUT_MS = 8_000;

// How long APNs keeps trying, matching the web-push transport's TTL: a stale attention notification is worse delivered late
// than dropped.
const EXPIRES_AFTER_S = 600;

// Reasons Apple gives for a token that will never work again; everything else is our problem or a passing one.
const DEAD_REASONS = new Set(["BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic"]);

// Env vars often carry the .p8 with literal \n; normalize so both paste styles load.
const pem = (raw: string): string => raw.replace(/\\n/g, "\n");

const base64url = (data: string): string => Buffer.from(data).toString("base64url");

// Signed with node:crypto rather than a JWT library: `dsaEncoding: ieee-p1363` gives the raw r-parallel-s signature
// JOSE requires.
const signProviderToken = (keyPem: string, keyId: string, teamId: string): string => {
    const header = base64url(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }));
    const payload = base64url(JSON.stringify({ iss: teamId, iat: Math.floor(Date.now() / 1000) }));
    const input = `${header}.${payload}`;
    // allow(crypto-primitives): an APNs provider token is ES256, which Apple fixes
    const signature = createSign("SHA256")
        .update(input)
        .sign({ key: createPrivateKey(keyPem), dsaEncoding: "ieee-p1363" });
    return `${input}.${signature.toString("base64url")}`;
};

export const createApnsForwarder = (config: Config): ApnsForwarder => {
    const { keyP8, keyId, teamId, bundleId, url } = config.apns;
    if (keyP8 === "") {
        return { enabled: false, send: async () => ({ verdict: "transient", reason: "no APNs key is configured" }) };
    }

    // One signed provider token serves every send until it ages out.
    let cached: { jwt: string; mintedAt: number } | undefined;
    const providerToken = (): string => {
        if (cached !== undefined && Date.now() - cached.mintedAt < JWT_LIFETIME_MS) {
            return cached.jwt;
        }
        cached = { jwt: signProviderToken(pem(keyP8), keyId, teamId), mintedAt: Date.now() };
        return cached.jwt;
    };

    // One HTTP/2 session per send; notifications are rare and Apple closes idle sessions itself anyway.
    const post = (
        jwt: string,
        token: string,
        body: string,
        expiration: number,
        collapseId: string | undefined,
    ): Promise<{ status: number; reason: string }> =>
        new Promise((resolve, reject) => {
            const session = connect(url);
            session.on("error", reject);
            const headers: Record<string, string> = {
                [constants.HTTP2_HEADER_METHOD]: "POST",
                [constants.HTTP2_HEADER_PATH]: `/3/device/${token}`,
                authorization: `bearer ${jwt}`,
                "apns-topic": bundleId,
                "apns-push-type": "alert",
                "apns-priority": "10",
                "apns-expiration": String(expiration),
            };
            if (collapseId !== undefined) {
                headers["apns-collapse-id"] = collapseId;
            }
            const request = session.request(headers);
            request.setTimeout(REQUEST_TIMEOUT_MS, () => {
                request.close(constants.NGHTTP2_CANCEL);
                session.close();
                reject(new Error("apns request timed out"));
            });
            let status = 0;
            request.on("response", (response) => {
                status = Number(response[constants.HTTP2_HEADER_STATUS]);
            });
            const chunks: Buffer[] = [];
            request.on("data", (chunk: Buffer) => chunks.push(chunk));
            request.on("end", () => {
                session.close();
                const answer = parseJsonOr(Buffer.concat(chunks).toString(), undefined) as { reason?: unknown } | null | undefined;
                resolve({ status, reason: typeof answer?.reason === "string" ? answer.reason : "" });
            });
            request.on("error", (error) => {
                session.close();
                reject(error);
            });
            request.end(body);
        });

    const send = async (token: string, notification: PushNotification): Promise<ApnsOutcome> => {
        // tag is both the collapse id (replaces an earlier one) and the thread id; no APNs match for requireInteraction
        const body = JSON.stringify({
            aps: {
                alert: { title: notification.title, body: notification.body },
                // A silent one replaces an ask that stopped waiting under its collapse id; nobody has to act on it, so
                // it makes no sound (JSON drops the undefined key). A quiet one is there to be found.
                sound: notification.silent === true || notification.quiet === true ? undefined : "default",
                // Somebody calling breaks through a Focus and the scheduled summary, as Apple allows what needs an answer
                // now (the app's time-sensitive entitlement, _editor/ios-app/native/App.entitlements).
                ...(notification.call === undefined ? {} : { "interruption-level": "time-sensitive" }),
                // Into the notification list without lighting the screen.
                ...(notification.quiet === true ? { "interruption-level": "passive" } : {}),
                ...(notification.tag === undefined ? {} : { "thread-id": notification.tag }),
            },
            ...(notification.url === undefined ? {} : { url: notification.url }),
        });
        // A call is worth nothing once it has stopped ringing.
        const expiration = Math.floor((notification.call?.until ?? Date.now() + EXPIRES_AFTER_S * 1000) / 1000);
        try {
            const { status, reason } = await post(providerToken(), token, body, expiration, notification.tag);
            if (status === 200) {
                return { verdict: "delivered" };
            }
            if (status === 410 || DEAD_REASONS.has(reason)) {
                return { verdict: "dead" };
            }
            return { verdict: "transient", reason: `APNs answered ${status}${reason === "" ? "" : ` ${reason}`}` };
        } catch (error) {
            return { verdict: "transient", reason: errorMessage(error) };
        }
    };

    return { enabled: true, send };
};
