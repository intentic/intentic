import { randomUUID } from "node:crypto";
import { PHONE_CLOSURES_MAX, type PhoneClosure, type PhoneInstead, type PhoneApps } from "@intentic/sandbox-contract/schemas/phone-rules";
import { opt } from "../../opt.js";
import type { PhoneRecords } from "./phone-records.js";
import { PhoneRulesRefused } from "./phone-refusal.js";
import type { PhoneRulesDeps } from "./phone-rules-deps.js";
import type { PhoneRecord } from "./phone-rules-store.js";

/* Apps closed for a while, and opened again before their time. */

const MINUTE_MS = 60_000;
// How long one that is over stays on record, so what the phone reports of it late still has its name.
const CLOSURE_KEPT_MS = 2 * 24 * 60 * MINUTE_MS;
const CLOSURES_KEPT = 100;

export interface CloseAsk {
    readonly apps: PhoneApps;
    readonly after: number;
    readonly minutes: number;
    readonly why?: string | undefined;
    readonly instead?: PhoneInstead | undefined;
}

export interface PhoneClosing {
    // `manages`: whoever manages the phone does it, or an agent working for nobody else. Any other agent closes what the
    // manager lets it, and opens only what an agent like it closed.
    readonly close: (
        id: string,
        ask: CloseAsk,
        by: { readonly manages: boolean },
    ) => Promise<{ readonly record: PhoneRecord; readonly closure: PhoneClosure }>;
    readonly open: (id: string, closure: string, by: { readonly manages: boolean }) => Promise<PhoneRecord>;
}

export const standingClosures = (record: Pick<PhoneRecord, "closures">, now: number): PhoneClosure[] =>
    record.closures.filter((closure) => closure.until > now);

export const createPhoneClosing = (deps: Pick<PhoneRulesDeps, "now">, { known, change }: Pick<PhoneRecords, "known" | "change">): PhoneClosing => ({
    close: async (id, { apps, after, minutes, why, instead }, { manages }) => {
        await known(id);
        const at = deps.now();
        const from = at + after * MINUTE_MS;
        const closure: PhoneClosure = {
            id: `closed-${randomUUID()}`,
            apps,
            from,
            until: from + minutes * MINUTE_MS,
            by: manages ? "manager" : "agent",
            ...opt("why", why),
            ...opt("instead", instead),
        };
        const record = await change(id, (before) => {
            if (!manages && before.config.managed && !before.config.agent.tighten) {
                throw new PhoneRulesRefused(
                    "forbidden",
                    "Not yours to close: whoever manages this phone has not let an agent tighten its rules. Ask them with `set_rules`, or for that switch on the phone's page.",
                );
            }
            if (standingClosures(before, at).length >= PHONE_CLOSURES_MAX) {
                throw new PhoneRulesRefused(
                    "invalid",
                    `A phone holds ${String(PHONE_CLOSURES_MAX)} of these at once: end one first, or make it a rule.`,
                );
            }
            return { ...before, closures: [...before.closures.filter((one) => one.until > at - CLOSURE_KEPT_MS).slice(1 - CLOSURES_KEPT), closure] };
        });
        return { record, closure };
    },
    open: async (id, closureId, { manages }) => {
        await known(id);
        const at = deps.now();
        return change(id, (before) => {
            const closure = standingClosures(before, at).find((one) => one.id === closureId);
            if (closure === undefined) {
                throw new PhoneRulesRefused("missing", "Those apps are open again already.");
            }
            if (!manages && before.config.managed && closure.by === "manager") {
                throw new PhoneRulesRefused(
                    "forbidden",
                    "Not yours to open: whoever manages this phone closed them. `give_time` on it asks them for some minutes.",
                );
            }
            return {
                ...before,
                closures: before.closures.map((one) => (one.id === closureId ? { ...one, from: Math.min(one.from, at), until: at } : one)),
            };
        });
    },
});
