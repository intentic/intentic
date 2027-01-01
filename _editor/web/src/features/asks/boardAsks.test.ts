import type { Ask, AskSource } from "@intentic/extension-api";
import { askSources, asksOf, registerAskSource } from "./askSources";
import { accessAsk, askMatches, askOrder, extensionAsk, installAsk } from "./boardAsks";

// What waits on a person and is no chat's: the order the board draws it in, and what a search finds of it.

const source = (id: string): AskSource => ({ view: `approvals`, asks: () => [{ id, facet: `actions`, kind: `Post`, title: id }], open: () => undefined });
const post = (id: string, over: Partial<Ask> = {}) =>
    extensionAsk({ owner: `ext`, source: source(id) }, { id, facet: `actions`, kind: `Post`, title: `Release notes`, since: 20, ...over });
const access = accessAsk({ email: `ann@example.com`, at: 1, want: `maintainer`, place: `Secrets` }, `Asks to manage the sandbox`);
const install = installAsk({ id: `acme.digest`, approvedBefore: false } as Parameters<typeof installAsk>[0], { kind: `Extension`, context: `Runs nothing until you say yes` });
const key = (id: string): string => `ext:ext:approvals:${id}`;

it(`leads with what broke, then what waited longest, and what never said when goes last`, () => {
    expect(askOrder([install, post(`late`, { since: 50 }), post(`broken`, { since: 60, broken: true }), access]).map((ask) => ask.key)).toEqual([
        key(`broken`),
        `access:ann@example.com`,
        key(`late`),
        `install:acme.digest`,
    ]);
});

it(`is found by what its card shows and what it opens to`, () => {
    const letter = post(`a`, { context: `Discord · as acme`, body: `Refunds land the same day.` });
    expect([`release`, `discord`, `same day`, `post`, `invoice`].map((word) => askMatches(letter, word, false))).toEqual([true, true, true, true, false]);
    expect(askMatches(letter, `release`, true)).toBe(false);
    expect(askMatches(access, `secrets`, false)).toBe(true);
});

it(`names an ask by its source and itself, and by the view it opens in where its source has one`, () => {
    const ask: Ask = { id: `a`, facet: `actions`, kind: `Post`, title: `a` };
    const keyOf = (from: AskSource): string => extensionAsk({ owner: `ext`, source: from }, ask).key;
    expect([keyOf(source(`a`)), keyOf({ asks: () => [], card: () => Promise.reject(new Error(`unread`)) })]).toEqual([key(`a`), `ext:ext:a`]);
});

it(`draws an ask's own glyph where the app knows it, and a plain one otherwise`, () => {
    expect([post(`a`, { icon: `send` }).icon, post(`b`, { icon: `no-such-icon` }).icon, post(`c`).icon]).toEqual([`send`, `check-square`, `check-square`]);
});

it(`takes a source's asks once however often it registers, contains one that throws, and forgets it on disposal`, () => {
    const logged = jest.spyOn(console, `error`).mockImplementation(() => undefined);
    registerAskSource(`ext`, source(`old`));
    const kept = registerAskSource(`ext`, source(`new`));
    const throws = registerAskSource(`broken`, {
        ...source(`x`),
        asks: () => {
            throw new Error(`no queue`);
        },
    });
    expect(askSources().flatMap((entry) => asksOf(entry).map(({ id }) => id))).toEqual([`new`]);
    expect(logged).toHaveBeenCalledTimes(1);
    kept.dispose();
    throws.dispose();
    expect(askSources()).toEqual([]);
    logged.mockRestore();
});
