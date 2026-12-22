/* WHY A SOURCE CAN'T BE READ, IN THE READER'S TERMS. The poller stores the read's own error (`Source returned HTTP 404`,
   `Relay connection failed`, a parser's complaint); a reader needs what happened and what to do about it. Each reason
   has a sentence for each (locales `diagnosis.<reason>.reason` / `.step`), and `retries` says whether waiting is itself
   the fix, since the poller tries again on its own with a growing backoff. */
import type { Source } from "./wire";

export type Diagnosis = `gone` | `refused` | `busy` | `down` | `unreachable` | `address` | `tooBig` | `relays` | `unknown`;

// Transient: the site or the network, not the address. Waiting (or "Try again") is the fix.
const RETRIES: ReadonlySet<Diagnosis> = new Set([`busy`, `down`, `unreachable`, `relays`]);

export const retries = (diagnosis: Diagnosis): boolean => RETRIES.has(diagnosis);

const byStatus = (status: number): Diagnosis => {
    if (status === 404 || status === 410) {
        return `gone`;
    }
    if (status === 429) {
        return `busy`;
    }
    if (status >= 500) {
        return `down`;
    }
    return status === 408 ? `unreachable` : `refused`;
};

export const diagnose = (error: string): Diagnosis => {
    const status = /\bHTTP (\d{3})\b/u.exec(error);
    if (status !== null) {
        return byStatus(Number(status[1]));
    }
    if (/\brelays?\b/iu.test(error)) {
        return `relays`;
    }
    if (/size limit|response limit|larger than/iu.test(error)) {
        return `tooBig`;
    }
    if (/not public|private address|only https|credentials|^Expected a /iu.test(error)) {
        return `address`;
    }
    if (/timed? ?out|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|fetch failed|network|lookup|resolve|socket|aborted|redirect/iu.test(error)) {
        return `unreachable`;
    }
    return `unknown`;
};

/** The sources the feed warns about: on, and failing at their last read. One that is off is not being read at all. */
export const failingSources = (sources: readonly Source[]): readonly Source[] => sources.filter((source) => source.enabled && source.lastError !== null);
