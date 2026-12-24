import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LONG_OUTAGE_ATTEMPTS } from "@intentic/sandbox-contract/peer-dial";
import { grantWith } from "./device-testing.js";

// Decides which sandboxes may drive this device; upsertLink must merge, not overwrite (setup once dropped an existing
// link when connecting a second sandbox). agentHome reads HOME when config.ts loads, hence the dynamic import below.
let home: string;
let config: typeof import("./config.js");

const ONE = "https://one.example";
const TWO = "https://two.example";
const link = (sandboxUrl: string, token = "token") => ({ sandboxUrl, id: "laptop", token, scopes: grantWith() });
const urls = async (): Promise<string[]> => (await config.readLinks()).map((entry) => entry.sandboxUrl);

beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "intentic-machine-config-"));
    process.env["HOME"] = home;
    process.env["USERPROFILE"] = home;
    config = await import("./config.js");
});

beforeEach(async () => await rm(config.configPath, { force: true }));

afterAll(async () => {
    await rm(home, { recursive: true, force: true });
});

test("each sandbox's link is added, rotated, granted and dropped without touching another's", async () => {
    expect(await config.readLinks()).toEqual([]);
    await config.upsertLink(link(ONE));
    await config.upsertLink(link(TWO));
    await config.upsertLink(link(ONE, "rotated"));
    await config.rememberScopes(TWO, grantWith(["shell"]));
    // A push from a sandbox already disconnected is dropped, not added back.
    await config.rememberScopes("https://never-connected.example", grantWith(["shell"]));
    expect(await config.readLinks()).toEqual([
        { ...link(TWO), scopes: grantWith(["shell"]) },
        link(ONE, "rotated"),
    ]);
    // The tokens in it are credentials.
    expect((await stat(config.configPath)).mode & 0o077).toBe(0);

    expect((await config.removeLinks(TWO)).map((entry) => entry.sandboxUrl)).toEqual([TWO]);
    expect(await urls()).toEqual([ONE]);
});

// The difference every destructive reader downstream rests on. "No links" retires this machine's login entry and
// rebuilds this file from what was read, so a file that EXISTS and cannot be read as links must not be able to say it, and
// `rememberScopes`, which runs on every connect, would have written that emptiness back over a machine's pairings.
test.each(['{"links": [ this is not json', '{"link": {"sandboxUrl": "https://one.example"}}'])(
    "a config file that holds %s is a fault, not an empty machine, and only connecting a sandbox starts over, keeping it aside",
    async (bad) => {
        await config.upsertLink(link(ONE));
        await writeFile(config.configPath, bad);

        await expect(config.readLinks()).rejects.toThrow(SyntaxError);
        await expect(config.rememberScopes(ONE, grantWith())).rejects.toThrow(SyntaxError);
        await expect(config.removeLinks(ONE)).rejects.toThrow(SyntaxError);
        expect(await readFile(config.configPath, "utf8")).toBe(bad);

        await config.upsertLink(link(TWO));
        expect(await urls()).toEqual([TWO]);
        expect(await readFile(`${config.configPath}.corrupt`, "utf8")).toBe(bad);
    },
);

test("writes that arrive together all land, in the order they were asked for", async () => {
    const all = [ONE, TWO, "https://three.example"];
    await Promise.all(all.map(async (url) => await config.upsertLink(link(url))));
    expect((await urls()).toSorted()).toEqual(all.toSorted());
    await Promise.all(all.map(async (url) => await config.rememberScopes(url, grantWith(["shell"]))));
    expect((await config.readLinks()).map((entry) => entry.scopes.shell)).toEqual(["on", "on", "on"]);

    const adding = config.upsertLink(link("https://just-added.example"));
    const removing = config.removeLinks();
    await adding;
    expect(await removing).toHaveLength(4);
    expect(await config.readLinks()).toEqual([]);
});

test("a link stamp is the answer inside its window, and none once it is stale, half-written or missing", async () => {
    expect(await config.readLinkStates()).toBeUndefined();
    const states = { [ONE]: { state: "open" }, [TWO]: { state: "connecting", outage: { failures: 40, since: 1_700_000_000_000 } } } as const;
    await config.stampLinkStates(states);
    // The instant the writer recorded, read back from the stamp: the boundary is measured from that.
    const { at } = JSON.parse(await readFile(config.linkStatePath, "utf8")) as { at: number };
    expect(await config.readLinkStates(at + config.LINK_STAMP_STALE_MS)).toEqual(states);
    expect(await config.readLinkStates(at + config.LINK_STAMP_STALE_MS + 1)).toBeUndefined();

    await writeFile(config.linkStatePath, '{"at":1700000000000,"links":{"https://one.exa');
    expect(await config.readLinkStates()).toBeUndefined();
});

// (2026-11-17) Only the platform's word makes a link gone, since what this answers is deleted: a sibling sandbox down for
// hours (restarting, asleep, on a laptop that is shut) is still this machine's, however many dials it has failed.
test("a link counts as gone only once the platform has said its sandbox no longer exists, never for its failed dials", () => {
    const at = 1_700_000_000_000;
    expect(
        config.unreachableIn({
            "https://open.example": { state: "open" },
            "https://down.example": { state: "connecting", outage: { failures: LONG_OUTAGE_ATTEMPTS * 10, since: at } },
            // After a restart a gone link asks the edge instead of dialling, so it has no outage.
            "https://gone.example": { state: "connecting", goneSince: at + 5 },
            // Marked, and then it answered: the mark is about to be cleared.
            "https://back.example": { state: "open", goneSince: at },
        }),
    ).toEqual([{ url: "https://gone.example", since: at + 5 }]);
});

// A sandbox's setup hands one pairing to `sync setup`, which redeems it for both grants, and then to `device setup`, whose
// own redemption would find it spent.
test("the link a pairing made is found again by that pairing, for its own sandbox, until another replaces it", async () => {
    await config.addLink(ONE, { id: "laptop", token: "iht_first" }, "setup-pairing");
    expect(await config.linkMadeBy(ONE, "setup-pairing")).toMatchObject({ id: "laptop", token: "iht_first" });
    expect(await config.linkMadeBy(TWO, "setup-pairing")).toBeUndefined();
    await config.addLink(ONE, { id: "laptop", token: "iht_second" }, "connect-pairing");
    expect(await config.linkMadeBy(ONE, "setup-pairing")).toBeUndefined();
    // The pairing itself is not kept.
    expect(await readFile(config.configPath, "utf8")).not.toContain("connect-pairing");
});
