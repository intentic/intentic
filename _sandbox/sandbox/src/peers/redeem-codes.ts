import { randomInt } from "node:crypto";
import { SHORT_CODE_ALPHABET } from "@intentic/sandbox-contract/schemas/short-codes";
import type { Context } from "hono";
import type { AppEnv } from "../app-env.js";
import { callerOf } from "../http/remote-ip.js";
import { allowance } from "@intentic/base/allowance";
import type { SyncMode } from "./enrollment.js";

// SHORT CODES: what a copy-paste command carries instead of a token. The sandbox mints one beside each device or sync
// token it hands out, and the install script redeems it here, at POST /system/redeem/<code>, for the
// values it needs. So the command a person pastes (`irm https://intentic.dev/device/<host>/<CODE> | iex`) holds
// nothing that outlives ten minutes or a single use, and nothing lands in shell history but the code.
// In memory, like the pairings the codes stand for: a daemon restart loses both, which costs a fresh command. Never
// logged, never written to /history.

// Crockford base32: no I, L, O or U, so a code read aloud or retyped from a screen has no look-alikes (the contract's).
export const CODE_ALPHABET = SHORT_CODE_ALPHABET;
// 8 characters of 32: 40 bits, walked only through the rate limit below.
const CODE_LENGTH = 8;

// What a code hands its redeemer. Each kind is one card's command: a device's install, a folder's sync.
export type CodeGrant =
    | { readonly kind: "device"; readonly pairToken: string }
    | {
          readonly kind: "sync";
          readonly pairToken: string;
          readonly mode: SyncMode;
          readonly syncDir?: string | undefined;
          readonly takeover?: boolean | undefined;
      };

export interface RedeemCodes {
    // Mints a code for `grant`, good for `ttlSeconds` (the lifetime of the token it stands for) and one redemption.
    // `onRedeem` runs when the code is redeemed in time, for a token whose clock should start there instead.
    readonly mint: (grant: CodeGrant, ttlSeconds: number, options?: { readonly onRedeem?: () => void }) => string;
    // Spends the code: what it granted, or undefined when unknown, expired or already used.
    readonly redeem: (presented: string) => CodeGrant | undefined;
}

// The code as typed, read the way people retype codes: any case, one hyphen in the middle, and Crockford's reading of
// the letters the alphabet leaves out (I and L as 1, O as 0). Undefined when it cannot be a code at all.
export const normalizeCode = (presented: string): string | undefined => {
    const match = /^([0-9A-Z]{4})-?([0-9A-Z]{4})$/.exec(presented.trim().toUpperCase());
    if (match === null) {
        return undefined;
    }
    const read = `${match[1]}${match[2]}`.replaceAll(/[IL]/g, "1").replaceAll("O", "0");
    return [...read].every((char) => CODE_ALPHABET.includes(char)) ? read : undefined;
};

const freshCode = (): string => Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");

export const redeemCodes = (now: () => number = Date.now): RedeemCodes => {
    const live = new Map<string, { readonly grant: CodeGrant; readonly expiresAt: number; readonly onRedeem?: (() => void) | undefined }>();
    return {
        mint: (grant, ttlSeconds, options) => {
            const at = now();
            // Swept on mint, the one call that is neither hot nor latency-bound, as pairings are.
            for (const [code, held] of live) {
                if (held.expiresAt <= at) {
                    live.delete(code);
                }
            }
            let code = freshCode();
            while (live.has(code)) {
                code = freshCode();
            }
            live.set(code, { grant, expiresAt: at + ttlSeconds * 1000, onRedeem: options?.onRedeem });
            return code;
        },
        redeem: (presented) => {
            const code = normalizeCode(presented);
            if (code === undefined) {
                return undefined;
            }
            const held = live.get(code);
            // Deleted before anything else: single use whatever the answer.
            live.delete(code);
            if (held === undefined || held.expiresAt <= now()) {
                return undefined;
            }
            held.onRedeem?.();
            return held.grant;
        },
    };
};

// The answer's body: `KEY=value` lines, the format the platform's setup-code claim answers in and `ic`'s kv_lines reads.
export const grantLines = (grant: CodeGrant, sandboxUrl: string): string => {
    const lines: [string, string][] = [
        ["KIND", grant.kind],
        ["SANDBOX_URL", sandboxUrl],
        ["PAIR_TOKEN", grant.pairToken],
    ];
    if (grant.kind === "sync") {
        // Informational: the mode rides in the pairing itself, which the sandbox reads at enrollment.
        lines.push(["MODE", grant.mode]);
        if (grant.syncDir !== undefined) {
            lines.push(["SYNC_DIR", grant.syncDir]);
        }
        if (grant.takeover === true) {
            lines.push(["TAKEOVER", "1"]);
        }
    }
    return `${lines.map(([key, value]) => `${key}=${value}`).join("\n")}\n`;
};

// Failed redemptions a minute: per caller, and over everyone, so 40 bits cannot be walked from one address or many: over
// a code's ten minutes the second is sixty thousand tries at 2^40. It was 300 before 2026-12-24, which a stranger with a
// handful of addresses could keep used up, and then no device installed at all.
export const REDEEM_FAILURES_PER_IP = 20;
export const REDEEM_FAILURES_OVERALL = 6000;
const WINDOW_MS = 60_000;

export const INVALID_CODE = "This code is not valid any more: get a new command from the card it came from.\n";
const TOO_MANY = "Too many invalid codes were tried: wait a minute, then get a new command from the card it came from.\n";

// The failure counts behind the limits above, in memory. A caller no proxy named (undefined) counts against everyone's
// alone: under a name they all shared, the first to guess would shut out the rest.
export interface RedeemLimits {
    // Whether this caller, or everyone together, is already over a limit.
    readonly exhausted: (caller: string | undefined, at: number) => boolean;
    readonly fail: (caller: string | undefined, at: number) => void;
    // How many callers are held: what a test reads to see it stays bounded.
    readonly size: () => number;
}

export const redeemLimits = (): RedeemLimits => {
    const callers = allowance(REDEEM_FAILURES_PER_IP, WINDOW_MS / REDEEM_FAILURES_PER_IP);
    const everyone = allowance(REDEEM_FAILURES_OVERALL, WINDOW_MS / REDEEM_FAILURES_OVERALL, 1);
    return {
        exhausted: (caller, at) => (caller !== undefined && !callers.left(caller, at)) || !everyone.left("all", at),
        fail: (caller, at) => {
            if (caller !== undefined) {
                callers.spend(caller, at);
            }
            everyone.spend("all", at);
        },
        size: callers.size,
    };
};

// POST /system/redeem/{code}: public, a device's first contact with this sandbox, as the pairing redemptions are. Only
// a failure counts against the limits, and a caller already over them is refused before the code is even looked at,
// so a walk cannot keep guessing and a valid code is never spent on an answer its redeemer does not get.
export const createRedeemRoute = (deps: {
    readonly codes: RedeemCodes;
    readonly sandboxUrl: () => string;
    readonly now?: () => number;
    readonly limits?: RedeemLimits;
}) => {
    const now = deps.now ?? Date.now;
    const limits = deps.limits ?? redeemLimits();
    return (c: Context<AppEnv>): Response => {
        const at = now();
        const caller = callerOf(c);
        const plain = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" };
        if (limits.exhausted(caller, at)) {
            return new Response(TOO_MANY, { status: 429, headers: plain });
        }
        const grant = deps.codes.redeem(c.req.param("code") ?? "");
        if (grant === undefined) {
            limits.fail(caller, at);
            return new Response(INVALID_CODE, { status: 404, headers: plain });
        }
        return new Response(grantLines(grant, deps.sandboxUrl()), { status: 200, headers: plain });
    };
};
