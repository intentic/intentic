import type { QueuedCall } from "@intentic/sandbox-contract/schemas/needs";
import { formatMoney } from "@intentic/ui/format";

// A queued call as its card reads it (NeedQueuedCall, NeedQueuedBody): what it would spend, and the exact text it would
// carry out. Pure.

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
        // The merchant's page the card would be bound to, whole: its host is what the card may be spent on.
        case `card`:
            return { text: call.merchantUrl, shell: false };
    }
};
