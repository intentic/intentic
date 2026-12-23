import type { OpenCodeClient } from "@opencode/client";
import { sleep } from "@intentic/base/async";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { Services } from "../../composition.js";
import { forgetAccountState } from "../../agent/providers/accounts/account-identity.js";
import type { AccountDoor } from "../../agent/providers/provider-module.js";
import { opt } from "../../opt.js";
import type { AnswerWatch } from "../../usage/drift/answer-vocabulary.js";
import type { HeadroomSource } from "../../usage/headroom.js";
import type { OpenCodeLease } from "../opencode/opencode.js";
import { OPENCODE_XAI_PROVIDER } from "../opencode/xai-models.js";

// xAI subscription OAuth relayed through OpenCode, which owns the protocol and token storage. Uses the headless
// device-code flow (the browser flow needs a loopback callback a remote daemon can't get): `start` returns the
// pre-filled verification URL, the poll below waits on OpenCode's own exchange, no paste-back so no `complete`. This
// door keeps one xAI sign-in, so the list is 0 or 1 and its id is OpenCode's provider id.

const grokAccount: OauthAccount = { id: OPENCODE_XAI_PROVIDER, label: "Grok", connectedAt: 0 };
// OpenCode 2's id for xAI's device-code method ("SuperGrok Subscription").
const DEVICE_METHOD = "device";
// The longest a sign-in is waited on, whatever OpenCode says its attempt allows.
const DEVICE_WINDOW_MS = 15 * 60_000;
type PollPause = (signal: AbortSignal) => Promise<void>;
const pollPause: PollPause = (signal) => sleep(5_000, { signal });

// OpenCode fills its integration catalog just after it starts listening: until then it answers that xAI is unknown, and
// then, for a moment, lists xAI with its API-key methods alone, before its own xAI plugin adds the sign-in. A connect sent
// in that moment is a bare HTTP 500 ("OAuth method not found: xai/device" in its log, 2.6.7), so the method is what is
// waited for, not the integration.
const CATALOG_WAIT_MS = 10_000;
const awaitDeviceMethod = async (client: OpenCodeClient): Promise<void> => {
    const deadline = Date.now() + CATALOG_WAIT_MS;
    // allow(product-polling): OpenCode says nothing when its integration catalog has loaded (2.4.5), so a just-booted server is asked again every 250 ms for at most ten seconds
    for (;;) {
        try {
            const { data } = await client.integration.get({ integrationID: OPENCODE_XAI_PROVIDER });
            if (data.methods.some((method) => method.type === "oauth" && method.id === DEVICE_METHOD)) {
                return;
            }
            if (Date.now() > deadline) {
                throw new Error("OpenCode isn't offering the SuperGrok sign-in. Try again in a moment, or connect Grok Build instead.");
            }
        } catch (error) {
            if ((error as { readonly name?: unknown }).name !== "IntegrationNotFoundError" || Date.now() > deadline) {
                throw error;
            }
        }
        await sleep(250);
    }
};

const startDevice = async (client: OpenCodeClient): Promise<{ attempt: string; url: string; code: string; expiresAt: number }> => {
    await awaitDeviceMethod(client);
    const { data } = await client.integration.oauth.connect({ integrationID: OPENCODE_XAI_PROVIDER, methodID: DEVICE_METHOD });
    // The URL's user_code is authoritative; the instructions say the same code in a sentence, the fallback.
    const code = new URL(data.url).searchParams.get("user_code") ?? data.instructions;
    return { attempt: data.attemptID, url: data.url, code, expiresAt: Math.min(data.time.expires, Date.now() + DEVICE_WINDOW_MS) };
};

// Hears xAI's credential land on the server's stream (or the stream come back, having perhaps missed it): a pause then
// ends at once, or the next one is skipped when it landed while nobody was pausing.
const credentialLanding = (lease: Pick<OpenCodeLease, "listen">) => {
    let landed = false;
    let wake = (): void => {};
    const land = (): void => {
        landed = true;
        wake();
    };
    const stop = lease.listen({
        event: (event) => {
            if (event.type === "credential.updated" && event.data.integrationID === OPENCODE_XAI_PROVIDER) {
                land();
            }
        },
        resumed: land,
        lost: () => {},
    });
    const pause = async (wait: PollPause, signal: AbortSignal): Promise<void> => {
        if (!landed) {
            const woken = new AbortController();
            wake = () => woken.abort();
            // allow(silent-catch): cut short by the caller, which the poll reads next, or by the credential landing, which reads the attempt now
            await wait(AbortSignal.any([signal, woken.signal])).catch(() => {});
            wake = () => {};
        }
        landed = false;
    };
    return { pause, stop };
};

// OpenCode exchanges the device code itself and keeps the attempt in process memory, so the caller holds its runtime
// lease until this ends; an attempt given up on is cancelled, which stops OpenCode polling xAI for it. An approved
// sign-in stores xAI's credential, which OpenCode says on its stream at once (`credential.updated`), and the attempt is
// read then; a failed or expired one says nothing (2.4.5), so a pause also ends on its own and the attempt is read anyway.
const pollDeviceApproval = async (lease: Pick<OpenCodeLease, "client" | "listen">, attempt: string, signal: AbortSignal, pause: PollPause): Promise<void> => {
    const { client } = lease;
    const landing = credentialLanding(lease);
    try {
        // allow(product-polling): OpenCode publishes nothing when a device attempt fails or expires, so the attempt is read again after each pause, and at once when xAI's credential lands
        while (!signal.aborted) {
            await landing.pause(pause, signal);
            if (signal.aborted) {
                break;
            }
            try {
                const { data } = await client.integration.oauth.status({ integrationID: OPENCODE_XAI_PROVIDER, attemptID: attempt }, { signal });
                if (data.status !== "pending") {
                    return;
                }
            } catch (error) {
                // An attempt OpenCode no longer knows is over; anything else is transient: keep polling until approval or
                // the caller's deadline or cancellation.
                if ((error as { readonly name?: unknown }).name === "IntegrationAttemptNotFoundError") {
                    return;
                }
            }
        }
    } finally {
        landing.stop();
    }
    // allow(silent-catch): an attempt that already ended has nothing left to cancel
    await client.integration.oauth.cancel({ integrationID: OPENCODE_XAI_PROVIDER, attemptID: attempt }).catch(() => {});
};

export type GrokAccountDeps = Pick<Services, "accountUsage" | "openCode" | "headroom" | "providerRefusals">;

// How long a forced list waits for the re-measure it asked for, longer than xAI is waited on in all but the worst case.
const FORCED_USAGE_WAIT_MS = 9_000;

/** What OpenCode's one xAI sign-in has left; no target while it holds none. */
export const openCodeGrokHeadroom = (openCode: Pick<Services["openCode"], "connected" | "xaiUsage">, watch: AnswerWatch): HeadroomSource => ({
    targets: async () =>
        (await openCode.connected(OPENCODE_XAI_PROVIDER))
            ? [{ key: OPENCODE_XAI_PROVIDER, provider: "grok", whole: true, read: () => openCode.xaiUsage(watch) }]
            : [],
});

export const grokAccountDoor = (services: GrokAccountDeps, options: { readonly pause?: PollPause } = {}): AccountDoor => {
    let poll: { readonly handshake: string; readonly controller: AbortController } | undefined;
    const measure = (withinMs?: number): Promise<void> =>
        services.headroom.refresh({ scope: { providers: ["grok"], account: OPENCODE_XAI_PROVIDER }, maxAgeMs: 0, watched: true, ...opt("withinMs", withinMs) });
    return {
        start: async () => {
            const lease = await services.openCode.acquire({ providerID: OPENCODE_XAI_PROVIDER });
            let handedOff = false;
            try {
                const authorization = await startDevice(lease.client);
                poll?.controller.abort();
                const controller = new AbortController();
                const handshake = crypto.randomUUID();
                const { expiresAt } = authorization;
                const expiry = setTimeout(() => controller.abort(), Math.max(0, expiresAt - Date.now())).unref();
                poll = { handshake, controller };
                void pollDeviceApproval(lease, authorization.attempt, controller.signal, options.pause ?? pollPause).finally(() => {
                    clearTimeout(expiry);
                    if (poll?.handshake === handshake) {
                        poll = undefined;
                    }
                    lease.release();
                    // Reads nothing where the attempt ended with no sign-in (openCodeGrokHeadroom).
                    void measure();
                });
                handedOff = true;
                return { url: authorization.url, code: authorization.code, state: "", flow: "device", variant: "", handshake, expiresAt };
            } finally {
                if (!handedOff) {
                    lease.release();
                }
            }
        },
        cancel: (handshake) => {
            if (poll?.handshake === handshake) {
                poll.controller.abort();
                poll = undefined;
            }
        },
        // Unforced, what is on file: serviceability lists on every judgement, and each settled turn re-reads its account.
        list: async (force) => {
            if (!(await services.openCode.connected(OPENCODE_XAI_PROVIDER))) {
                return [];
            }
            if (force) {
                await measure(FORCED_USAGE_WAIT_MS);
            }
            return [{ ...grokAccount, ...opt("usage", (await services.accountUsage.read())[OPENCODE_XAI_PROVIDER]) }];
        },
        rename: async () => {
            throw new Error("The Grok account is OpenCode's to name: it holds the credential, and there is only ever one.");
        },
        identityOf: () => undefined,
        forget: async (id) => {
            await Promise.all([services.openCode.disconnect(OPENCODE_XAI_PROVIDER), forgetAccountState(services, "grok", id)]);
        },
    };
};
