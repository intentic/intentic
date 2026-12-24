import "@intentic/testing/dom";
import { chatTabsKey } from "../../../../app/storage/browserStorage";
import { readTabSnapshot, writeTabSnapshot } from "../../../../models/conversations/tabs/tabSnapshot";

// The open chats as they come back after a reload, from this build's blob or another's: every readable tab once, a focus
// that names one of them, and one bad field costing only itself.
const KEY = chatTabsKey(`sb1`);
const blob = (active: string, tabs: unknown[], more: object = {}): string => JSON.stringify({ active, tabs, ...more });
const tab = (conversationId: string, more: object = {}): object => ({ conversationId, ...more });
const read = (stored: string) => {
    sessionStorage.setItem(KEY, stored);
    return readTabSnapshot(`sb1`);
};
const idsIn = (sandbox: string): string[] | undefined => readTabSnapshot(sandbox)?.tabs.map((held) => held.conversationId);

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
});

it(`keeps each sandbox's strip apart, and this window's own over the seed the last window left`, () => {
    expect([readTabSnapshot(`sb1`), readTabSnapshot(undefined)]).toEqual([undefined, undefined]);
    localStorage.setItem(KEY, blob(`seed`, [tab(`seed`), tab(`seed-2`)]));
    expect(idsIn(`sb1`)).toEqual([`seed`, `seed-2`]);
    writeTabSnapshot(`sb1`, blob(`mine`, [tab(`mine`)]));
    writeTabSnapshot(`sb2`, blob(`other`, [tab(`other`)]));
    expect([idsIn(`sb1`), idsIn(`sb2`)]).toEqual([[`mine`], [`other`]]);
    // A window opened after this one starts from what it left.
    sessionStorage.clear();
    expect(idsIn(`sb1`)).toEqual([`mine`]);
    localStorage.setItem(KEY, blob(`changed elsewhere`, [tab(`changed elsewhere`)]));
    expect(idsIn(`sb2`)).toEqual([`other`]);
});

// A duplicate id would render as two tabs sharing one key, mixing up names and closes.
it(`reads each conversation once, skips an entry with no identity, and keeps the focus and panes on tabs that exist`, () => {
    const tabs = [{ draft: `` }, tab(`a`, { title: `First` }), tab(`b`), tab(`a`, { title: `Again` }), { conversationId: 7 }];
    const run = { runId: `run-1`, mode: `pinned` };
    const whole = read(blob(`b`, tabs, { panes: [`a`, `gone`, `b`], run }));
    expect(whole?.tabs.map((held) => [held.conversationId, held.title])).toEqual([
        [`a`, `First`],
        [`b`, undefined],
    ]);
    expect(whole).toMatchObject({ active: `b`, panes: [`a`, `b`], run });
    // A focus that names nothing falls to the first tab, and is always on screen.
    expect(read(blob(`gone`, tabs, { run: { runId: `run-1`, mode: `invalid` } }))).toMatchObject({ active: `a`, panes: [`a`], run: undefined });
});

it.each([`not json`, blob(`a`, []), `[]`])(`reads %s as no snapshot, so the window opens on a fresh tab`, (stored) => {
    expect(read(stored)).toBeUndefined();
});

const WHOLE = {
    conversationId: `a`,
    isolated: false,
    registered: true,
    box: `sb9`,
    title: `Fix the login handler`,
    provider: `gemini`,
    harness: `claude-code`,
    account: `acct-work`,
    model: `gemini-3.1-pro-low`,
    modelSeeded: true,
    effort: `medium`,
    movedFrom: {
        provider: `claude`,
        value: `claude-opus-5`,
    },
    displacedModel: `claude-opus-5`,
    thinking: false,
    fast: false,
    auto: true,
    actsAs: `work`,
    session: {
        id: `sess-1`,
        provider: `claude`,
        harness: `native`,
        account: `acct-personal`,
    },
    forkOf: {
        conversationId: `source`,
        keep: 2,
        files: `now`,
    },
    freshOf: {
        conversationId: `origin`,
        kind: `review`,
    },
    autoLand: false,
    private: true,
    peek: true,
    standIn: true,
    leftAt: 1700,
    draft: `half a sentence`,
    draftAt: 1600,
    attachments: [
        {
            name: `pic.png`,
            path: `u1/pic.png`,
        },
    ],
};

it(`restores everything a tab carries`, () => {
    expect(read(blob(`a`, [WHOLE]))?.tabs).toEqual<unknown>([WHOLE]);
});

// Composite fields come back whole or not at all: a partial session or fork names nothing usable.
it.each<[string, unknown, unknown]>([
    [`displacedModel`, ``, undefined],
    [`actsAs`, ``, undefined],
    [`model`, ``, undefined],
    [`account`, ``, undefined],
    [`effort`, 3, undefined],
    [`thinking`, `yes`, undefined],
    [`draftAt`, `this morning`, undefined],
    [`leftAt`, `yesterday`, undefined],
    [`session`, { id: `sess-1`, provider: `claude` }, undefined],
    [`session`, { ...WHOLE.session, account: 42 }, { ...WHOLE.session, account: undefined }],
    [`forkOf`, { conversationId: `source`, keep: -1, files: `then` }, undefined],
    [`forkOf`, { conversationId: ``, keep: 2, files: `now` }, undefined],
    [`freshOf`, { conversationId: `origin`, kind: `audit` }, undefined],
    [`autoLand`, `no`, undefined],
    [`private`, 1, undefined],
    [`attachments`, [...WHOLE.attachments, { name: 42 }], WHOLE.attachments],
    // A loop a newer build stored reads as the provider's own.
    [`harness`, `hermes`, `native`],
    // An unstated tree is an isolated one.
    [`isolated`, undefined, true],
])(`reads an unusable %s (%j) as that field's default, keeping the rest of the tab`, (field, stored, restored) => {
    expect(read(blob(`a`, [{ ...WHOLE, [field]: stored }]))?.tabs).toEqual<unknown>([{ ...WHOLE, [field]: restored }]);
});
