import { errorMessage } from "@intentic/base/errors";
import type { ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { MANAGED_PHONE_SWITCHES, OWN_PHONE_SWITCHES } from "@intentic/sandbox-contract/schemas/phone";
import type { PhoneRule, PhoneSignalRow } from "@intentic/sandbox-contract/schemas/phone-rules";
import { opt } from "../../opt.js";
import { phoneAlert } from "../../push/notifications.js";
import { OPERATORS } from "../../push/push-audience.js";
import { organisationRules, withoutRecovery } from "./phone-policy.js";
import type { PhoneRecords } from "./phone-records.js";
import type { PhoneRulesDeps } from "./phone-rules-deps.js";
import type { PhoneRecord } from "./phone-rules-store.js";
import type { PhoneTime } from "./phone-time.js";
import { signalWords } from "./phone-words.js";

/* What a signal already on record sets going here: what it means to the rules, and the automations waiting on it. */

// A signal older than this is kept and shown but wakes nobody: a phone back after a week tells its week, not a queue of wakes.
const STALE_SIGNAL_MS = 24 * 60 * 60_000;
const DAY_MINUTES = 1440;
const WHY_MAX = 300;

export interface PhoneHeeding {
    readonly act: (id: string, rows: readonly PhoneSignalRow[]) => Promise<void>;
    // What this sandbox says of a phone by itself, kept beside what the phone says.
    readonly said: (id: string, kind: "phone_silent" | "phone_back") => Promise<void>;
}

const listenerMessage = (id: string, row: PhoneSignalRow, record: PhoneRecord | undefined, device: string | undefined, org: readonly PhoneRule[]): ListenerMessage => {
    const { seq: _seq, at: _at, kind, key, ...facts } = row;
    return {
        provider: "phone",
        type: kind,
        id: `${id}:${key}`,
        channelId: id,
        author: { id, name: device ?? id },
        content: signalWords(row, { rules: [...org, ...(record?.config.rules ?? [])], ...opt("closures", record?.closures) }),
        timestamp: new Date(row.at).toISOString(),
        extra: { ...facts, ...opt("user", record?.config.user), managed: record?.config.managed === true },
    };
};

export const createPhoneHeeding = (deps: PhoneRulesDeps, { change }: Pick<PhoneRecords, "change">, { time }: Pick<PhoneTime, "time">): PhoneHeeding => {
    const timeAsked = async (id: string, { rule, minutes, text }: PhoneSignalRow): Promise<void> => {
        if (rule === undefined || minutes === undefined) {
            return;
        }
        const ask = { rule, minutes: Math.min(DAY_MINUTES, Math.max(1, Math.round(minutes))), ...opt("why", text?.slice(0, WHY_MAX)) };
        await time(id, ask, { manages: false, who: "phone" }).catch((error: unknown) => {
            // The rule went while the phone was away; there is nothing left to lift.
            deps.logger.info({ id, rule, reason: errorMessage(error) }, "phone rules: a request from the phone's screen was let go");
        });
    };

    const managementSaid = async (id: string, what: string): Promise<void> => {
        const management = what === "released" ? "none" : what;
        await deps.signals.hear(id, (heard) => (heard.held === undefined ? heard : { ...heard, held: { ...heard.held, management } }));
        // A managed phone's agents may do everything on it from its user's yes on: what they do there is its manager's to say,
        // on the card, and its user neither chooses it nor is asked. Read as the signal is heard and not from the save, so
        // no card opens over a phone whose user never agreed.
        if (what === "accepted") {
            await deps.switches(id, MANAGED_PHONE_SWITCHES);
        } else if (what === "released") {
            await deps.switches(id, OWN_PHONE_SWITCHES);
        }
        if (what === "released" || what === "declined") {
            await change(id, (before) => ({ ...withoutRecovery(before), config: { ...before.config, managed: false } }), true);
            deps.notify(phoneAlert(id, what === "released" ? "It was released with its recovery code and is no longer managed." : "Being managed was declined on the phone."), OPERATORS);
        }
    };

    // A request for time is answered, and a phone let go or letting go of its rules is told to whoever manages it,
    // whatever automations there are.
    const heed = async (id: string, row: PhoneSignalRow, record: PhoneRecord | undefined): Promise<void> => {
        if (row.kind === "time_asked") {
            await timeAsked(id, row);
        } else if (row.kind === "management" && row.what !== undefined) {
            await managementSaid(id, row.what);
        } else if (row.kind === "access_lost" && record?.config.managed === true) {
            deps.notify(phoneAlert(id, `${signalWords(row)}.`), OPERATORS);
        }
    };

    const act: PhoneHeeding["act"] = async (id, rows) => {
        const [heard, organisation] = await Promise.all([deps.signals.heard(id), organisationRules(deps)]);
        for (const row of rows) {
            const record = await deps.store.get(id);
            await heed(id, row, record);
            if (row.at > deps.now() - STALE_SIGNAL_MS) {
                deps.report(listenerMessage(id, row, record, heard.device, organisation));
            }
        }
        deps.changed();
    };

    const said: PhoneHeeding["said"] = async (id, kind) => {
        const at = deps.now();
        const rows = [{ seq: 0, at, kind, key: `sandbox:${String(at)}` }];
        await deps.signals.append(id, rows);
        await act(id, rows);
    };

    return { act, said };
};
