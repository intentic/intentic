import { join } from "node:path";
import { memberRunsCommands } from "@intentic/sandbox-contract/schemas/members";
import { asZone, civilDayIn, UTC, wallClockInstant } from "@intentic/sandbox-contract/time/zone";
import { rosterReader } from "../../auth/members/member-caller.js";
import type { CompositionCore } from "../../composition.js";
import { publishRuntimeMilestone } from "../../seams/runtime-feed.js";
import { defineSlice } from "../../seams/slice.js";
import { createPhoneRules, type PhoneRules } from "./phone-rules.js";
import { filePhoneRules, phoneRulesDocument } from "./phone-rules-store.js";
import { filePhoneSignals } from "./phone-signals-store.js";

export interface PhoneRulesSlice {
    // What each paired phone is held to and what it reported (docs/architecture/phone-rules.md).
    readonly phoneRules: PhoneRules;
}

export const phoneRulesSlice = defineSlice<PhoneRulesSlice>({
    build: ({ authRoot, config, logger, whole }: Pick<CompositionCore, "authRoot" | "config" | "logger" | "whole">) => ({
        phoneRules: createPhoneRules({
            store: filePhoneRules(join(authRoot, phoneRulesDocument.path)),
            signals: filePhoneSignals(config.historyRoot),
            phones: async () => (await whole().capabilities.list()).flatMap((capability) => (capability.kind === "phone" ? [capability.id] : [])),
            client: (id) => whole().phoneHub.client(id),
            whenOnline: (id, timeoutMs) => whole().phoneHub.whenOnline(id, timeoutMs),
            wake: (id) => whole().phoneWake.send(id),
            orgPolicy: () => whole().orgPolicy.current(),
            ownerEmail: () => whole().ownerEmail(),
            // A loopback daemon signs nobody in, so any address is as good as its owner's.
            hasAccess: async (email) => whole().auth === undefined || (await rosterReader(whole)()).callerOf(email) !== undefined,
            runsCommands: async (email) => {
                const member = whole().auth === undefined ? undefined : (await whole().members.list()).find((row) => row.email.toLowerCase() === email.toLowerCase());
                return member !== undefined && memberRunsCommands(member);
            },
            dayStart: async (at) => {
                const zone = asZone((await whole().sandboxSettings.get()).timezone) ?? UTC;
                return wallClockInstant(civilDayIn(at, zone), 0, 0, zone);
            },
            // A tab open on a screen nobody looks at counts as present, and these wait on one person's yes or say a phone is
            // no longer held: the devices hear of them all the same.
            notify: (notification, to) => void whole().pushSender.notify(notification, to),
            withdraw: (notification) => void whole().pushSender.withdraw(notification),
            report: (message) => whole().events.publish("phone.reported", message),
            changed: () => publishRuntimeMilestone("phones"),
            logger,
            now: Date.now,
        }),
    }),
});
