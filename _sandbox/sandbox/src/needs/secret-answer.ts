import { isCardSecretName } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import type { SecretAbout } from "@intentic/sandbox-contract/schemas/secrets";
import { opt } from "../opt.js";

/* A SECRET GIVEN AS AN ANSWER (2026-12-28). Any field that takes a person's words for an agent takes a secret too: the value
 * is stored here and the answer carries `{{secret:NAME}}`. Before, only the card an agent raised with `secrets ask` took one,
 * so "provide the sudo password" was answered "I'll give that as secret" and cost a turn that raised a second card.
 *
 * Nobody named it, so its name is read off the question. Nobody said where it goes either, so its host guard starts on with
 * no hosts, and every use asks a person first until they say otherwise. */

export interface SecretAnswer {
    readonly conversationId: string;
    // What was asked, in the words the person read.
    readonly asked: string;
    readonly value: string;
}

/** Stores the value and answers the name it is stored under. */
export type KeepSecretAnswer = (answer: SecretAnswer) => Promise<string>;

export interface SecretAnswerDeps {
    // Every name a value resolves from today, in any store or keyring.
    readonly names: () => Promise<readonly string[]>;
    readonly keep: (name: string, value: string) => Promise<void>;
    // Turns the name's host guard on with no hosts, and throws where it cannot.
    readonly guard: (name: string) => Promise<void>;
    // Never throws: the value is stored by then.
    readonly note: (name: string, about: SecretAbout) => Promise<void>;
    readonly now: () => number;
}

// The words a name leaves out, in the languages the app speaks: what asks, whose it is and what joins.
const FILLERS = new Set(
    [
        `a an the my your our its this that these those i we you me us it is are be do does can could should would will please to of for from on in at by with and or`,
        `what whats which who how give provide share send supply paste tell need needs enter type new once so`,
        `podaj wklej jakie jest haslem do na w z i twoje moje`,
        `das die der dein deine mein bitte wie lautet fur von und`,
        `le la les un une votre mon ton quel quelle est de du pour el los tu su cual es para`,
    ].flatMap((words) => words.split(` `)),
);
const CREDENTIAL = /^(?:password|passphrase|passcode|key|token|secret|pin|code|credentials?|haslo|hasla|passwort|kennwort|passe|contrasena)$/u;
// What a credential opens is said after one of these: "the sudo password FOR radarsu-worker".
const OPENS = new Set([`for`, `of`, `on`, `at`, `do`, `na`, `fur`, `pour`, `para`, `de`]);
const SPELLED = /(?<![A-Za-z0-9_])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?![A-Za-z0-9_])/u;
// How far one credential's own words reach: "secret access key" is one.
const CREDENTIAL_WORDS = 3;
const AROUND = 2;
const NAME_MAX = 48;

const tells = (word: string): boolean => !FILLERS.has(word);

const wordsOf = (text: string): string[] =>
    text
        .replaceAll(/[łŁ]/gu, `l`)
        .replaceAll(`ß`, `ss`)
        .normalize(`NFKD`)
        .replaceAll(/\p{M}/gu, ``)
        .toLowerCase()
        .match(/[a-z0-9]+/gu) ?? [];

// The credential a question asks for with the words right before it and what it opens, or its first telling words.
const namingWords = (words: readonly string[]): readonly string[] => {
    const from = words.findIndex((word) => CREDENTIAL.test(word));
    if (from === -1) {
        return words.filter(tells).slice(0, AROUND * 2);
    }
    const to = from + words.slice(from, from + CREDENTIAL_WORDS).findLastIndex((word) => CREDENTIAL.test(word)) + 1;
    const before = words.slice(0, from);
    const described = before.slice(before.findLastIndex((word) => !tells(word)) + 1).slice(-AROUND);
    const opened = OPENS.has(words[to] ?? ``) ? words.slice(to).filter(tells).slice(0, AROUND) : [];
    return [...described, ...words.slice(from, to).filter(tells), ...opened];
};

/** The name a question gives its answer: one it spells out (`NPM_TOKEN`), else the credential it asks for and what that opens. */
export const secretNameOf = (asked: string): string => {
    const spelled = SPELLED.exec(asked)?.[0];
    const name = spelled ?? namingWords(wordsOf(asked)).join(`_`).toUpperCase().slice(0, NAME_MAX).replace(/_+$/u, ``);
    // A name opens on a letter, and one a payment card's own fields use is kept for cards (protocol/cards/card-purchase.ts).
    return /^[A-Z]/u.test(name) && !isCardSecretName(name) ? name : [`SECRET`, name].filter((part) => part !== ``).join(`_`);
};

// The name, or the first of it numbered from 2 that nothing is stored under: a value given is never kept over another.
const freeName = (name: string, taken: ReadonlySet<string>): string => {
    let tried = name;
    for (let count = 2; taken.has(tried); count += 1) {
        tried = `${name}_${String(count)}`;
    }
    return tried;
};

const WHERE_CHARS = 200;

export const keepSecretAnswer = (deps: SecretAnswerDeps): KeepSecretAnswer => {
    const keep = async ({ conversationId, asked, value }: SecretAnswer): Promise<string> => {
        const name = freeName(secretNameOf(asked), new Set((await deps.names()).map((taken) => taken.toUpperCase())));
        // Before the value is stored, so there is no moment it could go anywhere unasked, and none is stored where it fails.
        await deps.guard(name);
        await deps.keep(name, value);
        const where = asked.replaceAll(/\s+/gu, ` `).trim().slice(0, WHERE_CHARS);
        await deps.note(name, { how: `asked`, at: deps.now(), conversation: conversationId, ...opt(`where`, where === `` ? undefined : where) });
        return name;
    };
    // One at a time, so two given together never take one name.
    let last: Promise<unknown> = Promise.resolve();
    return (answer) => {
        const kept = last.then(() => keep(answer));
        // The next one goes ahead whatever became of this one, whose own caller hears of it.
        last = kept.catch(() => undefined);
        return kept;
    };
};
