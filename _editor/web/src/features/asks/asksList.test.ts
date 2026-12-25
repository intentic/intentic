import type { Ask, AskSource } from "@intentic/extension-api";
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { asksClaim, askSources, asksOf, registerAskSource } from "./askSources";
import { accessItem, askOrder, askSections, asksBadgeOf, chatItem, extensionItem, needItem, nextAfter, wakeItem, type AskItem } from "./asksList";

// The Asks page's one list: what waits on a person from every source, ordered by what stops an agent, and counted on its
// tile only where no other tile already counts it.

const need = (id: string, over: Partial<Need> = {}): Need => ({
    id,
    conversationId: `c-${id}`,
    subject: { kind: `secret`, name: `STRIPE_KEY` },
    title: `Paste STRIPE_KEY`,
    status: `open`,
    createdAt: 10,
    updatedAt: 10,
    ...over,
});
const idle = { title: `Billing`, running: false };
const access = accessItem({ email: `ann@example.com`, at: 1, want: `maintainer`, place: `Secrets` }, `Maintainer`);
const sourceOf = (id: string): AskSource => ({
    view: `approvals`,
    asks: () => [{ id, facet: `actions`, kind: `Post`, title: id }],
    open: () => undefined,
});
const extensionAsk = (id: string, over: Partial<Ask> = {}): AskItem =>
    extensionItem({ owner: `ext`, source: sourceOf(id) }, { id, facet: `actions`, kind: `Post`, title: `Release notes`, since: 20, ...over });
const key = (id: string): string => `ext:ext:approvals:${id}`;

it.each<[string, Need, typeof idle | undefined, AskItem[`group`]]>([
    [`idle`, need(`a`), idle, `blocking`],
    [`running on beside it`, need(`a`), { ...idle, running: true }, `waiting`],
    [`already said yes to`, need(`a`, { status: `working` }), idle, `waiting`],
    [`not listed here`, need(`a`), undefined, `waiting`],
])(`says whether an agent is stopped on a need whose conversation is %s`, (_name, asked, conversation, group) => {
    expect(needItem(asked, conversation).group).toBe(group);
});

it(`leads with what stops an agent, then what broke, then what waited longest`, () => {
    const items = [
        extensionAsk(`late`, { since: 50 }),
        extensionAsk(`broken`, { since: 60, broken: true }),
        needItem(need(`n`, { createdAt: 5 }), idle),
        access,
        extensionAsk(`undated`, { since: undefined }),
    ];
    expect(askSections(items).map((section) => [section.group, section.items.map((item) => item.key)])).toEqual([
        [`blocking`, [`need:n`]],
        [`waiting`, [key(`broken`), `access:ann@example.com`, key(`late`), key(`undated`)]],
    ]);
});

it(`opens the next line once the open one is answered, else the one before, else nothing`, () => {
    const [first, second, third] = askOrder([`a`, `b`, `c`].map((id, since) => extensionAsk(id, { since }))) as [AskItem, AskItem, AskItem];
    const before = [first, second, third];
    expect(nextAfter(before, [first, third], key(`b`))).toBe(key(`c`));
    expect(nextAfter(before, [first, second], key(`c`))).toBe(key(`b`));
    expect(nextAfter(before, [], key(`a`))).toBeUndefined();
});

// A wait another tile already counts is listed here and never counted twice (needs.md, 2026-10-12).
it(`counts only what no other tile counts, and turns danger while one of those broke`, () => {
    const words = (count: number): string => `${count} waiting`;
    const conversations = [
        needItem(need(`n`), undefined),
        chatItem({ id: `t`, title: `Refactor`, since: 3 }, `question`),
        wakeItem({ id: `w`, automationId: `nightly`, createdAt: 1 }),
    ];
    expect(asksBadgeOf(conversations, words)).toBeUndefined();
    expect(asksBadgeOf([...conversations, access, extensionAsk(`a`)], words)).toEqual({ count: 2, tone: `info`, tooltip: `2 waiting` });
    expect(asksBadgeOf([extensionAsk(`a`, { broken: true })], words)?.tone).toBe(`danger`);
});

it(`replaces a view's source when it registers again, and the replaced one's disposal leaves the new one`, () => {
    const first = registerAskSource(`ext`, sourceOf(`a`));
    const second = registerAskSource(`ext`, sourceOf(`b`));
    first.dispose();
    expect(askSources().flatMap(asksOf).map((ask) => ask.id)).toEqual([`b`]);
    expect(asksClaim(`ext`, `approvals`)).toBe(true);
    expect(asksClaim(`other`, `approvals`)).toBe(false);
    second.dispose();
    expect(askSources()).toEqual([]);
});

it(`lists nothing from a source whose read throws, rather than taking the page down`, () => {
    const said = jest.spyOn(console, `error`).mockImplementation(() => undefined);
    const broken = registerAskSource(`flaky`, {
        view: `flaky`,
        asks: () => {
            throw new Error(`boom`);
        },
        open: () => undefined,
    });
    expect(askSources().flatMap(asksOf)).toEqual([]);
    expect(said).toHaveBeenCalledTimes(1);
    broken.dispose();
    said.mockRestore();
});
