import type { Logger } from "pino";
import type { Config } from "../config.js";
import { HOUR_MS } from "../durations.js";
import { type Mail, operatorEmails, sendMail } from "../mail.js";

// The mail a hosted watch sends the operators while something is wrong, for the fleet watch and the canary alike. A fault that
// stands is mailed again at most every ALERT_EVERY_MS, and each kind of fault keeps its own clock: until 2026-12-23 one clock
// covered them all, so a fault that began while another was quiet went unsaid for up to six hours.

const ALERT_EVERY_MS = 6 * HOUR_MS;

interface OperatorAlert {
    /** Mails what stands now, when any kind of it has not been mailed lately. `mail` tells them all, so every kind counts as said. */
    readonly say: (config: Config, logger: Logger, faults: readonly string[], mail: Omit<Mail, "to">, now: number) => Promise<void>;
    /** For tests: every kind may be mailed again. */
    readonly forget: () => void;
}

export const operatorAlert = (name: string): OperatorAlert => {
    const saidAt = new Map<string, number>();
    return {
        say: async (config, logger, faults, mail, now) => {
            const admins = operatorEmails(config);
            if (admins.length === 0 || faults.every((fault) => now - (saidAt.get(fault) ?? 0) < ALERT_EVERY_MS)) {
                return;
            }
            for (const fault of faults) {
                saidAt.set(fault, now);
            }
            await sendMail(config, logger, { to: admins.join(`, `), ...mail }).catch((error: unknown) => logger.error({ err: error }, `${name}: alerting failed`));
        },
        forget: () => saidAt.clear(),
    };
};
