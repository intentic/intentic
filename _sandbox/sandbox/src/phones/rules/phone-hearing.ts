import { PHONE_RULES_FEATURE } from "@intentic/sandbox-contract/protocol/doors/phone-protocol";
import type { PhoneFacts } from "@intentic/sandbox-contract/schemas/phone";
import { PHONE_SILENT_AFTER_MS, type PhoneSignal, type PhoneSignalKind, type PhoneSignalsBatch } from "@intentic/sandbox-contract/schemas/phone-rules";
import { opt } from "../../opt.js";
import { phoneAlert } from "../../push/notifications.js";
import { OPERATORS } from "../../push/push-audience.js";
import type { PhoneHeeding } from "./phone-heeding.js";
import type { PhoneLine } from "./phone-line.js";
import { organisationRules } from "./phone-policy.js";
import type { PhoneRecords } from "./phone-records.js";
import { CALL_MS, type PhoneRulesDeps } from "./phone-rules-deps.js";
import type { PhoneHeard } from "./phone-signals-store.js";

/* Hearing from a phone: what it says as it connects, the signals it kept, and its silence. */

// After this daemon starts, how long a phone has to dial in before what it missed while the sandbox was down counts.
const BOOT_GRACE_MS = 60 * 60_000;
// How long a phone about to be called silent has to answer its wake.
const SILENT_WAKE_MS = 60_000;
// Signals after which a phone holds its rules differently than it said when it connected.
const HOLDS_ANEW: ReadonlySet<string> = new Set<PhoneSignalKind>(["access_lost", "access_restored", "management"]);

export interface PhoneHearing {
    // The phone dialled in and said what it is; and, while it is up, that it has something to say.
    readonly connected: (id: string, facts: PhoneFacts) => Promise<void>;
    readonly drain: (id: string) => Promise<void>;
    readonly dropped: (id: string) => Promise<void>;
}

export const createPhoneHearing = (deps: PhoneRulesDeps, line: PhoneLine, records: Pick<PhoneRecords, "renumber">, { act, said }: PhoneHeeding): PhoneHearing => {
    // Kept, then counted as read, then acted on: a daemon that stops between the first two asks for them again and keeps
    // each once; one that stops before the last leaves them on record with nobody woken.
    const keepBatch = async (id: string, { epoch }: PhoneSignalsBatch, fresh: readonly PhoneSignal[], last: PhoneSignal): Promise<void> => {
        const rows = fresh.map((signal) => ({ ...signal, key: `${epoch}:${String(signal.seq)}` }));
        await deps.signals.append(id, rows);
        await deps.signals.hear(id, (heard) => ({ ...heard, epoch, after: last.seq }));
        await act(id, rows);
    };

    const drain: PhoneHearing["drain"] = (id) =>
        line.inTurn(id, async () => {
            for (;;) {
                const client = deps.client(id);
                if (client === undefined) {
                    return;
                }
                const { epoch, after } = await deps.signals.heard(id);
                const batch = await client.signals({ after, ...opt("epoch", epoch) }, { signal: AbortSignal.timeout(CALL_MS) });
                const fresh = batch.signals.filter((signal: PhoneSignal) => batch.epoch !== epoch || signal.seq > after);
                const last = fresh.at(-1);
                // Asked once more after the last of them, which is how the phone hears they were kept: until then it tells its
                // user they were not sent, and dials in again for the ones that should be heard soon.
                if (last === undefined) {
                    return;
                }
                await keepBatch(id, batch, fresh, last);
                if (fresh.some((signal) => HOLDS_ANEW.has(signal.kind))) {
                    await line.reread(id, client);
                }
            }
        });

    const connected: PhoneHearing["connected"] = async (id, facts) => {
        const before = await deps.signals.heard(id);
        const supported = facts.features?.includes(PHONE_RULES_FEATURE) === true;
        await deps.signals.hear(id, ({ silentAt: _back, held: _held, ...heard }): PhoneHeard => ({ ...heard, heardAt: deps.now(), supported, device: facts.device, ...opt("held", facts.rules) }));
        if (before.silentAt !== undefined) {
            await said(id, "phone_back");
        }
        if (facts.rules?.management === "none") {
            await line.spendCode(id);
        }
        deps.changed();
        if (!supported) {
            return;
        }
        if ((await deps.store.get(id)) !== undefined || (await organisationRules(deps)).length > 0) {
            await records.renumber(id);
            // What it has to say is heard whether or not it took this; it is sent again as it next connects.
            await line.send(id).catch((error: Error) => deps.logger.warn({ err: error, id }, "phone rules: the phone did not take its rules"));
        }
        await drain(id);
    };

    const dropped: PhoneHearing["dropped"] = async (id) => {
        await deps.signals.hear(id, (heard) => (heard.heardAt === undefined ? heard : { ...heard, heardAt: deps.now() }));
    };

    return { connected, drain, dropped };
};

/** Calls a managed phone silent when it is, reporting to `due` when the next one could be. */
export const createSilenceWatch = (deps: PhoneRulesDeps, { said }: Pick<PhoneHeeding, "said">): ((due: (at: number) => void) => Promise<void>) => {
    const startedAt = deps.now();

    const silent = async (id: string): Promise<void> => {
        await deps.wake(id);
        if (await deps.whenOnline(id, SILENT_WAKE_MS)) {
            return;
        }
        const at = deps.now();
        await deps.signals.hear(id, (heard) => ({ ...heard, silentAt: at }));
        deps.notify(phoneAlert(id, "It has not been heard from for half a day: switched off, out of signal, or its app was stopped."), OPERATORS);
        await said(id, "phone_silent");
    };

    return async (due) => {
        const at = deps.now();
        for (const [id, record] of Object.entries(await deps.store.all())) {
            const heard = await deps.signals.heard(id);
            if (!record.config.managed || heard.heardAt === undefined || heard.silentAt !== undefined) {
                continue;
            }
            const last = deps.client(id) === undefined ? heard.heardAt : at;
            const deadline = Math.max(last + PHONE_SILENT_AFTER_MS, startedAt + BOOT_GRACE_MS);
            if (deadline > at) {
                due(deadline);
            } else {
                await silent(id);
            }
        }
    };
};
