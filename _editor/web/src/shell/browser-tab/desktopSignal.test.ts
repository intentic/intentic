import "@intentic/testing/dom";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { BURST, conversationPath, type NoticeChoice, type NoticeSubject, noticesFor, settledNotices } from "./desktopSignal";
import type { NewsItem } from "./fleetNews";

// The tab's news as the desktop app's notifications: one per caller and per finished turn, a burst counted in one, the
// system's sound once, and none at all where a chime rings for it.

const subject = (title: string, over: Partial<NoticeSubject> = {}): NoticeSubject => ({
    title,
    line: `Needs you · Question`,
    path: `/?conversation=${title}`,
    ...over,
});

// The fleet as the describer reads it: every agent named after itself.
const named = ({ about, kind, sandbox }: NewsItem): NoticeSubject | undefined =>
    about === `gone` ? undefined : subject(about, kind === `asks` ? { path: `/?sandbox=${sandbox}&conversation=${about}` } : { line: `Turn finished` });

const item = (kind: NewsItem[`kind`], about: string): NewsItem => ({ id: `sbx/agent/${about}/${kind}-1`, kind, source: `agent`, sandbox: `sbx`, about, at: 1 });
const asked = (...about: string[]): NewsItem[] => about.map((id) => item(`asks`, id));
const finished = (...about: string[]): NewsItem[] => about.map((id) => item(`finished`, id));

const all: NoticeChoice = { asks: true, finished: true, chimed: false, sound: true };

describe(`the notifications for a reading's news`, () => {
    it(`is one per caller and per finished turn, what needs the reader first, and only the first makes a sound`, () => {
        const notices = noticesFor([...finished(`b`), ...asked(`a`)], named, all);
        expect(notices).toEqual([
            { key: `news:sbx/agent/a/asks-1`, kind: `asks`, title: `a`, body: `Needs you · Question`, path: `/?sandbox=sbx&conversation=a`, silent: false },
            { key: `news:sbx/agent/b/finished-1`, kind: `finished`, title: `b`, body: `Turn finished`, path: `/?conversation=b`, silent: true },
        ]);
    });

    it(`counts a burst in one notification, naming what it counts and opening the board of the sandbox it is about`, () => {
        const keys = Array.from({ length: BURST + 1 }, (_, index) => `agent${index}`);
        activeSandboxId.value = `sbx`;
        const burst = noticesFor(asked(...keys), named, all);
        activeSandboxId.value = undefined;
        expect(burst).toEqual([
            {
                key: `asks:many`,
                kind: `asks`,
                title: `4 agents need you`,
                body: `agent0 · agent1 · agent2 · agent3`,
                path: insidePath(`sbx`, page.agents()),
                silent: false,
            },
        ]);
        const endings = noticesFor(finished(...keys), named, all);
        expect(endings.map((notice) => [notice.key, notice.title])).toEqual([[`finished:many`, `4 turns finished`]]);
    });

    it(`opens an agent on this computer in the window that told of it, by that window's own addresses`, () => {
        expect(conversationPath(`sbx`, `a`)).toBe(`/?sandbox=sbx&conversation=a`);
        window.__INTENTIC_LOCAL__ = { daemonUrl: `http://127.0.0.1:1`, token: `t`, id: `w1`, name: `folder`, path: `/home/me/folder` };
        try {
            expect(conversationPath(`local-w1`, `a`)).toBe(`/agents?focus=a`);
            const keys = Array.from({ length: BURST + 1 }, (_, index) => `agent${index}`);
            expect(noticesFor(asked(...keys), named, all).map((notice) => notice.path)).toEqual([`/agents`]);
        } finally {
            delete window.__INTENTIC_LOCAL__;
        }
    });

    it(`makes no sound where a chime rings for it, or inside the gap since the last one`, () => {
        const items = asked(`a`);
        expect(noticesFor(items, named, { ...all, chimed: true }).map((notice) => notice.silent)).toEqual([true]);
        expect(noticesFor(items, named, { ...all, sound: false }).map((notice) => notice.silent)).toEqual([true]);
    });

    it(`says nothing of a kind the reader turned off, nor of what it cannot name`, () => {
        const items = [...asked(`a`, `gone`), ...finished(`b`)];
        expect(noticesFor(items, named, { ...all, asks: false }).map((notice) => notice.key)).toEqual([`news:sbx/agent/b/finished-1`]);
        expect(noticesFor(items, named, { ...all, finished: false }).map((notice) => notice.key)).toEqual([`news:sbx/agent/a/asks-1`]);
        // The first that makes it up is the one with the sound, whichever kind it is.
        expect(noticesFor(items, named, { ...all, asks: false })[0]?.silent).toBe(false);
    });
});

it(`takes down what stands no more, whichever kind it was, and leaves what is not one piece of news`, () => {
    const up = new Set([`news:sbx/agent/a/asks-1`, `news:sbx/agent/b/finished-1`, `news:sbx/agent/c/asks-1`, `asks:many`, `test`]);
    expect(settledNotices(up, asked(`c`))).toEqual([`news:sbx/agent/a/asks-1`, `news:sbx/agent/b/finished-1`]);
    expect(settledNotices(up, [...asked(`a`, `c`), ...finished(`b`)])).toEqual([]);
});
