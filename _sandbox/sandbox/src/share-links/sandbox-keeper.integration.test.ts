import { existsSync } from "node:fs";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHARE_VIEWER_PATHS, shareViewerPath } from "@intentic/api-contract/ingress";
import { shareHostApp } from "@intentic/api-contract/share-host";
import type { ShareLinkCreate } from "@intentic/sandbox-contract/schemas/share-link";
import { unstubbed } from "@intentic/testing";
import { privacySliceFake } from "../privacy/privacy-slice.testing.js";
import { sandboxKeeper } from "./sandbox-keeper.js";
import { createShareLinksService } from "./share-links-service.js";
import { type SnapshotDeps, takeSnapshot } from "./share-links-snapshot.js";
import { fakePlatform, memoryShareLinkStore, openHere } from "./share-links.testing.js";

// A link this sandbox keeps itself, from being made to being opened over the routes its visitors reach: the same
// ciphertext, password, date and counts as on the platform, and a refusal of what only the platform can do.

const HERE = "https://public-abc-0123456789ab.sbx.example";
const DAY = 24 * 60 * 60 * 1000;

const setup = async (origin: string | undefined) => {
    const root = await mkdtemp(join(tmpdir(), "sandbox-keeper-"));
    const historyRoot = await mkdtemp(join(tmpdir(), "sandbox-keeper-history-"));
    await writeFile(join(root, "a.txt"), "as shared");
    const clock = { now: 1_000_000 };
    const now = () => clock.now;
    const platform = fakePlatform();
    platform.isRegistered = false;
    const store = memoryShareLinkStore();
    const deps: SnapshotDeps = {
        workspaceRoot: root,
        agents: unstubbed<SnapshotDeps["agents"]>("agents", { entry: () => undefined }),
        transcripts: unstubbed<SnapshotDeps["transcripts"]>("transcripts", {}),
        privacyShield: privacySliceFake({ policy: { mode: "off" } }).privacyShield,
    };
    // The daemon as it stands after a start: the links and the copies are what the disk holds.
    const start = (at: string | undefined) => {
        const keeper = sandboxKeeper({ historyRoot, origin: at, now });
        const links = createShareLinksService({ store, keepers: { platform, sandbox: keeper }, snapshot: (source, title, taken) => takeSnapshot(deps, source, title, taken), now });
        return { keeper, links };
    };
    const blobs = async () => (await readdir(join(historyRoot, "share-copies"), { recursive: true }).catch(() => [])).toSorted();
    return { root, historyRoot, clock, platform, store, start, blobs, ...start(origin) };
};

const share = (extra: Partial<ShareLinkCreate> = {}): ShareLinkCreate => ({ source: { kind: "file", path: "a.txt" }, title: "Report", access: { kind: "link" }, expiry: "never", notify: false, ...extra });
const shown = (opened: Awaited<ReturnType<typeof openHere>>): string => (typeof opened === "string" ? opened : Buffer.from(opened.files.get("a.txt") ?? []).toString("utf8"));

test("with no platform a link is kept here, sealed, and opens at the sandbox's own address with nothing but itself", async () => {
    const { links, keeper, historyRoot } = await setup(HERE);
    expect(await links.list()).toMatchObject({ available: false, unavailable: "no-platform", keepsHere: true, links: [] });
    const link = await links.create(share());
    expect(link).toMatchObject({ keptBy: "sandbox", state: "live", views: 0 });
    expect(link.url.startsWith(`${HERE}/s/${link.id}#`)).toBe(true);
    expect(shown(await openHere(keeper, link.url))).toBe("as shared");
    // Ciphertext and no key, in what the history volume holds.
    const kept = await Bun.file(join(historyRoot, "share-copies.json")).text();
    expect(kept).not.toContain(new URL(link.url).hash.slice(1));
    expect(await Bun.file(join(historyRoot, "share-copies", link.id, "f1-0")).text()).not.toContain("as shared");
});

test("a platform keeps what nobody asked to have kept here, and a sandbox with no address keeps nothing", async () => {
    const { platform, links } = await setup(HERE);
    platform.isRegistered = true;
    expect((await links.create(share())).keptBy).toBeUndefined();
    expect((await links.create(share({ keptBy: "sandbox" }))).keptBy).toBe("sandbox");
    expect((await links.list()).links).toHaveLength(2);
    platform.mode = "unreachable";
    // A platform that is only down is not one that is missing: the link is not quietly made somewhere else.
    await expect(links.create(share())).rejects.toThrow("could not be reached");
    const nowhere = await setup(undefined);
    expect((await nowhere.links.list()).keepsHere).toBe(false);
    await expect(nowhere.links.create(share())).rejects.toThrow("not registered with a platform");
    await expect(nowhere.links.create(share({ keptBy: "sandbox" }))).rejects.toThrow("no public address");
});

test("a password is asked for here too, tried so many times and no more, and changing it ends what the old one opened", async () => {
    const { links, keeper, clock } = await setup(HERE);
    const link = await links.create(share({ access: { kind: "password", password: "hunter22" } }));
    expect(shown(await openHere(keeper, link.url, "hunter22"))).toBe("as shared");
    expect(await openHere(keeper, link.url, "wrong")).toBe("wrong-password");
    const app = shareHostApp(keeper.visitors);
    expect((await app.request(shareViewerPath(SHARE_VIEWER_PATHS.blob, { id: link.id, blobId: "manifest-1" }))).status).toBe(401);
    await links.settings({ id: link.id, access: { kind: "password", password: "correct horse" } });
    expect(await openHere(keeper, link.url, "hunter22")).toBe("wrong-password");
    expect(shown(await openHere(keeper, link.url, "correct horse"))).toBe("as shared");
    for (let tries = 4; tries < 10; tries += 1) {
        expect(await openHere(keeper, link.url, "wrong")).toBe("wrong-password");
    }
    expect(await openHere(keeper, link.url, "correct horse")).toBe("too-many-attempts");
    clock.now += DAY;
    expect(shown(await openHere(keeper, link.url, "correct horse"))).toBe("as shared");
});

test("an expiry closes the link and deletes its copy; stopping it says so to whoever still has the address", async () => {
    const { links, keeper, clock, blobs } = await setup(HERE);
    const dated = await links.create(share({ expiry: "7d" }));
    clock.now += 1000;
    const stopped = await links.create(share());
    clock.now += 8 * DAY;
    expect(await openHere(keeper, dated.url)).toBe("expired");
    expect((await links.list()).links.map((link) => link.state)).toEqual(["live", "expired"]);
    expect(await blobs()).toEqual([stopped.id, join(stopped.id, "f1-0"), join(stopped.id, "manifest-1")]);
    await links.remove(stopped.id);
    expect(await openHere(keeper, stopped.url)).toBe("removed");
    expect(await blobs()).toEqual([]);
    await links.remove(dated.id);
    expect((await links.list()).links).toEqual([]);
});

test("an open is counted once a visitor an hour, and outlives a restart", async () => {
    const { links, keeper, clock, start } = await setup(HERE);
    const link = await links.create(share());
    const ana = { "cf-connecting-ip": "203.0.113.7" };
    await openHere(keeper, link.url, undefined, ana);
    await openHere(keeper, link.url, undefined, ana);
    await openHere(keeper, link.url, undefined, { "cf-connecting-ip": "203.0.113.8" });
    clock.now += 2 * 60 * 60 * 1000;
    await openHere(keeper, link.url, undefined, ana);
    const restarted = start(HERE);
    expect((await restarted.links.list()).links[0]).toMatchObject({ views: 3, lastViewedAt: clock.now });
    expect(shown(await openHere(restarted.keeper, link.url))).toBe("as shared");
});

test("an update replaces the copy behind the same address and leaves none of the old one", async () => {
    const { root, links, keeper, blobs } = await setup(HERE);
    const link = await links.create(share());
    await writeFile(join(root, "a.txt"), "edited since");
    expect(shown(await openHere(keeper, link.url))).toBe("as shared");
    expect((await links.update(link.id)).url).toBe(link.url);
    expect(shown(await openHere(keeper, link.url))).toBe("edited since");
    expect(await blobs()).toEqual([link.id, join(link.id, "f2-0"), join(link.id, "manifest-2")]);
});

test("what only the platform can do is refused in words, when it is made and later", async () => {
    const { links, platform } = await setup(HERE);
    const invite = { kind: "invite" as const, emails: ["bo@example.com"] };
    await expect(links.create(share({ access: invite }))).rejects.toThrow("cannot be kept to invited people");
    await expect(links.create(share({ notify: true }))).rejects.toThrow("cannot email you");
    const link = await links.create(share());
    await expect(links.settings({ id: link.id, access: invite })).rejects.toThrow("cannot be kept to invited people");
    await expect(links.settings({ id: link.id, notify: true })).rejects.toThrow("cannot email you");
    expect((await links.list()).links.map((entry) => entry.access.kind)).toEqual(["link"]);
    expect(platform.shares.size).toBe(0);
});

test("a link is listed at the address the sandbox has now, and where it was while it has none", async () => {
    const { links, start } = await setup(HERE);
    const link = await links.create(share());
    const secret = new URL(link.url).hash;
    const moved = start("https://public-abc-0123456789ab.other.example");
    expect((await moved.links.list()).links[0]?.url).toBe(`https://public-abc-0123456789ab.other.example/s/${link.id}${secret}`);
    expect((await start(undefined).links.list()).links[0]?.url).toBe(`https://public-abc-0123456789ab.other.example/s/${link.id}${secret}`);
});

test("a blob of a version not yet the link's, and any other name, is not handed out", async () => {
    const { links, keeper, historyRoot } = await setup(HERE);
    const link = await links.create(share());
    await writeFile(join(historyRoot, "share-copies", link.id, "f2-0"), "half an update");
    expect(existsSync(join(historyRoot, "share-copies.json"))).toBe(true);
    const app = shareHostApp(keeper.visitors);
    const ask = async (blobId: string) => (await app.request(shareViewerPath(SHARE_VIEWER_PATHS.blob, { id: link.id, blobId }))).status;
    expect([await ask("f1-0"), await ask("f2-0"), await ask("../../share-copies.json"), await ask("nothing")]).toEqual([200, 404, 404, 404]);
});
