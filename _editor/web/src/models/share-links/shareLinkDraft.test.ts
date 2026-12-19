import { ShareLinkCreateSchema, ShareLinkSettingsSchema, type ShareLink } from "@intentic/sandbox-contract/schemas/share-link";
import { addEmails, createInput, defaultTitle, draftOf, draftProblem, liveProblem, newDraft, pageInput, settingsInput } from "./shareLinkDraft";

const PDF = { kind: `file`, path: `board/offer.pdf` } as const;

const link = (patch: Partial<ShareLink> = {}): ShareLink => ({
    id: `k3x9`,
    title: `offer.pdf`,
    source: PDF,
    access: { kind: `link` },
    url: `https://share.example/s/k3x9#k=abc`,
    state: `live`,
    createdAt: 1,
    updatedAt: 1,
    expiresAt: 2,
    notify: false,
    bytes: 10,
    files: 1,
    views: 0,
    lastViewedAt: null,
    viewers: [],
    ...patch,
});

describe(`a new share's draft`, () => {
    it(`is headed by the file's or folder's own name, and a conversation's given title`, () => {
        expect(defaultTitle(PDF)).toBe(`offer.pdf`);
        expect(defaultTitle({ kind: `folder`, path: `site/` })).toBe(`site`);
        expect(defaultTitle({ kind: `conversation`, conversationId: `c1`, detail: `messages` }, `  Pricing plan `)).toBe(`Pricing plan`);
    });

    it(`opens to anyone with the link for 30 days, telling Intentic nothing`, () => {
        const draft = newDraft(PDF);
        expect(draft).toMatchObject({ access: `link`, expiry: `30d`, notify: false });
        expect(createInput(PDF, draft)).toEqual({ source: PDF, title: `offer.pdf`, access: { kind: `link` }, expiry: `30d`, notify: false });
    });

    it(`becomes what the contract accepts, for each of the three levels`, () => {
        const base = newDraft(PDF);
        for (const draft of [
            base,
            { ...base, access: `password`, password: `tulip-22` } as const,
            { ...base, access: `invite`, emails: [`maria@example.com`] } as const,
        ]) {
            expect(draftProblem(draft)).toBeUndefined();
            expect(ShareLinkCreateSchema.safeParse(createInput(PDF, draft)).success).toBe(true);
        }
    });

    it(`carries a conversation's depth as the dialog chose it`, () => {
        const source = { kind: `conversation`, conversationId: `c1`, detail: `messages` } as const;
        const input = createInput(source, { ...newDraft(source, `Plan`), detail: `everything` });
        expect(input.source).toEqual({ ...source, detail: `everything` });
    });

    it(`carries the turns the dialog unticked out, and names none when all are kept`, () => {
        const source = { kind: `conversation`, conversationId: `c1`, detail: `messages` } as const;
        expect(createInput(source, { ...newDraft(source, `Plan`), turns: [`u2`] }).source).toEqual({ ...source, turns: [`u2`] });
        expect(createInput(source, newDraft(source, `Plan`)).source).toEqual(source);
        expect(ShareLinkCreateSchema.safeParse(createInput(source, { ...newDraft(source, `Plan`), turns: [`u2`] })).success).toBe(true);
    });

    it(`holds the press while no turn is ticked`, () => {
        const source = { kind: `conversation`, conversationId: `c1`, detail: `messages` } as const;
        expect(draftProblem({ ...newDraft(source, `Plan`), turns: [] })).toBe(`turns`);
    });
});

describe(`what holds the press back`, () => {
    const base = newDraft(PDF);

    it(`holds a Live share back only for a conversation's title and turns, never for a snapshot's access`, () => {
        const chat = { kind: `conversation`, conversationId: `c1`, detail: `messages` } as const;
        expect(liveProblem(PDF, { ...base, title: ``, access: `password`, password: `` })).toBeUndefined();
        expect(liveProblem(chat, { ...newDraft(chat, `Plan`), access: `invite`, emails: [] })).toBeUndefined();
        expect(liveProblem(chat, newDraft(chat))).toBe(`title`);
        expect(liveProblem(chat, { ...newDraft(chat, `Plan`), turns: [] })).toBe(`turns`);
    });

    it(`makes a conversation's live page from the draft, its title cut to a page's length`, () => {
        const chat = { kind: `conversation`, conversationId: `c1`, detail: `messages` } as const;
        const draft = { ...newDraft(chat, `x`.repeat(100)), detail: `everything`, turns: [`u2`] } as const;
        expect(pageInput(chat, draft)).toEqual({ conversationId: `c1`, title: `x`.repeat(80), detail: `everything`, turns: [`u2`] });
        expect(pageInput(chat, newDraft(chat, `Plan`))).toEqual({ conversationId: `c1`, title: `Plan`, detail: `messages` });
    });

    it(`names the first field in the order they are drawn`, () => {
        expect(draftProblem({ ...base, title: `  ` })).toBe(`title`);
        expect(draftProblem({ ...base, access: `password`, password: `abc` })).toBe(`password`);
        expect(draftProblem({ ...base, access: `invite`, emails: [] })).toBe(`emails`);
        expect(draftProblem({ ...base, access: `invite`, emails: [`maria@example.com`, `not-an-address`] })).toBe(`bad-email`);
    });

    it(`lets an empty password keep the one a link already has`, () => {
        const had = { kind: `password` } as const;
        expect(draftProblem({ ...base, access: `password`, password: `` }, had)).toBeUndefined();
        expect(draftProblem({ ...base, access: `password`, password: `` }, { kind: `link` })).toBe(`password`);
    });
});

describe(`invite addresses`, () => {
    it(`split a pasted list wherever a person separates them, without repeats`, () => {
        expect(addEmails([`maria@example.com`], `Jan@Example.com, maria@example.com; <ola@example.com>\nkim@example.com`)).toEqual([
            `maria@example.com`,
            `jan@example.com`,
            `ola@example.com`,
            `kim@example.com`,
        ]);
    });
});

describe(`changing a link already made`, () => {
    it(`starts from what it has, its password unread and its date kept`, () => {
        const draft = draftOf(link({ access: { kind: `invite`, emails: [`maria@example.com`] }, notify: true }));
        expect(draft).toMatchObject({ access: `invite`, emails: [`maria@example.com`], password: ``, expiry: undefined, notify: true });
    });

    it(`sends nothing when nothing changed`, () => {
        expect(settingsInput(link(), draftOf(link()))).toBeUndefined();
        const invited = link({ access: { kind: `invite`, emails: [`a@example.com`, `b@example.com`] } });
        expect(settingsInput(invited, { ...draftOf(invited), emails: [`b@example.com`, `a@example.com`] })).toBeUndefined();
        const locked = link({ access: { kind: `password` } });
        expect(settingsInput(locked, draftOf(locked))).toBeUndefined();
    });

    it(`sends only what changed, a new expiry counted from now`, () => {
        const before = link();
        const input = settingsInput(before, { ...draftOf(before), access: `password`, password: `tulip-22`, expiry: `7d` });
        expect(input).toEqual({ id: `k3x9`, access: { kind: `password`, password: `tulip-22` }, expiry: `7d` });
        expect(ShareLinkSettingsSchema.safeParse(input).success).toBe(true);
        expect(settingsInput(before, { ...draftOf(before), title: `Offer`, notify: true })).toEqual({ id: `k3x9`, title: `Offer`, notify: true });
    });
});
