import golden from "../../../../../_shared/sandbox-contract/golden/native-messages.json";
import type { NativeMenuRow, NativeMessage } from "./nativeApp";

// WHAT THIS PAGE SAYS TO THE ANDROID APP IS READ THERE BY HAND (android-app `web/Bridge.kt`, `board/PageBoard.kt`), and it
// leaves out what it does not know. One file holds each message with every field it can carry: a kind or a field added to
// nativeApp.ts does not compile here until it is written, and the app's NativeMessagesTest reads the file with nothing
// left over, so what the page says and what the app draws move together.

type Whole<T> = T extends readonly (infer One)[] ? readonly Whole<One>[] : T extends object ? { readonly [Key in keyof T]-?: Whole<T[Key]> } : T;
type Said = { readonly [Kind in NativeMessage[`kind`]]: Whole<Extract<NativeMessage, { kind: Kind }>> };

const glyph = { outline: `M4 4h16`, solid: `M5 5h1v1Z` };
const mark = { glyph, tone: `warning`, spin: true } as const;
const press = { id: `drop`, label: `Drop`, main: true, danger: true, opens: true, path: `/cards/one`, asks: { title: `Drop it?`, words: `Nothing brings it back.` } } as const;
const row = { id: `line`, title: `A line`, short: { subject: `A line`, detail: `and what about it` }, mark, says: `What it says`, note: `A step left`, end: `2h`, path: `/lines/one`, presses: [press], busy: true, failure: `Offline` } as const;

const card = {
    id: `card`,
    lane: `attention`,
    at: `under`,
    pile: `asks`,
    mark,
    title: `A card`,
    end: `5m`,
    loud: `warning`,
    says: `What it is`,
    note: `What is left`,
    rows: [row],
    rest: 1,
    beyond: 3,
    presses: [press],
    path: `/cards/card`,
    busy: true,
    failure: `Refused`,
} as const;

const tile = { count: 2, glyph, bare: true, tone: `danger`, turns: true, says: `2 to read` } as const;

const said: Said = {
    open: { kind: `open`, path: `/agents/a` },
    signOut: { kind: `signOut` },
    setLook: { kind: `setLook`, look: `sunset` },
    routed: { kind: `routed`, path: `/workspace`, title: `Workspace`, canGoBack: true, later: true },
    compose: { kind: `compose`, conversationId: `a`, text: `Fix it` },
    ask: { kind: `ask`, text: `Read this` },
    back: { kind: `back` },
    drawn: { kind: `drawn` },
    head: { kind: `head`, title: `Models`, own: true },
    paste: { kind: `paste` },
    share: { kind: `share`, url: `https://port.example.dev/`, title: `Shop` },
    notifications: { kind: `notifications` },
    setLanguage: { kind: `setLanguage`, language: `pl` },
    call: { kind: `call`, name: `Ada`, video: true },
    callEnded: { kind: `callEnded` },
    sections: { kind: `sections`, sandbox: `sandbox`, sections: [{ path: `/ext/inbox`, label: `Inbox`, glyph, count: 2, tone: `danger`, says: `2 to read` }] },
    board: {
        kind: `board`,
        sandbox: `sandbox`,
        cards: [card],
        count: 1,
        stands: [`b`],
        faces: [
            {
                agent: `a`,
                title: `Nightly docs`,
                facts: `Opus 5.6 · inwin`,
                marks: [{ ...mark, count: `2`, says: `2 reviews passed` }],
                rows: [row],
                presses: [press],
                news: `Done`,
                tray: [row],
                rides: { says: `Opus 5.6`, end: `in 20m`, news: true },
                past: true,
                path: `/agents/a?view=whole`,
                busy: true,
                failure: `Refused`,
            },
        ],
        owners: [{ email: `ada@example.com`, label: `Ada` }],
        starters: [{ label: `Explain this code`, prompt: `Explain what this code does.` }],
    },
    earlier: { kind: `earlier`, sandbox: `sandbox`, query: `checkout`, card },
    shell: {
        kind: `shell`,
        sandbox: `sandbox`,
        shell: {
            workspace: tile,
            run: tile,
            connections: tile,
            needs: [{ glyph, tone: `warning`, says: `The build is out of date`, path: `/settings`, owed: true, press, pressSays: `Takes a minute`, busy: true, failure: `Offline` }],
            here: [{ name: `Ada`, initials: `A`, hue: 210, says: `Ada is here`, idle: true }],
            sensing: { title: `Listening`, what: `The microphone of one`, press, busy: true, failure: `Offline` },
            phones: `/phones/one`,
            start: { label: `Getting started`, says: `2 of 5`, path: `/cards/getting-started`, press: `tour` },
            asleep: [`b`],
            away: [`c`],
            rings: true,
        },
    },
};

/** The rows of an agent's menu the app asks for, which it reads by hand as well. */
const menu: Whole<readonly NativeMenuRow[]> = [{ id: `share`, label: `Share`, hint: `As a link`, mark, checked: true, path: `/agents/a?view=whole&act=share`, ask: `As a follow-up to a, `, fresh: { kind: `review`, afterTurn: true, actsAs: `shop` }, done: `You will be told` }];

it(`stands in the file the app reads, every message with every field`, () => {
    expect(golden).toEqual({ ...said, menu } as unknown as typeof golden);
});
