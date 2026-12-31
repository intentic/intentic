import { S2S_GRANT_KINDS, type S2sChatsGrant, type S2sGrantKind, type S2sGrantsInput } from "@intentic/sandbox-contract/schemas/s2s";
import type { IconName, StatusVariant } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";

// What a contact may do here, in words and a glyph: the short ones a row and a contact card list, joined, and the
// label, glyph, one visible line and weight each grant's control carries. One table, so the Contacts part, the
// directory listing and the `contact` card name and draw a grant alike: a reader who learnt the eye for "read records"
// in one place recognises it in the next.

/** The grants that are on, in the contract's order. */
const grantsOn = (grants: S2sGrantsInput): S2sGrantKind[] =>
    S2S_GRANT_KINDS.filter((kind) => {
        switch (kind) {
            case `task`:
            case `files`:
                return grants[kind] !== undefined;
            case `message`:
                return grants.message !== false;
            default:
                return grants[kind] === true;
        }
    });

/** One grant's short word, as a list of them reads: "message, report, hand tasks". */
export const grantWord = (kind: S2sGrantKind): string => {
    switch (kind) {
        case `message`:
            return t(`sandbox.contacts.grants.words.message`);
        case `report`:
            return t(`sandbox.contacts.grants.words.report`);
        case `task`:
            return t(`sandbox.contacts.grants.words.task`);
        case `records`:
            return t(`sandbox.contacts.grants.words.records`);
        case `operate`:
            return t(`sandbox.contacts.grants.words.operate`);
        case `wake`:
            return t(`sandbox.contacts.grants.words.wake`);
        case `files`:
            return t(`sandbox.contacts.grants.words.files`);
    }
};

/** The grants that are on, as a list: "message, report, hand tasks", or that it may do nothing here. Files it may also
 * change read as changing them, and tasks taken as the owner's own as directing the work. */
export const grantsLine = (grants: S2sGrantsInput): string => {
    const on = grantsOn(grants);
    const word = (kind: S2sGrantKind): string => {
        if (kind === `files` && grants.files?.write === true) {
            return t(`sandbox.contacts.grants.words.filesWrite`);
        }
        return kind === `task` && grants.task?.control === true ? t(`sandbox.contacts.grants.words.control`) : grantWord(kind);
    };
    return on.length === 0 ? t(`sandbox.contacts.grants.none`) : on.map(word).join(`, `);
};

/** Which chats here a contact's messages reach, as the choice under its messages grant reads; a person's contact, that person's own. */
export const chatsGrantLabel = (grant: S2sChatsGrant, personal: boolean): { readonly label: string; readonly hint: string } => {
    switch (grant) {
        case `off`:
            return { label: t(`sandbox.contacts.grants.chatsOff`), hint: t(`sandbox.contacts.grants.chatsOffHint`) };
        case `named`:
            return { label: t(`sandbox.contacts.grants.chatsNamed`), hint: t(`sandbox.contacts.grants.chatsNamedHint`) };
        case `replies`:
            return personal
                ? { label: t(`sandbox.contacts.grants.chatsTheirs`), hint: t(`sandbox.contacts.grants.chatsTheirsHint`) }
                : { label: t(`sandbox.contacts.grants.chatsReplies`), hint: t(`sandbox.contacts.grants.chatsRepliesHint`) };
    }
};

/** The glyph a grant is drawn with wherever it is named, so it is recognised before it is read. */
export const GRANT_ICONS = {
    message: `envelope`,
    report: `exclamation-triangle`,
    task: `play`,
    records: `eye`,
    operate: `terminal`,
    wake: `sun`,
    files: `folder`,
} as const satisfies Record<S2sGrantKind, IconName>;

/** What giving a grant away costs, for the ones that cost more than a message: drawn as a toned tag beside its label. */
export interface GrantWeight {
    readonly label: string;
    readonly tone: StatusVariant;
}

/** One grant's control: its label and glyph, the one line under it saying what it reaches, and its weight. */
export interface GrantLabel {
    readonly label: string;
    readonly icon: IconName;
    readonly line: string;
    readonly weight?: GrantWeight | undefined;
}
export const grantLabel = (kind: S2sGrantKind): GrantLabel => {
    const icon = GRANT_ICONS[kind];
    switch (kind) {
        case `message`:
            return { icon, label: t(`sandbox.contacts.grants.message`), line: t(`sandbox.contacts.grants.messageHint`) };
        case `report`:
            return { icon, label: t(`sandbox.contacts.grants.report`), line: t(`sandbox.contacts.grants.reportHint`) };
        case `task`:
            return {
                icon,
                label: t(`sandbox.contacts.grants.task`),
                line: t(`sandbox.contacts.grants.taskHint`),
                weight: { label: t(`sandbox.contacts.grants.weight.allowance`), tone: `warning` },
            };
        case `records`:
            return {
                icon,
                label: t(`sandbox.contacts.grants.records`),
                line: t(`sandbox.contacts.grants.recordsHint`),
                weight: { label: t(`sandbox.contacts.grants.weight.private`), tone: `warning` },
            };
        case `operate`:
            return {
                icon,
                label: t(`sandbox.contacts.grants.operate`),
                line: t(`sandbox.contacts.grants.operateHint`),
                weight: { label: t(`sandbox.contacts.grants.weight.full`), tone: `danger` },
            };
        case `wake`:
            return { icon, label: t(`sandbox.contacts.grants.wake`), line: t(`sandbox.contacts.grants.wakeHint`) };
        case `files`:
            return { icon, label: t(`sandbox.contacts.grants.files`), line: t(`sandbox.contacts.grants.filesHint`) };
    }
};
