import {
    PhoneClosureSchema,
    PhoneExceptionSchema,
    PhoneRecoverySchema,
    PhoneRulesConfigSchema,
    PhoneTimeAskSchema,
} from "@intentic/sandbox-contract/schemas/phone-rules";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";
import { ManifestUnreadableError } from "../../store/json-file.js";
import { openDocument } from "../../store/open-document.js";

// What each paired phone is held to (docs/architecture/phone-rules.md), under the auth root beside the guardrails and for
// their reason: `.intentic/config/` is agent-editable, and an agent must not lift what holds the person it talks to.

export const PhoneRecordSchema = z.object({
    config: PhoneRulesConfigSchema,
    // The policy as the phone is sent it: grows with every change to what it says, and never past one the phone holds.
    revision: z.number().int().nonnegative(),
    // The revision a person's own change of `config` made: an edit started before it is refused, while time given since
    // (which grows `revision` too) refuses nobody's.
    configAt: z.number().int().nonnegative(),
    // What `revision` stands for (phone-policy.ts), so a policy that comes out the same is not a new one.
    digest: z.string().optional(),
    // Who switched management on, as the phone names them to its user.
    manager: z.string().max(200).optional(),
    // Kept two days past their end: the agent's daily bound counts what it gave today, ended or not.
    exceptions: z.array(PhoneExceptionSchema),
    // Kept as long as those: what the phone says of one that is over still has its name.
    closures: z.array(PhoneClosureSchema).default([]),
    asks: z.array(PhoneTimeAskSchema),
    // The digits that release a managed phone, with the hash of them the phone holds.
    recovery: PhoneRecoverySchema.extend({ code: z.string() }).optional(),
});
export type PhoneRecord = z.infer<typeof PhoneRecordSchema>;

export const phoneRulesDocument = defineDocument({
    root: "auth",
    path: "phone-rules.json",
    granularity: "record",
    schema: PhoneRecordSchema,
});

export const freshRecord = (): PhoneRecord => ({
    config: PhoneRulesConfigSchema.parse({}),
    revision: 0,
    configAt: 0,
    exceptions: [],
    closures: [],
    asks: [],
});

export interface PhoneRulesStore {
    // Every phone's record by its card. Throws over a file that cannot be read: read as empty, it would let go of every
    // phone it holds the next time one connects.
    readonly all: () => Promise<Readonly<Record<string, PhoneRecord>>>;
    readonly get: (id: string) => Promise<PhoneRecord | undefined>;
    // Read-change-write of one phone's record, serialized with every other; the same record back writes nothing.
    readonly update: (id: string, change: (current: PhoneRecord | undefined) => PhoneRecord | undefined) => Promise<PhoneRecord | undefined>;
    readonly rekey: (from: string, to: string) => Promise<void>;
}

export const filePhoneRules = (path: string): PhoneRulesStore => {
    const file = openDocument(phoneRulesDocument, path, { fallback: () => ({}), mode: 0o600, onUnreadable: "refuse" });
    const all = async (): Promise<Record<string, PhoneRecord>> => {
        const state = await file.state();
        if (state.unreadable) {
            throw new ManifestUnreadableError(path, state.detail);
        }
        return state.value;
    };
    return {
        all,
        get: async (id) => (await all())[id],
        update: async (id, change) =>
            (
                await file.update((phones) => {
                    const { [id]: before, ...rest } = phones;
                    const after = change(before);
                    return after === before ? phones : after === undefined ? rest : { ...rest, [id]: after };
                })
            )[id],
        rekey: async (from, to) => {
            await file.update((phones) => {
                const { [from]: moved, ...rest } = phones;
                return moved === undefined || from === to ? phones : { ...rest, [to]: moved };
            });
        },
    };
};
