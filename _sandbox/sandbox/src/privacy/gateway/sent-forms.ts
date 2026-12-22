import { createHash } from "node:crypto";
import { type ByteBudgeted, byteBudgeted, stringBytes } from "../byte-budget.js";
import type { DocumentVerdict, ImageVerdict } from "./shield-types.js";

// What one conversation's requests already sent one provider, by what each part was made from: a string re-sent in a
// later request goes out as it went the first time, and so does an image or a PDF, whatever the vault learned since.
// Re-masking a part the provider already read takes nothing back from it, and changes the request from that part on,
// so the provider's prompt cache misses back to the instructions: on 2026-12-02 one name the vault learned in a
// consulting task's 41st request re-masked a file listing from minutes before, and the 42nd request wrote 118K tokens
// to the cache again, 23% of the run's cache writes. New parts are masked with everything the vault knows; another
// provider, or another conversation, gets every part masked afresh. A form the budget drops is masked again, which
// costs a cache miss and never sends less masked than before.

export type SentForm =
    | { readonly kind: "mask" | "own"; readonly text: string }
    // The tokens painted into it, which a reply may write back: given again whenever it is re-sent.
    | { readonly kind: "image"; readonly verdict: ImageVerdict; readonly given: readonly string[] }
    | { readonly kind: "pdf"; readonly verdict: DocumentVerdict; readonly given: readonly string[] };

export type SentImage = Extract<SentForm, { readonly kind: "image" }>;
export type SentPdf = Extract<SentForm, { readonly kind: "pdf" }>;

// A form as it is kept: a string that went out as it came is only marked so, since whoever asks for it again holds it.
// Most strings of a transcript go as they came, and keeping them was the whole of a conversation's text once more.
type KeptForm = SentForm | { readonly kind: "mask" | "own"; readonly unchanged: true };

export type SentForms = ByteBudgeted<KeptForm>;

// The masked strings of many conversations, and room for painted PDFs, which are whole pictures.
const SENT_BUDGET_BYTES = 64_000_000;

const bytesOf = (form: KeptForm): number => {
    if ("unchanged" in form) {
        return 0;
    }
    if ("text" in form) {
        return stringBytes(form.text);
    }
    const { verdict } = form;
    if (verdict === "keep") {
        return 0;
    }
    return stringBytes("text" in verdict ? verdict.text : ("image" in verdict ? verdict.image : verdict.document).data);
};

// Oldest used dropped first once the total passes the budget.
export const createSentForms = (budget = SENT_BUDGET_BYTES): SentForms => byteBudgeted(budget, bytesOf);

// The forms of one conversation's requests to one provider. `source` is a string as it came, or a binary's content key.
export interface SentScope {
    readonly text: (pass: "mask" | "own", source: string) => string | undefined;
    readonly image: (source: string) => SentImage | undefined;
    readonly pdf: (source: string) => SentPdf | undefined;
    readonly keep: (source: string, form: SentForm) => void;
}

// None without a conversation to name: each such request is masked afresh, as every request was before.
export const sentScope = (forms: SentForms, conversationId: string | undefined, provider: string): SentScope | undefined => {
    if (conversationId === undefined) {
        return undefined;
    }
    const keyOf = (kind: SentForm["kind"], source: string): string =>
        createHash("sha1").update(conversationId).update("\0").update(provider).update("\0").update(kind).update("\0").update(source).digest("base64url");
    return {
        text: (pass, source) => {
            const form = forms.get(keyOf(pass, source));
            if (form === undefined || form.kind !== pass) {
                return undefined;
            }
            return "unchanged" in form ? source : form.text;
        },
        image: (source) => {
            const form = forms.get(keyOf("image", source));
            return form?.kind === "image" ? form : undefined;
        },
        pdf: (source) => {
            const form = forms.get(keyOf("pdf", source));
            return form?.kind === "pdf" ? form : undefined;
        },
        keep: (source, form) =>
            forms.set(keyOf(form.kind, source), "text" in form && form.text === source ? { kind: form.kind, unchanged: true } : form),
    };
};
