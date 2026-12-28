import type { NeedSubject } from "@intentic/sandbox-contract/schemas/needs";
import type { ContactPairNeed } from "@intentic/sandbox-contract/schemas/s2s";
import type { Services } from "../../../composition.js";
import { contactServerName } from "../../../s2s/contacts/contact-mounts.js";
import { type ContactRow, vouchedSandboxOf } from "../../../s2s/contacts/contacts-store.js";
import type { Met, NeedKindHandler } from "../../need-kinds.js";

// One of the owner's own sandboxes made a contact (`contacts add <own sandbox>`), with no handshake: their editor, signed
// in to both, makes each the other's contact (the editor's components/contactPairing.ts) under the grants they pick on the
// card, then answers with the contact it made. An address, or a request waiting here, is contact-need.ts's.

export interface ContactPairNeedDeps {
    readonly contacts: () => Promise<readonly ContactRow[]>;
    // The zone the platform names sandboxes in, by which an address there vouches for a sandbox's id.
    readonly zone: () => string | undefined;
}

const subjectOf = (subject: NeedSubject): ContactPairNeed | undefined => (subject.kind === "contact-pair" ? subject : undefined);

const metBy = (sandbox: string, row: ContactRow): Met => {
    const name = contactServerName(row);
    return {
        result: `${sandbox} is a contact of this sandbox now, "${name}".`,
        use: [`From your next turn hand it tasks with \`contacts task ${name}\` (or the \`spawn\` tool with \`to: "${name}"\`), or send it words and files with \`contacts send ${name}\`.`],
    };
};

export const contactPairNeed = (deps: ContactPairNeedDeps): NeedKindHandler => {
    const accepted = async (): Promise<ContactRow[]> => (await deps.contacts()).filter((row) => row.state === "accepted" && row.scope.kind === "sandbox");
    // The contact the owner's name for a sandbox means, when exactly one answers to it: by its name, that name as one word
    // (an agent writes "ops-box" for "Ops box"), its address, or the id the platform vouches for.
    const named = async (sandbox: string): Promise<ContactRow | undefined> => {
        const wanted = sandbox.trim().toLowerCase();
        const matching = (await accepted()).filter((row) =>
            [row.name, row.document.name, contactServerName(row), row.address, vouchedSandboxOf(row, deps.zone())].some((value) => value?.toLowerCase() === wanted),
        );
        return matching.length === 1 ? matching[0] : undefined;
    };
    return {
        resolve: async (ask) => {
            if (ask.kind !== "contact-pair") {
                return { kind: "refused", code: "invalid", message: "Not a contact pairing ask." };
            }
            const held = await named(ask.sandbox);
            return held === undefined
                ? { kind: "raise", subject: { kind: "contact-pair", sandbox: ask.sandbox }, title: `Make ${ask.sandbox} a contact` }
                : { kind: "met", message: `${ask.sandbox} is already a contact here, "${contactServerName(held)}" (\`contacts\`).` };
        },
        check: async (need) => {
            const sandbox = subjectOf(need.subject)?.sandbox;
            const row = sandbox === undefined ? undefined : await named(sandbox);
            return sandbox === undefined || row === undefined ? undefined : metBy(sandbox, row);
        },
        // A sandbox-scoped contact is the owner's or a maintainer's to make, as contact-need.ts holds it.
        mayAnswer: (_need, by) => (by.maintainer === true ? undefined : "Only this sandbox's owner or a maintainer adds a contact for it."),
        // The reader may pick another of their sandboxes than the one the agent named, so the answer says which contact was
        // made; one that names none here paired nothing.
        answer: async (need, answer) => {
            const sandbox = subjectOf(need.subject)?.sandbox;
            const made = answer.kind === "approve" && answer.contact !== undefined ? (await accepted()).find((row) => row.id === answer.contact) : undefined;
            return sandbox === undefined || made === undefined
                ? { refused: "No contact was made: pick one of your sandboxes on the card and add it." }
                : { status: "met", ...metBy(made.name ?? made.document.name, made) };
        },
        nextTurn: () => false,
        key: (subject) => subjectOf(subject)?.sandbox ?? "",
    };
};

/** The `contact-pair` need kind, wired to this daemon. */
export const contactPairNeedOf = (whole: () => Services): NeedKindHandler =>
    contactPairNeed({ contacts: () => whole().s2s.contacts.list(), zone: () => whole().s2s.core.deps.zone });
