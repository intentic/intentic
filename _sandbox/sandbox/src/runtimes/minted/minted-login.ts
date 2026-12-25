import { randomUUID } from "node:crypto";
import type { LoginStatus, OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { type MintedProvider, type MintedVariant, mintedVariant } from "@intentic/sandbox-contract/models/provider-specs";
import type { AllowanceGroup } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { SignInCatcher } from "@intentic/sandbox-contract/schemas/loopback-catch";
import type { Logger } from "pino";
import { type ArmedCatch, armLoopbackCatch, liveCatchersOf, type LoopbackBridgeDeps, type LoopbackTarget } from "../../agent/providers/accounts/loopback-bridge.js";
import { signInOutcomes } from "../../agent/providers/accounts/sign-in-outcomes.js";
import { opt } from "../../opt.js";
import type { MintedStore } from "./minted-credentials.js";

// Sign-in flow shared by every minted provider: the vendor's token isn't an inference credential, so a driver's real
// job is minting the vendor's own API key from it and handing back a card in the meantime. Handshake, expiry,
// cancellation, pasted-address parsing, state check, store write and logging all live here once. `start` returns once
// there's a page to open; the poll/mint/write continue as a floating promise.

// What a sign-in produces: the vendor's own API key, and whatever it managed to learn about whose it is.
export interface MintedCredential {
    readonly apiKey: string;
    readonly email?: string;
    // The sign-in's own token, kept only where the vendor says what the plan has left to it and not to the key (Meta).
    readonly signInToken?: string;
    // What the plan has left, where the answer that minted the key said that too (Meta), empty where it named no figure:
    // asked again at once, that endpoint refuses.
    readonly allowance?: readonly AllowanceGroup[];
}

// What the driver hands back once there's something for the user to do; `settle` finishes the job, called once by the
// machinery below, never by a route.
export interface MintedLoginAttempt {
    readonly url: string;
    // The one-time code the page will ask for, where the vendor issues one. Blank when the page is already addressed to
    // this attempt (Z.ai's is, Meta's is not).
    readonly code: string;
    // For a redirect flow, the marker the landing address carries so the panel can recognise a pasted URL as this
    // attempt's; blank for a device flow.
    readonly state: string;
    // The vendor's own deadline where published, so a card stops waiting when the flow actually died, not when a local
    // constant runs out.
    readonly expiresAt: number;
    // For a redirect flow, where the vendor sends the browser: watched on the owner's own machines where they can
    // (loopback-bridge.ts), so the sign-in finishes without the paste. Absent for a device flow.
    readonly loopback?: Pick<LoopbackTarget, "host" | "port" | "path">;
    readonly settle: () => Promise<MintedCredential>;
}

export interface MintedLoginContext {
    readonly variant: MintedVariant;
    // Aborted by a cancel, a disconnect, or the deadline. A driver polling upstream must give up on it.
    readonly signal: AbortSignal;
    // The authorization code from the address the browser dead-ended on; only a redirect driver awaits this. A code,
    // not the URL, since parsing and the state check belong to completeMintedLogin alone.
    readonly grant: () => Promise<string>;
    readonly fetchImpl: typeof fetch;
}

export type MintedLoginDriver = (context: MintedLoginContext) => Promise<MintedLoginAttempt>;

// Floor for a vendor that publishes no deadline of its own; both current flows do publish one, so this rarely applies.
const DEFAULT_LOGIN_WINDOW_MS = 10 * 60_000;

const STOPPED = "The sign-in was stopped or ran out of time: start it again.";
const NOT_WAITING = "That sign-in is no longer waiting: start it again.";

interface PendingLogin {
    readonly provider: MintedProvider;
    readonly variant: MintedVariant;
    // The state this attempt issued, matched against a pasted address. Blank for a device flow.
    readonly state: string;
    readonly abort: AbortController;
    // The authorization code a redirect driver waits for: resolved with the parsed one, or rejected outright for an address
    // that carried the vendor's error instead, so the card says so at once rather than spinning until the deadline.
    readonly grant: PromiseWithResolvers<string>;
    // The watch on the owner's machines for a redirect flow's landing, read by status for who still watches.
    readonly caught: ArmedCatch | undefined;
}

// Every sign-in this daemon is waiting on, by handshake id, in memory on purpose: a restart correctly drops any attempt
// in flight, since its poll died with the process.
const pending = new Map<string, PendingLogin>();

const outcomes = signInOutcomes();

export interface StartedMintedLogin {
    readonly url: string;
    readonly code: string;
    readonly state: string;
    readonly flow: "device" | "redirect";
    readonly variant: string;
    readonly handshake: string;
    readonly expiresAt: number;
    readonly catchers: SignInCatcher[];
}

export interface MintedLoginDeps {
    readonly provider: MintedProvider;
    // Which estate to sign in to. Absent takes the provider's default, which is what a provider with a single estate
    // always sends.
    readonly variant?: string;
    readonly driver: MintedLoginDriver;
    readonly store: MintedStore;
    readonly logger: Logger;
    // Told the account once its credential lands: the provider's cached model list is dropped, so the picker reads the new
    // account's catalog instead of serving the seed for the rest of the TTL, and its allowance is filed or read.
    readonly onConnected: (account: OauthAccount, allowance: MintedCredential["allowance"]) => void;
    readonly fetchImpl?: typeof fetch;
    // The owner's devices and browsers, to watch a redirect's loopback landing on; absent watches nothing.
    readonly bridge?: LoopbackBridgeDeps;
}

// Begins a sign-in; resolves once the vendor hands back a page to open, while the rest continues in the background and
// lands as a new account row.
export const startMintedLogin = async (deps: MintedLoginDeps): Promise<StartedMintedLogin> => {
    const variant = mintedVariant(deps.provider, deps.variant);
    if (variant === undefined) {
        // Refused rather than defaulted: a misspelled estate id would mint a key whose turns cannot use it.
        throw new Error(`${deps.provider} has no "${deps.variant ?? ""}" sign-in.`);
    }
    const handshake = randomUUID();
    const abort = new AbortController();
    const grant = Promise.withResolvers<string>();
    // Nothing awaits this promise on a device flow, and an unhandled rejection still warns at the process level, so
    // it's claimed here.
    grant.promise.catch(() => undefined);

    const attempt = await deps.driver({
        variant,
        signal: abort.signal,
        grant: () => grant.promise,
        fetchImpl: deps.fetchImpl ?? fetch,
    });
    const expiresAt = attempt.expiresAt > Date.now() ? attempt.expiresAt : Date.now() + DEFAULT_LOGIN_WINDOW_MS;
    const timer = setTimeout(() => abort.abort(), Math.max(1_000, expiresAt - Date.now()));
    timer.unref();
    // The landing, caught on the owner's machine, goes through exactly the paste's own door (state check included).
    const caught =
        attempt.loopback === undefined || deps.bridge === undefined || attempt.state === ""
            ? undefined
            : armLoopbackCatch(deps.bridge, { id: handshake, ...attempt.loopback, state: attempt.state, expiresAt, title: variant.label }, async (url) =>
                  completeMintedLogin({ provider: deps.provider, handshake, redirectUrl: url }),
              );
    pending.set(handshake, { provider: deps.provider, variant, state: attempt.state, abort, grant, caught });
    // A redirect driver is waiting on the grant, which nobody brings to an attempt that was stopped or ran out of time:
    // refused here, or that attempt would read as waiting for ever.
    abort.signal.addEventListener(
        "abort",
        () => {
            caught?.disarm();
            grant.reject(new Error(STOPPED));
        },
        { once: true },
    );

    void attempt
        .settle()
        .then(async (credential) => {
            // Stopped or disconnected while the vendor was minting: the key must not land in a store just cleared.
            abort.signal.throwIfAborted();
            const account = await deps.store.connect({
                apiKey: credential.apiKey,
                variant: variant.id,
                ...opt("email", credential.email),
                ...opt("signInToken", credential.signInToken),
            });
            deps.onConnected(account, credential.allowance);
            outcomes.settled(handshake, { status: "ok", account });
            deps.logger.info({ provider: deps.provider, variant: variant.id, account: account.id }, "minted provider: sign-in completed");
        })
        .catch((error: unknown) => {
            if (abort.signal.aborted) {
                outcomes.settled(handshake, { status: "error", error: STOPPED });
                deps.logger.info({ provider: deps.provider, handshake }, "minted provider: sign-in abandoned");
                return;
            }
            outcomes.settled(handshake, { status: "error", error: error instanceof Error && error.message !== "" ? error.message : "The sign-in failed." });
            deps.logger.warn({ err: error, provider: deps.provider, variant: variant.id }, "minted provider: sign-in failed");
        })
        .finally(() => {
            clearTimeout(timer);
            caught?.disarm();
            pending.delete(handshake);
        });

    return {
        url: attempt.url,
        code: attempt.code,
        state: attempt.state,
        flow: variant.flow,
        variant: variant.id,
        handshake,
        expiresAt,
        catchers: [...((await caught?.ready) ?? [])],
    };
};

// Where one attempt stands, for a card watching it: waiting while it is pending, then how it ended.
export const mintedLoginStatus = (provider: MintedProvider, handshake: string): LoginStatus => {
    const entry = pending.get(handshake);
    if (entry !== undefined && entry.provider === provider) {
        return { status: "wait", ...liveCatchersOf(entry.caught) };
    }
    return outcomes.of(handshake) ?? { status: "error", error: NOT_WAITING };
};

// Parses the grant out of a pasted address (or bare query string); `authCode` is checked before `code`, since BigModel
// names it the first way and every other OAuth the second.
const parseRedirect = (redirectUrl: string): { readonly code: string; readonly state: string; readonly error?: string } => {
    const text = redirectUrl.trim();
    const query = (() => {
        try {
            return new URL(text).searchParams;
        } catch {
            const marker = text.indexOf("?");
            return new URLSearchParams(marker >= 0 ? text.slice(marker + 1) : text);
        }
    })();
    const error = query.get("error_description")?.trim() || query.get("error")?.trim();
    return {
        code: (query.get("authCode") ?? query.get("code") ?? "").trim(),
        state: (query.get("state") ?? "").trim(),
        ...(error !== undefined && error !== "" ? { error } : {}),
    };
};

// Delivers the address a redirect sign-in dead-ended on; throws with something the card can show, but the sign-in
// itself continues in the background regardless.
export const completeMintedLogin = (input: { readonly provider: MintedProvider; readonly handshake: string; readonly redirectUrl: string }): void => {
    const entry = pending.get(input.handshake);
    if (entry === undefined || entry.provider !== input.provider) {
        throw new Error(NOT_WAITING);
    }
    if (entry.variant.flow !== "redirect") {
        // A device sign-in has nothing to hand back; without this, a confused caller would be told nothing while the
        // poll carried on.
        throw new Error(`The ${entry.variant.label} sign-in finishes on its own: there is nothing to paste back.`);
    }
    const parsed = parseRedirect(input.redirectUrl);
    if (parsed.error !== undefined) {
        entry.grant.reject(new Error(parsed.error));
        throw new Error(parsed.error);
    }
    if (parsed.code === "") {
        throw new Error("That address carries no authorization code: copy the whole address the browser landed on.");
    }
    // Checked against our own copy, never a value the caller sent: a mismatch is an address from a different sign-in,
    // and redeeming it would attach somebody else's grant.
    if (entry.state !== "" && parsed.state !== entry.state) {
        throw new Error("That address belongs to a different sign-in: use the one this attempt opened.");
    }
    entry.grant.resolve(parsed.code);
};

// Stop waiting on a sign-in nobody completed. Unknown ids are a no-op: the attempt has already expired or already
// landed, both the state the caller wanted.
export const cancelMintedLogin = (provider: MintedProvider, handshake: string): void => {
    const entry = pending.get(handshake);
    if (entry === undefined || entry.provider !== provider) {
        return;
    }
    entry.abort.abort();
    pending.delete(handshake);
};

// Abandons every in-flight attempt for one provider, what a disconnect owes: a running poll would otherwise land a
// fresh credential into a store just cleared.
export const cancelMintedLoginsFor = (provider: MintedProvider): void => {
    for (const [handshake, entry] of pending) {
        if (entry.provider === provider) {
            entry.abort.abort();
            pending.delete(handshake);
        }
    }
};
