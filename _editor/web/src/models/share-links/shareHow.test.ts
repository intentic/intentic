import type { PortSummary } from "@intentic/sandbox-contract/schemas/ports";
import type { PublicList } from "@intentic/sandbox-contract/schemas/public";
import type { ShareLinksList } from "@intentic/sandbox-contract/schemas/share-link";
import { describe, expect, test } from "bun:test";
import { defaultHow, forwardedPortOf, liveHeld, outboxEntryOf, outboxPathOf, snapshotHeld } from "./shareHow";

const FILE = { kind: `file`, path: `docs/report.pdf` } as const;
const FOLDER = { kind: `folder`, path: `build/site/` } as const;
const APP = { kind: `app`, port: 5173 } as const;
const can: ShareLinksList = { available: true, links: [] };
const cannot = (unavailable: NonNullable<ShareLinksList[`unavailable`]>): ShareLinksList => ({ available: false, unavailable, links: [] });

const outbox: PublicList = {
    url: `https://public-1-abc.example`,
    files: [
        { path: `report.pdf`, size: 1, modifiedAt: 5, url: `https://public-1-abc.example/report.pdf` },
        { path: `site/index.html`, size: 1, modifiedAt: 7, url: `https://public-1-abc.example/site/index.html` },
        { path: `site/app.js`, size: 1, modifiedAt: 9, url: `https://public-1-abc.example/site/app.js` },
        { path: `.env`, size: 1, modifiedAt: 2, blocked: `a hidden name` },
    ],
};

describe(`how a thing can be shared`, () => {
    test(`Snapshot first where the sandbox can make one, or has not said yet; Live where it cannot`, () => {
        expect(defaultHow(FILE, can)).toBe(`snapshot`);
        expect(defaultHow(FILE, undefined)).toBe(`snapshot`);
        for (const reason of [`no-platform`, `not-offered`, `unreachable`] as const) {
            expect(snapshotHeld(FILE, cannot(reason))).toBe(reason);
            expect(defaultHow(FILE, cannot(reason))).toBe(`live`);
        }
    });

    test(`an app is Live only: a running process has no snapshot`, () => {
        expect(snapshotHeld(APP, can)).toBe(`app`);
        expect(defaultHow(APP, can)).toBe(`live`);
    });

    test(`what already sits in public/ is live as it is`, () => {
        expect(liveHeld({ kind: `file`, path: `public/index.html` }, can)).toBe(`in-outbox`);
        expect(liveHeld({ kind: `folder`, path: `public` }, can)).toBe(`in-outbox`);
        expect(liveHeld(FILE, can)).toBeUndefined();
    });

    test(`a conversation is live only from a sandbox with an address to serve its link at`, () => {
        const chat = { kind: `conversation`, conversationId: `c`, detail: `messages` } as const;
        expect(liveHeld(chat, { ...can, keepsHere: false })).toBe(`no-address`);
        expect(liveHeld(chat, { ...can, keepsHere: true })).toBeUndefined();
        expect(liveHeld(chat, undefined)).toBeUndefined();
        expect(liveHeld(FILE, { ...can, keepsHere: false })).toBeUndefined();
    });
});

describe(`where a file or folder is live`, () => {
    test(`under its own name at the top of public/, as Share live copies it`, () => {
        expect(outboxPathOf(`docs/report.pdf`)).toBe(`report.pdf`);
        expect(outboxPathOf(`build/site/`)).toBe(`site`);
        expect(outboxPathOf(`public/site/index.html`)).toBe(`site/index.html`);
    });

    test(`a file by its name, a folder by what it holds, with the folder's own address`, () => {
        expect(outboxEntryOf(FILE, outbox)).toEqual({ path: `report.pdf`, url: `https://public-1-abc.example/report.pdf`, blocked: undefined, modifiedAt: 5, itself: false });
        expect(outboxEntryOf(FOLDER, outbox)).toEqual({ path: `site`, url: `https://public-1-abc.example/site/`, blocked: undefined, modifiedAt: 9, itself: false });
        expect(outboxEntryOf({ kind: `file`, path: `public/site/app.js` }, outbox)?.itself).toBe(true);
        expect(outboxEntryOf({ kind: `file`, path: `public/.env` }, outbox)?.blocked).toBe(`a hidden name`);
    });

    test(`nothing for what is not there, a conversation, or an unread outbox`, () => {
        expect(outboxEntryOf({ kind: `file`, path: `notes.md` }, outbox)).toBeUndefined();
        expect(outboxEntryOf({ kind: `folder`, path: `report.pdf` }, outbox)).toBeUndefined();
        expect(outboxEntryOf({ kind: `conversation`, conversationId: `c`, detail: `messages` }, outbox)).toBeUndefined();
        expect(outboxEntryOf(FILE, undefined)).toBeUndefined();
    });
});

test(`an app is live on its port once that port is forwarded; a runner's port is in no list here`, () => {
    const port = { port: 5173, forwarded: true, previewUrl: `https://port-1.example` } as PortSummary;
    expect(forwardedPortOf(APP, [port])?.previewUrl).toBe(`https://port-1.example`);
    expect(forwardedPortOf(APP, [{ ...port, forwarded: false }])).toBeUndefined();
    expect(forwardedPortOf({ ...APP, runner: `omen` }, [port])).toBeUndefined();
});
