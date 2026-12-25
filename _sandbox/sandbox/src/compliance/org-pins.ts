import { GUARDRAILS_DEFAULT } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { DEFAULT_PRIVACY_SHIELD, type PrivacyShieldPolicy } from "@intentic/sandbox-contract/schemas/privacy";
import { type OrgPolicy, orgPinnedGroups } from "@intentic/sandbox-contract/schemas/organisation";
import { orgPinRefusal, type OrgPinRefusal } from "@intentic/sandbox-contract/policy/org-locks";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { Logger } from "pino";
import type { AuditService } from "../audit/audit-service.js";
import type { GuardrailsPins } from "../guardrails/guardrails-service.js";
import { guardrailsDocument } from "../guardrails/guardrails-store.js";
import type { OrgPolicyHolder } from "../org/org-policy.js";
import { privacyShieldDocument } from "../privacy/privacy-policy.js";
import { settingsDocument } from "../settings/settings-store.js";
import type { Services } from "../composition.js";
import { applyPreset, type PresetDocument, type PresetDocuments, presetItemsOfGroups } from "./preset.js";

/* AN ORGANISATION'S PINNED SETTINGS. A policy's `preset` names groups of
 * the public-office preset (compliance/preset.ts); every item in them is applied to what the daemon READS from
 * settings.json, the privacy shield's policy and the owner's guardrails, whatever the files hold. So an agent or a person who edits the file
 * directly (`.intentic/config/settings.json` is the workspace's, and the auth root is reachable to an agent running as
 * root) changes nothing the daemon acts on, and the next read finds the difference, records it and writes the pinned
 * value back (`reapply`), so a program that reads the file itself (an extension's CLI) sees it too once converged.
 *
 * Applying a preset item never loosens and is idempotent (preset.ts), which is what makes reading through it safe: a
 * sandbox already stricter than a pin keeps its own value, and pinning twice is pinning once. A write that would undo a
 * pin is refused by the route that takes it (`settingsPinRefusal`, `privacyPinRefusal`); one from anywhere else
 * (a sandbox.toml definition, a program) is stored with the pins applied. A personal sandbox has no policy, and every
 * function here hands back what it was given. */

export interface PinOutcome<T> {
    // What the daemon acts on.
    readonly value: T;
    // The preset items the stored value held looser than the pins; empty when it already complied.
    readonly loosened: readonly string[];
    // The same pins over another value: what converging the file writes, read-modify-write under the file's queue.
    readonly reapply: (current: T) => T;
}

// The read side a store is handed: it pins what it read, and says what it found loosened.
export type Pin<T> = (stored: T) => Promise<PinOutcome<T>>;

export type PinnedDocument = PresetDocument;

// The documents an item leaves alone are defaults nobody reads back.
const UNREAD = { settings: SandboxSettingsSchema.parse({}), privacy: DEFAULT_PRIVACY_SHIELD, guardrails: GUARDRAILS_DEFAULT };

// Pure: one document's value with the policy's pinned preset items applied, or as given where it pins none. `nameModel`
// says whether a local name model is installed; without one, finding names by the model is no promise the shield could
// keep, and is skipped. `actionKeys` are the outward actions there are here: a pinned `actions` group holds each of them.
export const pinned = <K extends PinnedDocument>(
    document: K,
    stored: PresetDocuments[K],
    policy: OrgPolicy | undefined,
    { nameModel = false, actionKeys = [] }: { readonly nameModel?: boolean; readonly actionKeys?: readonly string[] } = {},
): PinOutcome<PresetDocuments[K]> => {
    const ids = presetItemsOfGroups(orgPinnedGroups(policy), document, actionKeys);
    const apply = (value: PresetDocuments[K]) => applyPreset({ ...UNREAD, [document]: value, nameModel, actionKeys }, ids);
    const outcome = apply(stored);
    return { value: outcome[document], loosened: outcome.applied, reapply: (current) => apply(current)[document] };
};

type DriftReport = (document: PinnedDocument, policy: OrgPolicy | undefined, loosened: readonly string[]) => void;

// Says once what a pinned read found, and again only when that changes: reads come every turn and every request, the
// audit trail wants the moment a file was loosened, not each time it is read.
export const createPinDriftReporter = (deps: {
    readonly logger: Logger;
    readonly record: (event: { readonly document: PinnedDocument; readonly items: readonly string[]; readonly org: string }) => void;
}): DriftReport => {
    const last = new Map<PinnedDocument, string>();
    return (document, policy, loosened) => {
        const signature = loosened.join(",");
        if (last.get(document) === signature) {
            return;
        }
        last.set(document, signature);
        if (policy === undefined || loosened.length === 0) {
            return;
        }
        deps.logger.warn({ document, items: loosened, org: policy.orgId }, "org pins: the stored value was looser than the organisation allows; holding the pinned value");
        deps.record({ document, items: loosened, org: policy.orgName });
    };
};

const refusalOf = (policy: OrgPolicy | undefined, { loosened }: Pick<PinOutcome<never>, "loosened">): OrgPinRefusal | undefined =>
    policy === undefined || loosened.length === 0 ? undefined : orgPinRefusal(policy, loosened);

// The outward actions a pinned `actions` group holds, read only when a policy pins that group.
type ActionKeys = () => Promise<readonly string[]>;

const pinnedActionKeys = async (policy: OrgPolicy | undefined, actionKeys: ActionKeys): Promise<readonly string[]> =>
    orgPinnedGroups(policy).includes("actions") ? actionKeys() : [];

export const settingsPin =
    (
        holder: Pick<OrgPolicyHolder, "current">,
        drifted: DriftReport,
    ): Pin<SandboxSettings> =>
    async (stored) => {
        const policy = await holder.current();
        const outcome = pinned("settings", stored, policy);
        drifted("settings", policy, outcome.loosened);
        return outcome;
    };

export const privacyPin =
    (
        holder: Pick<OrgPolicyHolder, "current">,
        nameModel: () => Promise<boolean>,
        drifted: DriftReport,
    ): Pin<PrivacyShieldPolicy> =>
    async (stored) => {
        const policy = await holder.current();
        if (orgPinnedGroups(policy).length === 0) {
            return { value: stored, loosened: [], reapply: (current) => current };
        }
        const outcome = pinned("privacy", stored, policy, { nameModel: await nameModel() });
        drifted("privacy", policy, outcome.loosened);
        return outcome;
    };

// The guardrails as the service reads them (guardrails/guardrails-service.ts GuardrailsPins): pinned on every read, with what
// a pinned read found looser recorded once, and a person's write that would undo a pin refused with the items named.
// Nothing is written back: the service reads through the pins every time, and no program reads the file itself.
export const guardrailsPins = (
    holder: Pick<OrgPolicyHolder, "current">,
    drifted: DriftReport,
    actionKeys: ActionKeys,
): GuardrailsPins => ({
    pin: async (stored) => {
        const policy = await holder.current();
        const outcome = pinned("guardrails", stored, policy, { actionKeys: await pinnedActionKeys(policy, actionKeys) });
        drifted("guardrails", policy, outcome.loosened);
        return outcome.value;
    },
    refusal: async (next) => {
        const policy = await holder.current();
        return refusalOf(policy, pinned("guardrails", next, policy, { actionKeys: await pinnedActionKeys(policy, actionKeys) }))?.error;
    },
});

// The refusal for a write that would undo a pin, or undefined to take it. Only the routes a person saves through ask:
// they answer 403 with the items named, where a silent rewrite would leave the page showing a value that did not stick.
export const settingsPinRefusal = async (holder: Pick<OrgPolicyHolder, "current">, next: SandboxSettings): Promise<OrgPinRefusal | undefined> => {
    const policy = await holder.current();
    return refusalOf(policy, pinned("settings", next, policy));
};

export const privacyPinRefusal = async (
    holder: Pick<OrgPolicyHolder, "current">,
    next: PrivacyShieldPolicy,
    nameModel: () => Promise<boolean>,
): Promise<OrgPinRefusal | undefined> => {
    const policy = await holder.current();
    return orgPinnedGroups(policy).length === 0 ? undefined : refusalOf(policy, pinned("privacy", next, policy, { nameModel: await nameModel() }));
};

// The pins as composition.ts hands them to the settings store and the privacy shield, with what a pinned read finds
// looser going to the audit trail. Built before the audit service exists, so it reaches it through `whole` per call.
export interface OrgPins {
    readonly settingsPin: Pin<SandboxSettings>;
    readonly privacyPin: (nameModel: () => Promise<boolean>) => Pin<PrivacyShieldPolicy>;
    readonly guardrails: GuardrailsPins;
    readonly warn: (message: string, error: Error) => void;
}

const DOCUMENT_PATHS = {
    settings: settingsDocument.path,
    privacy: privacyShieldDocument.path,
    guardrails: guardrailsDocument.path,
} as const satisfies Record<PinnedDocument, string>;

export const createOrgPins = (deps: {
    readonly holder: Pick<OrgPolicyHolder, "current">;
    readonly logger: Logger;
    readonly whole: () => { readonly audit: Pick<AuditService, "record"> } & Pick<Services, "outwardActions">;
}): OrgPins => {
    const drifted = createPinDriftReporter({
        logger: deps.logger,
        record: (drift) =>
            deps.whole().audit.record({
                actor: { kind: "system", reason: "organisation pins" },
                action: "org.pins.held",
                target: DOCUMENT_PATHS[drift.document],
                details: { items: [...drift.items], org: drift.org },
            }),
    });
    return {
        settingsPin: settingsPin(deps.holder, drifted),
        privacyPin: (nameModel) => privacyPin(deps.holder, nameModel, drifted),
        guardrails: guardrailsPins(deps.holder, drifted, async () => (await deps.whole().outwardActions()).offered.map(({ key }) => key)),
        warn: (message, error) => deps.logger.warn({ err: error }, message),
    };
};
