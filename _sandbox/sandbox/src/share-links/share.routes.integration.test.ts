import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SharePayloadSchema, type TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { OcrLine } from "@intentic/ocr/paddle-ocr";
import { call } from "@orpc/server";
import { unstubbed } from "@intentic/testing";
import sharp from "sharp";
import type { OrpcContext } from "../app-env.js";
import { pesel } from "@intentic/privacy-detect/testing";
import { privacySliceFake } from "../privacy/privacy-slice.testing.js";
import type { LocalReaders } from "../privacy/readers.js";
import { sandboxKeeper } from "./sandbox-keeper.js";
import { createShareLinksService } from "./share-links-service.js";
import { type SnapshotDeps, takeSnapshot } from "./share-links-snapshot.js";
import { fakePlatform, memoryShareLinkStore, openHere, type Opened } from "./share-links.testing.js";
import { createShareRoutes, type ShareRoutesDeps } from "./share.routes.js";

// `share.*` as editors from before 1.470.0 call it, each call a shared link this sandbox keeps: what they are answered,
// what the link then opens, and who may ask.

const context: OrpcContext = { headers: new Headers(), method: "POST", url: "/share/create" };
const agent = { identity: { startedBy: undefined, areas: undefined, home: undefined, fresh: undefined }, social: { owner: undefined }, seal: undefined };
const VALUE = pesel(1985, 3, 14);
const WIDTH = 200;
const GREY = 128;

// One line, "PESEL <number>", across the middle of a grey picture, as the reader reports it.
const line = (text: string): OcrLine => {
    const chars = [...text];
    return {
        text,
        score: 0.99,
        corners: [
            { x: 0, y: 10 },
            { x: WIDTH, y: 10 },
            { x: WIDTH, y: 30 },
            { x: 0, y: 30 },
        ],
        chars: chars.map((char, index) => ({ char, from: index / chars.length, to: (index + 1) / chars.length })),
        column: 1 / chars.length,
        vertical: false,
    };
};

// The routes over a workspace on disk, one conversation (`c1`) and a keeper on disk, with no platform.
const routesOver = async (rows: TranscriptRow[], { entry = agent as object, readers = undefined as LocalReaders | undefined } = {}) => {
    const root = await mkdtemp(join(tmpdir(), "share-routes-"));
    const services: ShareRoutesDeps & SnapshotDeps = {
        // SAFETY: the routes read a conversation's provenance alone (conversation-reader.ts provenanceOf).
        agents: unstubbed<ShareRoutesDeps["agents"]>("agents", { entry: (id) => (id === "c1" ? (entry as never) : undefined) }),
        transcripts: unstubbed<ShareRoutesDeps["transcripts"]>("transcripts", { read: async () => rows }),
        privacyShield: privacySliceFake(readers === undefined ? { policy: { mode: "off" } } : { policy: { mode: "on" }, readers }).privacyShield,
        workspaceRoot: root,
    };
    const platform = fakePlatform();
    platform.isRegistered = false;
    const keeper = sandboxKeeper({ historyRoot: await mkdtemp(join(tmpdir(), "share-routes-history-")), origin: "https://public-abc-0123456789ab.sbx.example" });
    const links = createShareLinksService({
        store: memoryShareLinkStore(),
        keepers: { platform, sandbox: keeper },
        snapshot: (source, title, now) => takeSnapshot(services, source, title, now),
    });
    const opened = async (url: string | undefined): Promise<Opened> => {
        const answer = await openHere(keeper, url ?? "");
        if (typeof answer === "string") {
            throw new Error(`the link did not open: ${answer}`);
        }
        return answer;
    };
    return { root, links, opened, routes: createShareRoutes(services, links) };
};
const conversationOf = ({ files }: Opened): string => Buffer.from(files.get("conversation.json") ?? []).toString("utf8");

// Shared while the privacy shield is on: the copy goes to whoever holds the link, so nothing of the personal data may
// reach it, the pictures and their file names included.
test("a share made while the shield is on carries no personal data, in its pictures or their names", async () => {
    const scan = await sharp({ create: { width: WIDTH, height: 40, channels: 3, background: { r: GREY, g: GREY, b: GREY } } })
        .png()
        .toBuffer();
    const readers: LocalReaders = {
        ocr: async () => true,
        readImage: async (data) => (data.equals(scan) ? { width: WIDTH, height: 40, lines: [line(`PESEL ${VALUE}`)] } : undefined),
        readPdf: async () => undefined,
        drawPdf: async () => undefined,
        readDocument: async () => undefined,
    };
    const rows: TranscriptRow[] = [
        { role: "user", text: `here is the scan for PESEL ${VALUE}`, attachments: [`clients/scan-${VALUE}.png`] },
        {
            role: "assistant",
            text: "Read it.",
            tools: [
                {
                    id: "t1",
                    name: "Read",
                    category: "read",
                    status: "completed",
                    locations: [{ path: `clients/scan-${VALUE}.png` }],
                    content: [{ type: "image", path: "clients/unreadable.png" }],
                },
            ],
        },
    ];
    const { root, routes, opened } = await routesOver(rows, { readers });
    await mkdir(join(root, "clients"), { recursive: true });
    await writeFile(join(root, "clients", `scan-${VALUE}.png`), scan);
    await writeFile(join(root, "clients", "unreadable.png"), "NOT-AN-IMAGE");

    const share = await call(routes.create, { conversationId: "c1", title: "Scan", detail: "everything" }, { context });

    const copy = await opened(share.url);
    // The readable scan, painted; the one the reader could not read is not in the copy at all.
    expect([...copy.files.keys()]).toEqual(["conversation.json", "files/1.png"]);
    expect(conversationOf(copy)).not.toContain(VALUE);
    const { data, info } = await sharp(Buffer.from(copy.files.get("files/1.png") ?? []))
        .raw()
        .toBuffer({ resolveWithObject: true });
    // The label as it was; where the number was, white.
    expect(data[(20 * info.width + 10) * info.channels]).toBe(GREY);
    expect(data[(11 * info.width + 150) * info.channels]).toBe(255);
});

// THE PART OF A CONVERSATION THE DIALOG PICKED. The list it picks from names each turn, and a link made from some of
// them carries those alone, and keeps them for Update.
describe("a share of some turns", () => {
    const rows: TranscriptRow[] = [
        { role: "user", text: "first question", rowId: "u1", sentAt: 1000 },
        { role: "assistant", text: "first answer", rowId: "a1" },
        { role: "user", text: "second question", rowId: "u2", sentAt: 2000 },
        { role: "assistant", text: "second answer", rowId: "a2" },
    ];

    test("lists the turns to pick from, each by the row it opens with", async () => {
        const { routes } = await routesOver(rows);
        const answer = await call(routes.turns, { id: "c1" }, { context });
        expect(answer.turns.map((turn) => [turn.id, turn.text])).toEqual([
            ["u1", "first question"],
            ["u2", "second question"],
        ]);
    });

    test("refuses a conversation it does not know", async () => {
        const { routes } = await routesOver(rows);
        await expect(call(routes.turns, { id: "nope" }, { context })).rejects.toThrow("unknown conversation");
        await expect(call(routes.create, { conversationId: "nope", title: "x", detail: "messages" }, { context })).rejects.toThrow("unknown conversation");
    });

    test("shares the picked turns alone, keeps them for Update, and is listed as the link it is", async () => {
        const { routes, links, opened } = await routesOver(rows);
        const share = await call(routes.create, { conversationId: "c1", title: "Second", detail: "messages", turns: ["u2"] }, { context });
        const said = async () => SharePayloadSchema.parse(JSON.parse(conversationOf(await opened(share.url)))).messages.map((message) => message.text);
        expect(await said()).toEqual(["second question", "second answer"]);
        expect(share).toMatchObject({ conversationId: "c1", title: "Second", detail: "messages", messages: 2, turns: ["u2"] });
        expect((await links.list()).links).toMatchObject([{ id: share.id, keptBy: "sandbox", access: { kind: "link" }, expiresAt: null, url: share.url }]);
        rows.push({ role: "assistant", text: "and more", rowId: "a3" });
        expect(await call(routes.update, { id: share.id }, { context })).toMatchObject({ id: share.id, url: share.url, messages: 3, turns: ["u2"] });
        expect(await said()).toEqual(["second question", "second answer", "and more"]);
        expect((await call(routes.list, undefined, { context })).shares).toMatchObject([{ id: share.id, messages: 3 }]);
        await call(routes.remove, { id: share.id }, { context });
        expect((await links.list()).links).toEqual([]);
    });

    test("does not list what it cannot say in an older editor's words: a file, or a link the platform keeps", async () => {
        const { root, routes, links } = await routesOver(rows);
        await writeFile(join(root, "a.txt"), "a");
        await links.create({ source: { kind: "file", path: "a.txt" }, title: "A", access: { kind: "link" }, expiry: "never", notify: false });
        expect((await call(routes.list, undefined, { context })).shares).toEqual([]);
    });
});

// A PRIVATE CONVERSATION IS PUBLISHED BY ITS READERS ALONE. Until 2026-12-23 only the lists checked who was asking, so
// anyone with Full access could put a conversation they may not read on the open internet.
describe("a private conversation", () => {
    const rows: TranscriptRow[] = [{ role: "user", text: "the private words", rowId: "u1", sentAt: 1000 }];
    const sealed = { ...agent, seal: { since: 1, readers: [{ email: "anna@example.com" }] } };
    const as = (email: string, tier: "owner" | "maintainer"): OrpcContext => ({ ...context, identity: { email, tier } as NonNullable<OrpcContext["identity"]> });
    const reader = { context: as("anna@example.com", "maintainer") };
    const world = async () => {
        const over = await routesOver(rows, { entry: sealed });
        return { ...over, share: await call(over.routes.create, { conversationId: "c1", title: "Secret", detail: "messages" }, reader) };
    };

    for (const tier of ["owner", "maintainer"] as const) {
        test(`is not published, refreshed or withdrawn by ${tier === "owner" ? "the owner" : "a maintainer"} who may not read it`, async () => {
            const { routes, links, opened, share } = await world();
            const stranger = { context: as("sam@example.com", tier) };
            await expect(call(routes.create, { conversationId: "c1", title: "Mine now", detail: "messages" }, stranger)).rejects.toThrow("unknown conversation");
            await expect(call(routes.update, { id: share.id }, stranger)).rejects.toThrow("unknown share");
            await expect(call(routes.remove, { id: share.id }, stranger)).rejects.toThrow("unknown share");
            expect((await call(routes.list, undefined, stranger)).shares).toEqual([]);
            expect((await links.list()).links).toMatchObject([{ id: share.id, state: "live" }]);
            expect(conversationOf(await opened(share.url))).toContain("the private words");
        });
    }

    test("is published, listed and withdrawn by its reader", async () => {
        const { routes, links, share } = await world();
        expect((await call(routes.list, undefined, reader)).shares.map((entry) => entry.id)).toEqual([share.id]);
        await call(routes.remove, { id: share.id }, reader);
        expect((await links.list()).links).toEqual([]);
    });
});
