import type { QueuedCall } from "@intentic/sandbox-contract/schemas/needs";
import { formatMoney } from "@intentic/ui/format";

// A queued call as its card reads it (NeedQueuedCall, NeedQueuedBody): what it would spend, where it would run, and the
// exact text it would carry out. Pure.

/** A payment's figure the reader's way: dollars as formatMoney says them, the challenge's own text where it is no number. */
export const queuedAmount = (usd: string): string => {
    const value = Number(usd);
    return usd.trim() !== `` && Number.isFinite(value) ? formatMoney(value) : `$${usd}`;
};

/** The call's exact text, and whether a shell would read it (coloured as one) rather than words typed, an app or a request line. */
export const queuedText = (call: QueuedCall): { readonly text: string; readonly shell: boolean } | undefined => {
    switch (call.gate) {
        case `device-command`:
            return { text: call.program, shell: call.how === `command` || call.how === `phone-command` };
        case `secret-send`:
            return call.text === undefined ? undefined : { text: call.text, shell: true };
        case `outward`:
            return { text: call.text, shell: true };
        case `payment`:
            return { text: `${call.method} ${call.url}`, shell: false };
    }
};

/**
 * The environment a device call names (run_command's `in`), the way the computer reads it (machine environments/crossing.ts
 * `targetOf`): WSL's default distro, a distro by name, or the Windows side from inside a distro. Any other word is the
 * computer's to refuse, and the card shows it as the call gave it.
 */
export type QueuedEnvironment =
    | { readonly kind: `wsl`; readonly distro: string | undefined }
    | { readonly kind: `windows` }
    | { readonly kind: `named`; readonly name: string };

export const queuedEnvironment = (named: string): QueuedEnvironment => {
    if (named === `windows`) {
        return { kind: `windows` };
    }
    if (named === `wsl`) {
        return { kind: `wsl`, distro: undefined };
    }
    return named.startsWith(`wsl:`) && named.length > `wsl:`.length ? { kind: `wsl`, distro: named.slice(`wsl:`.length) } : { kind: `named`, name: named };
};
