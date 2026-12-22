import type { PhoneSignalRow } from "@intentic/sandbox-contract/schemas/phone-rules";
import type { PhoneRecord, PhoneRulesStore } from "./phone-rules-store.js";
import type { PhoneHeard, PhoneSignalsStore } from "./phone-signals-store.js";

// The two stores of a phone's rules, held in memory with the same promises the files make.

export const memoryPhoneRules = (): PhoneRulesStore => {
    const records = new Map<string, PhoneRecord>();
    return {
        all: async () => Object.fromEntries(records),
        get: async (id) => records.get(id),
        update: async (id, change) => {
            const after = change(records.get(id));
            if (after === undefined) {
                records.delete(id);
            } else {
                records.set(id, after);
            }
            return after;
        },
        rekey: async (from, to) => {
            const moved = records.get(from);
            if (moved !== undefined && from !== to) {
                records.delete(from);
                records.set(to, moved);
            }
        },
    };
};

export const memoryPhoneSignals = (): PhoneSignalsStore => {
    const heard = new Map<string, PhoneHeard>();
    const kept = new Map<string, PhoneSignalRow[]>();
    const of = (id: string): PhoneHeard => heard.get(id) ?? { after: 0 };
    return {
        heard: async (id) => of(id),
        hear: async (id, change) => {
            const after = change(of(id));
            heard.set(id, after);
            return after;
        },
        append: async (id, rows) => void kept.set(id, [...(kept.get(id) ?? []), ...rows]),
        page: async (id, { limit }) => ({ signals: (kept.get(id) ?? []).toReversed().slice(0, limit) }),
        rekey: async (from, to) => {
            heard.set(to, of(from));
            kept.set(to, kept.get(from) ?? []);
            heard.delete(from);
            kept.delete(from);
        },
        forget: async (id) => {
            heard.delete(id);
            kept.delete(id);
        },
    };
};
