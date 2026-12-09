import type { CapabilityField } from "@intentic/extension-manifest";
import { type FormValues, inlineField } from "../../models/capabilities/form";
import type { FormStandIn } from "../capabilities/model/fieldStandIns";

// WHAT A CONNECTION NEED'S CARD SHOWS OF ITS FORM, and what it folds under More settings. The card asks only for what is
// missing: a sign-in leads (Google's consent, Microsoft's code, an MCP server's OAuth), a choice short enough for one
// line stays in view (what the agent may do), as does a key the sandbox makes and a required box nobody has answered,
// since a sign-in may read it (Microsoft's reads the app's ids). What the agent already filled in, what has a default,
// what the sign-in writes by itself and what the tile calls Advanced fold away with the connection's name. The split is
// read off the answers the card opened with, so a box never jumps into the fold while someone types into it.

// The stand-ins that are a sign-in: a press in the person's own browser that answers the field.
const SIGN_INS: ReadonlySet<FormStandIn> = new Set<FormStandIn>([`googleSignIn`, `microsoftSignIn`, `mcpSignIn`]);
// The stand-ins that are the act the card is for wherever they appear: a key the sandbox makes, shown to authorize.
const KEYS: ReadonlySet<FormStandIn> = new Set<FormStandIn>([`sshKey`, `certificateRequest`]);

export const isSignIn = (kind: FormStandIn | undefined): boolean => kind !== undefined && SIGN_INS.has(kind);

// The boxes a sign-in fills besides its own: Connect Google writes the account's address (GoogleSignInField.vue).
const writtenBySignIn = (lead: FormStandIn, key: string): boolean => lead === `googleSignIn` && key === `email`;

export const inView = (field: CapabilityField, standIn: FormStandIn | undefined, opened: Readonly<FormValues>, lead: FormStandIn | undefined): boolean => {
    if (field.advanced === true) {
        return false;
    }
    if (standIn !== undefined && (SIGN_INS.has(standIn) || KEYS.has(standIn))) {
        return true;
    }
    if (field.options !== undefined && inlineField(field)) {
        return true;
    }
    if (lead !== undefined && writtenBySignIn(lead, field.key)) {
        return false;
    }
    return field.optional !== true && (opened[field.key] ?? ``).trim() === ``;
};

// The fold's line names what it holds, three at most, so the reader knows whether to open it.
const NAMED = 3;
export const foldNames = (labels: readonly string[]) => ({
    named: labels.slice(0, NAMED).join(`, `),
    more: Math.max(0, labels.length - NAMED),
});

// What a sign-in landing in the form does: it is the person's yes, so the card connects at once, unless a box the
// sign-in did not fill is still empty, which the fold then opens on. A value that did not change (or went) does nothing.
export const afterSignIn = (now: string, before: string | undefined, complete: boolean): `connect` | `show` | undefined => {
    if (now === `` || now === before) {
        return undefined;
    }
    return complete ? `connect` : `show`;
};
