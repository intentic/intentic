import type { ShareDetail } from "@intentic/sandbox-contract/schemas/share";
import type {
    ShareLink,
    ShareLinkAccessInput,
    ShareLinkCreate,
    ShareLinkExpiry,
    ShareLinkSettings,
    ShareLinkSource,
} from "@intentic/sandbox-contract/schemas/share-link";
import { z } from "zod";
import { PAGE_TITLE_MAX, type ShareSource } from "./shareHow";

// What the Share dialog holds while it is filled in, and the daemon inputs it becomes (`shareLinks.create` for a new
// snapshot, `shareLinks.settings` for one already made, `share.create` for a conversation's live page). Pure: the dialog
// draws it, the tests read it.

export type ShareAccessKind = ShareLinkAccessInput["kind"];

export interface ShareDraft {
    readonly title: string;
    /** A conversation's depth; ignored for a file or folder. */
    readonly detail: ShareDetail;
    /** The turns of a conversation it carries, by the row each opens with; undefined for all of them. */
    readonly turns: readonly string[] | undefined;
    readonly access: ShareAccessKind;
    /** Typed for a password link. Empty on a link that already has one means "keep it". */
    readonly password: string;
    readonly emails: readonly string[];
    /** Undefined while a link already made keeps the date it has. */
    readonly expiry: ShareLinkExpiry | undefined;
    readonly notify: boolean;
}

export const EXPIRIES = [`7d`, `30d`, `90d`, `never`] as const satisfies readonly ShareLinkExpiry[];
const DEFAULT_EXPIRY: ShareLinkExpiry = `30d`;
export const TITLE_MAX = 120;
export const PASSWORD_MIN = 4;
const INVITES_MAX = 50;

/** The name a share is headed with before anyone types one: the file's or folder's own name, a conversation's title. */
export const defaultTitle = (source: ShareSource, title?: string): string => {
    const given = title?.trim();
    if (given !== undefined && given !== ``) {
        return given.slice(0, TITLE_MAX);
    }
    if (source.kind === `conversation` || source.kind === `app`) {
        return ``;
    }
    const clean = source.path.replace(/\/+$/u, ``);
    return (clean.split(`/`).at(-1) ?? clean).slice(0, TITLE_MAX);
};

export const newDraft = (source: ShareSource, title?: string): ShareDraft => ({
    title: defaultTitle(source, title),
    detail: source.kind === `conversation` ? source.detail : `messages`,
    turns: source.kind === `conversation` ? source.turns : undefined,
    access: `link`,
    password: ``,
    emails: [],
    expiry: DEFAULT_EXPIRY,
    notify: false,
});

/** A link already made, as the dialog edits it: the password is never read back, so its field starts empty. */
export const draftOf = (link: ShareLink): ShareDraft => ({
    title: link.title,
    detail: link.source.kind === `conversation` ? link.source.detail : `messages`,
    turns: link.source.kind === `conversation` ? link.source.turns : undefined,
    access: link.access.kind,
    password: ``,
    emails: link.access.kind === `invite` ? link.access.emails : [],
    expiry: undefined,
    notify: link.notify,
});

// The rule the contract checks an invite's addresses by (ShareLinkAccessInputSchema), so a chip the field accepts is never
// refused on the way in.
const EMAIL = z.email();
export const isEmail = (text: string): boolean => EMAIL.safeParse(text).success;

/**
 * What was typed into the invite field, split where a person separates addresses (a comma, a semicolon, a space, a new
 * line, as a pasted list has them), lower-cased, and added to those already there without repeats.
 */
export const addEmails = (emails: readonly string[], typed: string): string[] => {
    const seen = new Set(emails.map((email) => email.toLowerCase()));
    const next = [...emails];
    for (const part of typed.split(/[\s,;]+/u)) {
        const email = part.trim().replace(/^<|>$/gu, ``).toLowerCase();
        if (email !== `` && !seen.has(email)) {
            seen.add(email);
            next.push(email);
        }
    }
    return next;
};

/** Which field stops the draft from being sent, first in the order they are drawn. */
export type DraftProblem = `title` | `turns` | `password` | `emails` | `bad-email`;

/** `had` is the access of the link being edited, which decides whether an empty password field keeps one. */
export const draftProblem = (draft: ShareDraft, had?: ShareLink[`access`]): DraftProblem | undefined => {
    if (draft.title.trim() === ``) {
        return `title`;
    }
    if (draft.turns?.length === 0) {
        return `turns`;
    }
    if (draft.access === `password`) {
        const keeps = had?.kind === `password` && draft.password === ``;
        if (!keeps && draft.password.length < PASSWORD_MIN) {
            return `password`;
        }
    }
    if (draft.access === `invite`) {
        if (draft.emails.length === 0 || draft.emails.length > INVITES_MAX) {
            return `emails`;
        }
        if (!draft.emails.every(isEmail)) {
            return `bad-email`;
        }
    }
    return undefined;
};

const accessInput = (draft: ShareDraft): ShareLinkAccessInput =>
    draft.access === `password`
        ? { kind: `password`, password: draft.password }
        : draft.access === `invite`
          ? { kind: `invite`, emails: [...draft.emails] }
          : { kind: `link` };

/** A conversation's depth and turns come from the draft, so the dialog's "What to include" is what the copy holds. */
const sourceWith = (source: ShareLinkSource, draft: ShareDraft): ShareLinkSource => {
    if (source.kind !== `conversation`) {
        return source;
    }
    return {
        kind: `conversation`,
        conversationId: source.conversationId,
        detail: draft.detail,
        ...(draft.turns === undefined ? {} : { turns: [...draft.turns] }),
    };
};

export const createInput = (source: ShareLinkSource, draft: ShareDraft): ShareLinkCreate => ({
    source: sourceWith(source, draft),
    title: draft.title.trim(),
    access: accessInput(draft),
    expiry: draft.expiry ?? DEFAULT_EXPIRY,
    notify: draft.notify,
});

const sameEmails = (a: readonly string[], b: readonly string[]): boolean =>
    a.length === b.length && [...a].sort().join(`\n`) === [...b].sort().join(`\n`);

// Whether the draft asks for different access than the link has. A password typed again is a change (a new key), an
// empty one on a password link is not.
const accessChanged = (link: ShareLink, draft: ShareDraft): boolean => {
    if (draft.access !== link.access.kind) {
        return true;
    }
    if (draft.access === `password`) {
        return draft.password !== ``;
    }
    return link.access.kind === `invite` && !sameEmails(link.access.emails, draft.emails);
};

/** Only what the draft changes, so a press that changes nothing sends nothing (and re-encrypts nothing). */
export const settingsInput = (link: ShareLink, draft: ShareDraft): ShareLinkSettings | undefined => {
    const title = draft.title.trim();
    const changes: ShareLinkSettings = { id: link.id };
    if (title !== link.title) {
        changes.title = title;
    }
    if (accessChanged(link, draft)) {
        changes.access = accessInput(draft);
    }
    if (draft.expiry !== undefined) {
        changes.expiry = draft.expiry;
    }
    if (draft.notify !== link.notify) {
        changes.notify = draft.notify;
    }
    return Object.keys(changes).length === 1 ? undefined : changes;
};

/** What holds a Live share back: only a conversation's page has a title and turns of its own to check. */
export const liveProblem = (source: ShareSource, draft: ShareDraft): DraftProblem | undefined => {
    if (source.kind !== `conversation`) {
        return undefined;
    }
    if (draft.title.trim() === ``) {
        return `title`;
    }
    return draft.turns?.length === 0 ? `turns` : undefined;
};

/** A conversation shared Live: a page in `public/` with the draft's title, depth and turns. */
export const pageInput = (source: Extract<ShareSource, { kind: `conversation` }>, draft: ShareDraft) => ({
    conversationId: source.conversationId,
    title: draft.title.trim().slice(0, PAGE_TITLE_MAX),
    detail: draft.detail,
    ...(draft.turns === undefined ? {} : { turns: [...draft.turns] }),
});
