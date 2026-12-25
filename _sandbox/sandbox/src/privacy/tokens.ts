import type { PersonalDataClass } from "@intentic/sandbox-contract/schemas/privacy";

// The tokens personal data becomes on its way to an untrusted provider: `⟦PERSON_12⟧`. Typed, so the model still knows
// it is reading a person or an account number; numbered, so the same value is the same token every time and the
// provider's prompt cache keeps; bracketed with characters ordinary text, code and shells never use, so putting the
// real values back can't touch anything that was not a token. A model that rewrites the brackets as `[[PERSON_12]]` is
// read too, since the tokens are only ever looked up, never trusted for what they say.

const TOKEN_OPEN = "⟦";
const TOKEN_CLOSE = "⟧";

// Each class's label inside the token; uppercase ASCII and underscores, so the label can't itself be read as data.
export const TOKEN_LABEL: Readonly<Record<PersonalDataClass, string>> = {
    "person-name": "PERSON",
    "national-id": "NATIONAL_ID",
    "tax-id": "TAX_ID",
    "identity-document": "ID_DOCUMENT",
    "bank-account": "BANK_ACCOUNT",
    "payment-card": "CARD",
    email: "EMAIL",
    phone: "PHONE",
    address: "ADDRESS",
};

export const tokenOf = (label: string, index: number): string => `${TOKEN_OPEN}${label}_${index}${TOKEN_CLOSE}`;

// Every token in a text, in either spelling; `label` and `index` name it whichever brackets it wore. Global, so callers
// must not share its lastIndex: each use builds its own from the source.
const TOKEN_SOURCE = String.raw`⟦([A-Z][A-Z_]*?)_(\d{1,7})⟧|\[\[([A-Z][A-Z_]*?)_(\d{1,7})\]\]`;
export const tokenPattern = (): RegExp => new RegExp(TOKEN_SOURCE, "gu");

// What a string that is one whole token, in either spelling, names; undefined for anything else.
const WHOLE_TOKEN = new RegExp(`^(?:${TOKEN_SOURCE})$`, "u");
export const parseToken = (text: string): { readonly label: string; readonly index: string } | undefined => {
    const [, label, index, looseLabel, looseIndex] = WHOLE_TOKEN.exec(text) ?? [];
    const named = { label: label ?? looseLabel, index: index ?? looseIndex };
    return named.label === undefined || named.index === undefined ? undefined : { label: named.label, index: named.index };
};

// The canonical key a token is stored under, whichever brackets the model wrote it in.
export const tokenKey = (label: string, index: string | number): string => `${label}_${String(index)}`;

// A token-shaped literal that arrives in data (a test fixture, a log the shield itself wrote, a token a model made up and
// a runtime kept) was not given out for anything in that text, whatever its number says: a runtime only ever holds what
// the gateway restored. It goes to the provider with this in front of its label, and restoring takes exactly one off
// again, so the literal comes back as itself and never as the value the vault holds under that number.
export const LITERAL_PREFIX = "LITERAL_";

// The longest a token can be written, so a stream can hold back an unfinished one without holding back prose.
export const TOKEN_MAX_LENGTH = 48;
