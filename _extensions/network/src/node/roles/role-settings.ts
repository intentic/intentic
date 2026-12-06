import { AUTHOR_ID, DOOR_MOUNT } from "@intentic/network-protocol";
import { normalizeAddress } from "@intentic/sandbox-contract/s2s";
import { z } from "zod";

/* WHAT THIS SANDBOX DOES FOR OTHERS ON intentic-network/4, as the owner set it (`contributes.settings`), every role off
   until the owner turns it on:
   - a SHELTER takes `push` from the authors `shelterAuthors` names and holds `deliver`ies for them until they pull;
   - a REGISTRY keeps, indexes and serves the authors this sandbox follows, those `registryAuthors` names, and those the
     guides say publish the `registryTypes` or `registryLanguages` named;
   - a GUIDE collects registries' signed catalogs, starting from `guideSeeds`, and answers who holds what.
   `guides` are the guides this sandbox asks as a reader (and as a registry looking for peers); `refused` the authors it
   takes nothing from and lists nowhere, each with the label it signs to say why. A value set wrong reads as its default. */

const Text = (max: number) => z.string().max(max).catch(``).default(``);
const Switch = z.boolean().catch(false).default(false);

// The fields, so the node's own settings (policy.ts) take them beside its publishing ones.
export const ROLE_SETTING_FIELDS = {
    roleShelter: Switch,
    shelterAuthors: Text(8000),
    roleRegistry: Switch,
    registryAuthors: Text(8000),
    registryTypes: Text(2000),
    registryLanguages: Text(400),
    roleGuide: Switch,
    guideSeeds: Text(8000),
    guides: Text(4000),
    refused: Text(8000),
    authorName: Text(200),
};
export const RoleSettingsSchema = z.object(ROLE_SETTING_FIELDS);
export type RoleSettings = z.infer<typeof RoleSettingsSchema>;

// Words of a list setting, one a line or comma-separated, each once, in order.
export const wordsOf = (text: string): string[] => [
    ...new Set(
        text
            .split(/[\s,]+/u)
            .map((word) => word.trim())
            .filter((word) => word !== ``),
    ),
];

// An author id written as itself or as `inp://<author id>`, or undefined for anything else.
const authorIdOf = (word: string): string | undefined => {
    const id = word.trim().replace(/^inp:\/\//u, ``).replace(/\/$/u, ``);
    return AUTHOR_ID.test(id) ? id : undefined;
};

// Who a list of authors names: author ids as they are, and sandbox hosts or domains to resolve (a locator).
export interface NamedAuthors {
    readonly ids: readonly string[];
    readonly locators: readonly string[];
}
export const authorsNamed = (text: string): NamedAuthors => {
    const ids: string[] = [];
    const locators: string[] = [];
    for (const word of wordsOf(text)) {
        const id = authorIdOf(word);
        if (id !== undefined) {
            ids.push(id);
            continue;
        }
        const address = normalizeAddress(word);
        if (address !== undefined) {
            locators.push(address);
        }
    }
    return { ids, locators };
};

// Where a holder's doors are mounted, from what a person wrote: an https door address as it is (with its slash), a host
// or an https address with no path as that host's sandbox mount. Undefined for anything else.
export const doorUrlOf = (word: string): string | undefined => {
    const text = word.trim();
    const candidate = /^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `https://${text}`;
    if (!URL.canParse(candidate)) {
        return undefined;
    }
    const url = new URL(candidate);
    const local = process.env[`S2S_PRIVATE_HOSTS`] === `1` && url.protocol === `http:`;
    if ((url.protocol !== `https:` && !local) || url.username !== `` || url.password !== `` || url.search !== `` || url.hash !== `` || !url.hostname.includes(`.`)) {
        return undefined;
    }
    const path = url.pathname === `/` || url.pathname === `` ? DOOR_MOUNT : url.pathname.endsWith(`/`) ? url.pathname : `${url.pathname}/`;
    return `https://${url.host}${path}`;
};

// Door addresses from a list setting, each once.
export const doorUrlsOf = (text: string): string[] => [...new Set(wordsOf(text).flatMap((word) => doorUrlOf(word) ?? []))];

// One refusal: who (an author id, or any inp: reference), the label's word, and a note for a person.
export interface Refusal {
    readonly subject: string;
    readonly author?: string | undefined;
    readonly value: string;
    readonly note?: string | undefined;
}

const LABEL_WORD = /^[a-z][a-z0-9-]{0,31}$/u;

// `refused`, one refusal a line: `<author id or inp: reference> [label] [note…]`; a line without a label says `refused`.
export const refusalsOf = (text: string): Refusal[] =>
    text.split(/\n/u).flatMap((line): Refusal[] => {
        const [first = ``, second = ``, ...rest] = line.trim().split(/\s+/u);
        const author = authorIdOf(first);
        const subject = author === undefined ? (first.startsWith(`inp://`) ? first : undefined) : `inp://${author}`;
        if (subject === undefined) {
            return [];
        }
        const value = LABEL_WORD.test(second) ? second : `refused`;
        const words = LABEL_WORD.test(second) ? rest : [second, ...rest].filter((word) => word !== ``);
        const note = words.join(` `).trim().slice(0, 500);
        return [{ subject, author, value, note: note === `` ? undefined : note }];
    });
