import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { LONG_OUTAGE_ATTEMPTS } from "@intentic/sandbox-contract/peer-dial";
import { grantWith } from "./device-testing.js";

// Decides which sandboxes may drive this device; upsertLink must merge, not overwrite (setup once dropped an existing
// link when connecting a second sandbox). agentHome reads HOME when config.ts loads, hence the dynamic import below.
let home: string;
let config: typeof import("./config.js");

const scopes = (shell: DeviceScopes["shell"]): DeviceScopes => grantWith([], { shell });

const link = (url: string, id: string, shell: DeviceScopes["shell"] = "off") => ({
    sandboxUrl: url,
    id,
    token: `token-for-${id}`,
    scopes: scopes(shell),
});

beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "intentic-machine-config-"));
    process.env["HOME"] = home;
    process.env["USERPROFILE"] = home;
    config = await import("./config.js");
});

afterAll(async () => {
    await rm(home, { recursive: true, force: true });
});

test("a device with nothing connected reads as an empty list, not as an error", async () => {
    expect(await config.readLinks()).toEqual([]);
});

test("connecting a second sandbox keeps the first", async () => {
    await config.upsertLink(link("https://one.example", "laptop"));
    const links = await config.upsertLink(link("https://two.example", "laptop"));
    expect(links.map((entry) => entry.sandboxUrl)).toEqual(["https://one.example", "https://two.example"]);
    expect(await config.readLinks()).toHaveLength(2);
});

test("re-running setup against a sandbox already connected rotates it in place rather than duplicating it", async () => {
    // Also covers what a token rotation, or a re-enrollment after a revoke, looks like from here.
    const links = await config.upsertLink({ ...link("https://one.example", "laptop"), token: "rotated" });
    expect(links.filter((entry) => entry.sandboxUrl === "https://one.example")).toHaveLength(1);
    expect(links.find((entry) => entry.sandboxUrl === "https://one.example")?.token).toBe("rotated");
});

test("scopes pushed by one sandbox do not touch another's", async () => {
    await config.rememberScopes("https://two.example", scopes("on"));
    const links = await config.readLinks();
    expect(links.find((entry) => entry.sandboxUrl === "https://two.example")?.scopes.shell).toBe("on");
    expect(links.find((entry) => entry.sandboxUrl === "https://one.example")?.scopes.shell).toBe("off");
});

test("scopes for a sandbox this device does not answer to are dropped, not written", async () => {
    await config.rememberScopes("https://never-connected.example", scopes("on"));
    expect((await config.readLinks()).map((entry) => entry.sandboxUrl)).toEqual(["https://two.example", "https://one.example"]);
});

test("disconnecting one sandbox leaves the others connected", async () => {
    const dropped = await config.removeLinks("https://two.example");
    expect(dropped.map((entry) => entry.sandboxUrl)).toEqual(["https://two.example"]);
    expect((await config.readLinks()).map((entry) => entry.sandboxUrl)).toEqual(["https://one.example"]);
});

test("disconnecting with no sandbox named drops every link", async () => {
    await config.upsertLink(link("https://three.example", "laptop"));
    const dropped = await config.removeLinks();
    expect(dropped).toHaveLength(2);
    expect(await config.readLinks()).toEqual([]);
});

test("the credential file is written so only this user can read it", async () => {
    await config.upsertLink(link("https://one.example", "laptop"));
    // The floor is @intentic/local-agent's; this only asserts the host agent actually goes through it.
    const { mode } = await import("node:fs/promises").then(async (fs) => await fs.stat(config.configPath));
    expect(mode & 0o077).toBe(0);
    // ...and that what landed matches the shape every reader expects.
    expect(JSON.parse(await readFile(config.configPath, "utf8"))).toEqual({
        links: [expect.objectContaining({ sandboxUrl: "https://one.example" })],
    });
});

// The difference every destructive reader downstream rests on. "No links" retires this machine's login entry and
// rebuilds this file from what was read, so a file that EXISTS and cannot be parsed must not be able to say it — and
// `rememberScopes`, which runs on every connect, would have written that emptiness back over a machine's pairings.
test("a config file that cannot be parsed is a fault, not an empty machine", async () => {
    await config.upsertLink(link("https://one.example", "laptop"));
    const held = await readFile(config.configPath, "utf8");
    await writeFile(config.configPath, '{"links": [ this is not json');

    await expect(config.readLinks()).rejects.toThrow(SyntaxError);
    // It rejects for the connection to log, and writing `{links: []}` here instead is the whole bug.
    await expect(config.rememberScopes("https://one.example", scopes("on"))).rejects.toThrow(SyntaxError);
    expect(await readFile(config.configPath, "utf8")).toBe('{"links": [ this is not json');

    await writeFile(config.configPath, held);
    expect((await config.readLinks()).map((entry) => entry.sandboxUrl)).toEqual(["https://one.example"]);
});

// Valid JSON of the wrong shape says nothing about which sandboxes are linked, so it may not say "none" either: that
// answer retires this machine's login entry, and every writer would persist it over whatever the file did hold.
test("a config file of another shape is a fault, not an empty machine", async () => {
    const held = await readFile(config.configPath, "utf8");
    await writeFile(config.configPath, '{"link": {"sandboxUrl": "https://one.example"}}');

    await expect(config.readLinks()).rejects.toThrow(`${config.configPath} has no "links" list`);
    await expect(config.removeLinks("https://one.example")).rejects.toThrow(SyntaxError);
    await expect(config.rememberScopes("https://one.example", scopes("on"))).rejects.toThrow(SyntaxError);
    expect(await readFile(config.configPath, "utf8")).toBe('{"link": {"sandboxUrl": "https://one.example"}}');

    await writeFile(config.configPath, held);
    expect((await config.readLinks()).map((entry) => entry.sandboxUrl)).toEqual(["https://one.example"]);
});

// A write, unlike a read, has to get past it somehow: `device setup` on a machine whose file went bad must work. The
// unparseable content is kept beside the new file rather than overwritten, which is what makes starting over safe.
test("a writer sets unparseable content aside instead of building on it", async () => {
    await writeFile(config.configPath, "}{");
    await config.upsertLink(link("https://five.example", "laptop"));

    expect((await config.readLinks()).map((entry) => entry.sandboxUrl)).toEqual(["https://five.example"]);
    expect(await readFile(`${config.configPath}.corrupt`, "utf8")).toBe("}{");
    await config.removeLinks();
});

test("concurrent enrollments preserve every link", async () => {
    const urls = ["https://concurrent-one.example", "https://concurrent-two.example", "https://concurrent-three.example"];
    try {
        await Promise.all(urls.map(async (url) => await config.upsertLink(link(url, "laptop"))));
        expect((await config.readLinks()).map((entry) => entry.sandboxUrl).sort()).toEqual(urls.toSorted());
    } finally {
        await config.removeLinks();
    }
});

test("concurrent scope pushes preserve each sandbox's grant", async () => {
    const urls = ["https://grant-one.example", "https://grant-two.example", "https://grant-three.example"];
    try {
        for (const url of urls) {
            await config.upsertLink(link(url, "laptop"));
        }
        await Promise.all(urls.map(async (url) => await config.rememberScopes(url, scopes("on"))));
        expect((await config.readLinks()).map((entry) => entry.scopes.shell)).toEqual(["on", "on", "on"]);
    } finally {
        await config.removeLinks();
    }
});

test("disconnecting all links includes an enrollment queued just before it", async () => {
    const adding = config.upsertLink(link("https://just-added.example", "laptop"));
    const removing = config.removeLinks();
    await adding;
    expect((await removing).map((entry) => entry.sandboxUrl)).toEqual(["https://just-added.example"]);
    expect(await config.readLinks()).toEqual([]);
});

/* A link stamp is valid only inside its freshness window; an expired stamp cannot report a live link. */
test("a machine whose agent never stamped its links has no answer, rather than a wrong one", async () => {
    // Runs before anything below writes a stamp: this is an agent too old to have the code, seen from here.
    expect(await config.readLinkStates()).toBeUndefined();
});

test("a stamp inside its window is the answer; past it, the agent that wrote it is presumed gone", async () => {
    // A healthy link carries no outage; one that is down carries how long it has been, which is the only thing that
    // tells "restarting" from "gone" for a reader that is not the agent holding the socket.
    const states = {
        "https://one.example": { state: "open" },
        "https://two.example": { state: "connecting", outage: { failures: 40, since: 1_700_000_000_000 } },
    } as const;
    await config.stampLinkStates(states);
    // The instant the writer recorded, read back from the stamp rather than sampled beside it: the boundary is
    // measured from that, and a millisecond spent writing the file would otherwise land a case on the wrong side.
    const { at } = JSON.parse(await readFile(config.linkStatePath, "utf8")) as { at: number };

    expect(await config.readLinkStates(at)).toEqual(states);
    expect(await config.readLinkStates(at + config.LINK_STAMP_STALE_MS)).toEqual(states);
    expect(await config.readLinkStates(at + config.LINK_STAMP_STALE_MS + 1)).toBeUndefined();
});

// The count on the capability card and the set the drop deletes are the same function, so a link can never be shown as
// gone and then survive the button that says it is.
// (2026-11-17) Only the platform's word makes a link gone: a sibling sandbox down for hours (restarting, asleep, on a
// laptop that is shut) is still this machine's, however many dials it has failed.
test("a link counts as gone only once the platform has said its sandbox no longer exists, never for its failed dials", () => {
    const at = 1_700_000_000_000;
    const states = {
        "https://open.example": { state: "open" },
        // Down for hours, past the dial loop's long-outage rung many times over: a sandbox that is down, not gone.
        "https://down.example": { state: "connecting", outage: { failures: LONG_OUTAGE_ATTEMPTS * 10, since: at } },
        // Marked gone by the edge's final verdict; after a restart it asks the edge instead of dialling, so no outage.
        "https://gone.example": { state: "connecting", goneSince: at + 5 },
        // Marked, and then it answered: the mark is about to be cleared, and an open socket is never gone.
        "https://back.example": { state: "open", goneSince: at },
    } as const;

    expect(config.unreachableIn(states)).toEqual([{ url: "https://gone.example", since: at + 5 }]);
    expect(config.unreachableIn({})).toEqual([]);
});

test("a stamp caught half-written reads as no answer, since the next one is seconds away", async () => {
    await writeFile(config.linkStatePath, '{"at":1700000000000,"links":{"https://one.exa');

    expect(await config.readLinkStates()).toBeUndefined();
});

// A sandbox's setup hands one pairing to `sync setup`, which redeems it for both grants, and then to `device setup`, whose
// own redemption would find it spent.
test("the link a pairing made is found again by that pairing, for its own sandbox, until another replaces it", async () => {
    const url = "https://paired.example";
    await config.addLink(url, { id: "laptop", token: "iht_first" }, "setup-pairing");
    expect(await config.linkMadeBy(url, "setup-pairing")).toMatchObject({ id: "laptop", token: "iht_first" });
    expect(await config.linkMadeBy("https://other.example", "setup-pairing")).toBeUndefined();
    await config.addLink(url, { id: "laptop", token: "iht_second" }, "connect-pairing");
    expect(await config.linkMadeBy(url, "setup-pairing")).toBeUndefined();
    // The pairing itself is not kept.
    expect(await readFile(config.configPath, "utf8")).not.toContain("connect-pairing");
});
