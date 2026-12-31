import type { PushLoan } from "@intentic/api-contract";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import { errorMessage } from "@intentic/base/errors";
// allow(crypto-primitives): Web Push (RFC 8291): the payload is encrypted to the browser with P-256, which the browsers' push services fix
import { encrypt } from "web-push";
import type { ApnsOutcome } from "../../push-relay/apns.js";

/* A PUSH TO A BROWSER A SANDBOX LENT (api-contract silence-schemas.ts PushLoanSchema), for the message about a sandbox
 * whose own daemon can send none. The platform holds no key of the sandbox's: the loan carries the authorization its
 * daemon signed for this one push service, good for a day. */

// The push services browsers use. The endpoint comes from a sandbox, so anything else would have the platform's own
// network asked at an address somebody chose.
const SERVICES = [
    /^(?:[a-z0-9-]+\.)*googleapis\.com$/u,
    /^(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com$/u,
    /^(?:[a-z0-9-]+\.)*push\.apple\.com$/u,
    /^(?:[a-z0-9-]+\.)*notify\.windows\.com$/u,
] as const;

export const isPushService = (endpoint: string): boolean => {
    const url = URL.parse(endpoint);
    return url !== null && url.protocol === `https:` && url.port === `` && url.username === `` && SERVICES.some((service) => service.test(url.hostname));
};

const REQUEST_TIMEOUT_MS = 8_000;
// Still true when a browser comes back hours later: the sandbox's page says how it stands.
const TTL_SECONDS = 6 * 60 * 60;
// The push service has no such subscription any more, or refuses the key it was lent under.
const DEAD: ReadonlySet<number> = new Set([401, 403, 404, 410]);

export const sendWebPush = async (loan: PushLoan, notification: PushNotification, fetcher: typeof fetch = fetch): Promise<ApnsOutcome> => {
    if (!isPushService(loan.endpoint)) {
        return { verdict: `transient`, reason: `the lent browser names no push service` };
    }
    try {
        const { cipherText } = encrypt(loan.p256dh, loan.auth, JSON.stringify(notification), `aes128gcm`);
        const response = await fetcher(loan.endpoint, {
            method: `POST`,
            headers: {
                authorization: loan.authorization,
                "content-encoding": `aes128gcm`,
                "content-type": `application/octet-stream`,
                ttl: String(TTL_SECONDS),
                urgency: `high`,
            },
            body: new Uint8Array(cipherText),
            redirect: `error`,
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        // The status is the whole answer; what cannot be cancelled is dropped with the connection.
        await response.body?.cancel().catch(() => undefined);
        if (response.ok) {
            return { verdict: `delivered` };
        }
        return DEAD.has(response.status) ? { verdict: `dead` } : { verdict: `transient`, reason: `the push service answered ${response.status}` };
    } catch (error) {
        return { verdict: `transient`, reason: errorMessage(error) };
    }
};
