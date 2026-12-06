import type { IdentityReach } from "@intentic/extension-api";
import { buildLabel, type Label, type SignedLabel } from "@intentic/network-protocol";
import { deviceSigner, type SelfAuthor } from "../self.js";
import { type Refusal, refusalsOf, type RoleSettings } from "./role-settings.js";

/* WHAT THIS SANDBOX REFUSES, AND THE LABELS IT SIGNS TO SAY WHY. The owner's `refused` setting names authors (or any inp:
   reference) with a label word and a note. A refused author's push, delivery or sync is refused, it is listed in no
   catalog page, and the label, signed by this sandbox's device key as the holder, rides on the refusal and is served at
   `GET labels?subject=`. A label is this holder's opinion: it makes no envelope invalid, and each reader chooses whose
   labels to heed. Labels are signed again only when the setting or the signing key changed, or after a day. */

const KEPT_MS = 24 * 60 * 60_000;

export interface LabelsDeps {
    readonly self: SelfAuthor;
    readonly identity: IdentityReach;
    readonly settings: () => Promise<Pick<RoleSettings, `refused`>>;
    readonly now: () => number;
}

interface Kept {
    readonly text: string;
    readonly signer: string;
    readonly at: number;
    readonly labels: ReadonlyMap<string, SignedLabel>;
}

export const createLabels = (deps: LabelsDeps) => {
    let kept: Kept | undefined;

    const sign = async (text: string): Promise<Kept> => {
        const self = await deps.self.ensure();
        const at = deps.now();
        const labels = new Map<string, SignedLabel>();
        for (const refusal of refusalsOf(text).slice(0, 100)) {
            const label: Label = { v: 4, holder: self.author, signer: self.signer, at: new Date(at).toISOString(), subject: refusal.subject, value: refusal.value };
            if (refusal.note !== undefined) {
                label.note = refusal.note;
            }
            labels.set(refusal.subject, await buildLabel(label, deviceSigner(deps.identity, self.signer)));
        }
        return { text, signer: self.signer, at, labels };
    };

    const all = async (): Promise<ReadonlyMap<string, SignedLabel>> => {
        const { refused } = await deps.settings();
        const signer = deps.self.known()?.signer;
        if (kept === undefined || kept.text !== refused || kept.signer !== signer || deps.now() - kept.at > KEPT_MS) {
            kept = await sign(refused);
        }
        return kept.labels;
    };

    return {
        refusals: async (): Promise<readonly Refusal[]> => refusalsOf((await deps.settings()).refused),
        // The refusal of an author, when the owner refused it.
        refusedAuthor: async (author: string): Promise<Refusal | undefined> => refusalsOf((await deps.settings()).refused).find((refusal) => refusal.author === author),
        // The label this holder signed about a subject (an author by `inp://<author id>`), or undefined; a label that cannot
        // be signed now is left out of the refusal it would have explained.
        labelFor: async (subject: string): Promise<SignedLabel | undefined> =>
            // allow(silent-catch): a label that cannot be signed now leaves the refusal without one; the refusal itself stands
            (await all().catch(() => new Map<string, SignedLabel>())).get(subject),
        // Every label it published about a subject, for `GET labels`.
        about: async (subject: string): Promise<readonly SignedLabel[]> => {
            const label = (await all()).get(subject);
            return label === undefined ? [] : [label];
        },
    };
};

export type Labels = ReturnType<typeof createLabels>;
