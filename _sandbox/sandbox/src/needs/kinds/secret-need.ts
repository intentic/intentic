import type { Need, NeedAsk, NeedSubject, SecretNeed } from "@intentic/sandbox-contract/schemas/needs";
import type { SecretAbout } from "@intentic/sandbox-contract/schemas/secrets";
import { opt } from "../../opt.js";
import type { NamedSecret } from "../../secrets/secret-registry.js";
import type { AskContext, Met, NeedKindHandler, Resolved, SecretGiven, SecretKeepOn } from "../need-kinds.js";

// A secret's value the agent needs (docs/architecture/needs.md). The agent names it and says where it will go; a person
// pastes the value into the card, and it goes straight to the store the reference resolves from. The value never
// travels through a need, a transcript, or anything the agent can read: it is written, then referred to by name.

export interface SecretNeedDeps {
    readonly registry: () => Promise<readonly NamedSecret[]>;
    // Stores a value under a name where `{{secret:NAME}}` resolves it: where that name already lives, else the sandbox's
    // own store.
    readonly keep: (name: string, value: string) => Promise<void>;
    // The names a keyring on one of the owner's computers shares here: a name one holds is stored as far as an ask goes.
    readonly deviceHeld?: () => Promise<readonly string[]>;
    // Sends a value to the keyring on one of the owner's computers to keep, storing nothing here: answers whether it
    // waits there for that computer's next unlock, or throws with why it could not go.
    readonly keepOn?: (name: string, value: string, keepOn: SecretKeepOn) => Promise<{ readonly pending: boolean }>;
    // Starts a secret's host guard on with the hosts a person kept on the card, only where no guard is on yet: a guard
    // somebody already set is theirs, and is never narrowed or widened from a card. Answers what became of it.
    readonly startGuard?: (name: string, hosts: readonly string[]) => Promise<GuardStart>;
    // (2026-12-16) Notes how a value a person gave came to be here, and the group the agent named for it when it asked
    // (secrets/notes/secret-notes.ts), never over a group a person picked. Never throws: the value is stored by then.
    readonly note?: (name: string, about: SecretAbout, group: string | undefined) => Promise<void>;
}

// A guard started with the person's hosts; one already on, left as it was; or the guard file could not be written.
export type GuardStart = "started" | "kept" | "failed";

// What the agent is told of the guard, after the sentence saying the value is stored.
const guardWords = (subject: SecretNeed, hosts: readonly string[], start: GuardStart): string => {
    const list = hosts.join(", ");
    switch (start) {
        case "started":
            return ` Its host guard is on: it goes unasked only to ${list}, and a use anywhere else asks a person first.`;
        case "kept":
            return ` ${subject.name} already had its host guard on, which was left as it is: \`secrets hosts ${subject.name}\` shows where it may go.`;
        case "failed":
            return ` Its host guard could not be set, so it is off: \`secrets hosts ${subject.name} on\` turns it on.`;
    }
};

// How the agent spends it, honestly per runtime: a loop whose shell fills a reference in at execution (the Claude Code
// loop; Codex, Cursor and Pi through their hooks) is told to write one; any other is told it won't be filled.
// A value with lines is told the file form first: spliced into a command, its newlines and quotes would change it.
const useOf = (name: string, context: Pick<AskContext, "standing"> | undefined, multiline = false): string[] =>
    context?.standing !== undefined && context.standing.secrets === "none"
        ? [`This conversation's runtime does not fill in {{secret:…}} references, so the value is there for a Claude Code turn and for connections that read it, not for this shell.`]
        : multiline
          ? [
                `It has lines, so write {{secret:${name}|file}} where a file goes: the sandbox turns it into the path of a private file holding the value exactly (\`--env-file {{secret:${name}|file}}\`, \`set -a; . {{secret:${name}|file}}; set +a\`, \`cp {{secret:${name}|file}} <path>\`), and the value never appears in what you read.`,
            ]
          : [`Write {{secret:${name}}} where the value goes (a command, a header, an env assignment): the sandbox fills it in at execution, and it never appears in what you read.`];

const titleOf = (subject: SecretNeed): string => (subject.replace === true ? `A new value for ${subject.name}` : `The ${subject.name} secret`);

// What a value sent to a computer's keyring comes to, for the agent: kept there, and usable from here once taken in.
const keptOnWords = (subject: SecretNeed, keepOn: SecretKeepOn, pending: boolean): Met => ({
    result: pending
        ? `${subject.name} was sent to the keyring on ${keepOn.device}, where it waits for that computer's next unlock: once a person there unlocks the keyring and says yes, it is kept there and shared with this sandbox. Nothing was stored in the sandbox.`
        : `${subject.name} is kept in the keyring on ${keepOn.device}, shared with this sandbox; nothing was stored in the sandbox.`,
    use: [
        `Write {{secret:${subject.name}}} where the value goes: each use asks the keyring on ${keepOn.device} for it${keepOn.mode === "each-use" ? ", and a person there says yes every time" : ""}, so that computer has to be on.`,
    ],
});

export const secretNeed = (deps: SecretNeedDeps): NeedKindHandler & { readonly provide: (need: Need, value: string, given?: SecretGiven) => Promise<Met> } => {
    const stored = async (name: string): Promise<boolean> =>
        (await deps.registry()).some((secret) => secret.name === name && secret.source !== "device") || ((await deps.deviceHeld?.()) ?? []).includes(name);

    const resolve = async (ask: NeedAsk, context: AskContext): Promise<Resolved> => {
        if (ask.kind !== "secret") {
            return { kind: "refused", code: "invalid", message: "Not a secret ask." };
        }
        if (ask.replace !== true && (await stored(ask.name))) {
            return {
                kind: "met",
                message: [
                    `${ask.name} is already stored.`,
                    ...useOf(ask.name, context, ask.multiline === true),
                    "If the service refuses it, ask again with --replace.",
                ].join(" "),
            };
        }
        const subject: SecretNeed = {
            kind: "secret",
            name: ask.name,
            ...(ask.where === undefined ? {} : { where: ask.where }),
            ...(ask.link === undefined ? {} : { link: ask.link }),
            ...(ask.hint === undefined ? {} : { hint: ask.hint }),
            ...(ask.replace === true ? { replace: true } : {}),
        };
        if (ask.multiline === true) {
            subject.multiline = true;
        }
        if (ask.group !== undefined) {
            subject.group = ask.group;
        }
        if (ask.hosts !== undefined && ask.hosts.length > 0) {
            subject.hosts = [...new Set(ask.hosts)];
        }
        return { kind: "raise", subject, title: titleOf(subject) };
    };

    const subjectOf = (need: Need): SecretNeed | undefined => (need.subject.kind === "secret" ? need.subject : undefined);
    // Who asked for it and what they said it was for, kept once a person has given it, wherever it went.
    const noteAsked = async (need: Need, subject: SecretNeed): Promise<void> =>
        deps.note?.(
            subject.name,
            { how: "asked", at: Date.now(), conversation: need.conversationId, ...opt("where", subject.where), ...opt("link", subject.link) },
            subject.group,
        );

    return {
        resolve,
        // A replacement is met only by a value given for it: the old one existing is exactly what was wrong.
        check: async (need) => {
            const subject = subjectOf(need);
            if (subject === undefined || subject.replace === true || !(await stored(subject.name))) {
                return undefined;
            }
            return { result: `${subject.name} is stored.`, use: useOf(subject.name, undefined, subject.multiline === true) };
        },
        answer: async (need, answer) => {
            const subject = subjectOf(need);
            if (subject === undefined) {
                return { refused: "Not a secret need." };
            }
            if (answer.kind === "accept") {
                return { status: "working" };
            }
            // Stored some other way (the Secrets view, a deploy): the person says so, and the store has to agree.
            if (answer.kind === "apply" && (await stored(subject.name))) {
                return { status: "met", result: `${subject.name} is stored.`, use: useOf(subject.name, undefined, subject.multiline === true) };
            }
            return { refused: `${subject.name} is not stored yet: paste its value into the card, or add it on the Secrets view.` };
        },
        provide: async (need, value, given = {}) => {
            const subject = subjectOf(need);
            if (subject === undefined) {
                throw new Error("Not a secret need.");
            }
            const { keepOn } = given;
            // A computer's keyring keeps its own list of where a value may go, so the card's hosts are not read for it.
            if (keepOn !== undefined) {
                if (deps.keepOn === undefined) {
                    throw new Error("This sandbox cannot send a value to a computer's keyring.");
                }
                const { pending } = await deps.keepOn(subject.name, value, keepOn);
                await noteAsked(need, subject);
                return keptOnWords(subject, keepOn, pending);
            }
            // Only hosts the agent proposed: the card offers those, and a person keeps or drops them, never adds one.
            const hosts = [...new Set(given.hosts ?? [])].filter((host) => subject.hosts?.includes(host) === true);
            // Before the value is stored, so its first use already meets the guard.
            const start = hosts.length === 0 || deps.startGuard === undefined ? undefined : await deps.startGuard(subject.name, hosts);
            await deps.keep(subject.name, value);
            await noteAsked(need, subject);
            const kept = `${subject.name} is stored${subject.replace === true ? ", in place of the value that was refused" : ""}.`;
            return { result: start === undefined ? kept : `${kept}${guardWords(subject, hosts, start)}`, use: useOf(subject.name, undefined, subject.multiline === true) };
        },
        nextTurn: () => false,
        key: (subject: NeedSubject) => (subject.kind === "secret" ? subject.name : ""),
    };
};
