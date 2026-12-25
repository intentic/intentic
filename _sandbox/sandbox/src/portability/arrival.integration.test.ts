import { randomBytes } from "node:crypto";
import { readdir } from "node:fs/promises";
import { Readable } from "node:stream";
import { createGzip } from "node:zlib";
import { pack } from "tar-stream";
import { webStream } from "@intentic/base/web-stream";
import { waitFor } from "@intentic/testing/bun";
import { beginTurn } from "../conversations/actor/conversation-actors.testing.js";
import { createArrivals } from "./arrival.js";
import { arrivalsDir } from "./bundle-arrival.js";
import { BUNDLE_LIMIT, bundleOf, fill, makeRoots, PACKED_AT, removeRoots, volumeServices } from "./portability.testing.js";
import { packBundle } from "./bundle.js";

// One picker for every format (definition, bundle, foreign home), tested with real artifacts from the real
// packers/exporters, not hand-written headers — sniffing that only works on fixtures is the risk.

afterEach(removeRoots);

const streamOf = (text: string): ReadableStream<Uint8Array> => new Blob([text]).stream();

// Real bundle from the real packer, so the sniff meets what production actually emits.
const realBundle = async (): Promise<ReadableStream<Uint8Array>> => {
    const source = await makeRoots();
    await fill(source.work, { "notes.md": "# hello\n" });
    return bundleOf(source, false);
};

// Packed foreign home, built the way the card's own instructions tell people to.
const hermesHome = (): ReadableStream<Uint8Array> => {
    const packer = pack();
    packer.entry({ name: ".hermes/config.yaml", type: "file" }, "mcp_servers:\n  linear:\n    url: https://mcp.linear.app/sse\n");
    packer.entry({ name: ".hermes/SOUL.md", type: "file" }, "Be warm.");
    packer.finalize();
    return webStream<Uint8Array>(Readable.toWeb(packer.pipe(createGzip())));
};

const DEFINITION = ["schemaVersion = 1", 'name = "somewhere-else"', "", "[settings]", "workspaceMap = true", ""].join("\n");

test("one picker reads all three formats, and says which it found", async () => {
    const arrivals = createArrivals(volumeServices(await makeRoots()));

    // Not gzip means a document; its name rides through to the checklist's badge.
    const definition = await arrivals.plan(streamOf(DEFINITION), BUNDLE_LIMIT);
    expect(definition.source).toBe("definition");
    expect(definition.name).toBe("somewhere-else");
    // A definition carries secret names, never values, so there's no second consent to ask for.
    expect(definition.carriesSecrets).toBe(false);

    // Gzip whose first tar entry is the manifest means a bundle, with a row per thing inside.
    const bundle = await arrivals.plan(await realBundle(), BUNDLE_LIMIT);
    expect(bundle.source).toBe("bundle");
    expect(bundle.items.map((item) => item.id)).toContain("bundle:files");

    // Gzip that's any other tar means a foreign home, recognized by its anchor file.
    const hermes = await arrivals.plan(hermesHome(), BUNDLE_LIMIT);
    expect(hermes.source).toBe("hermes");
    expect(hermes.items.some((item) => item.group === "memory")).toBe(true);
});

test("one file is held at a time: a later read retires the earlier and its spool, even while both are still being read", async () => {
    const target = await makeRoots();
    const arrivals = createArrivals(volumeServices(target));
    const bundle = await arrivals.plan(await realBundle(), BUNDLE_LIMIT);
    // The first of the two is still uploading its tail when the second has been read whole. Past the sniffed head, so
    // the reading itself is under way.
    const source = await makeRoots();
    await fill(source.work, { "noise.bin": randomBytes(200_000).toString("base64") });
    const whole = Buffer.from(await new Response(bundleOf(source, false)).arrayBuffer());
    const rest = Promise.withResolvers<void>();
    const reading = Promise.withResolvers<void>();
    const slow = arrivals.plan(
        new ReadableStream<Uint8Array>({
            start: async (controller) => {
                controller.enqueue(new Uint8Array(whole.subarray(0, 100_000)));
                reading.resolve();
                await rest.promise;
                controller.enqueue(new Uint8Array(whole.subarray(100_000)));
                controller.close();
            },
        }),
        BUNDLE_LIMIT,
    );
    await reading.promise;
    await waitFor(async () => expect(await readdir(arrivalsDir(target.history))).toHaveLength(1));
    await arrivals.plan(await realBundle(), BUNDLE_LIMIT);
    rest.resolve();
    await slow;
    expect(await readdir(arrivalsDir(target.history))).toHaveLength(1);
    // Stale rather than a bad file: the card's answer differs, "read it again" vs "that is not a bundle".
    await expect(arrivals.apply({ token: bundle.token, items: [], includeSecrets: false })).rejects.toThrow(/no held arrival/);

    // Abandoning says whether there was one to drop.
    expect(await arrivals.abandon()).toBe(true);
    expect(await arrivals.abandon()).toBe(false);
    expect(await readdir(arrivalsDir(target.history))).toEqual([]);
});

// The registry takes in what the database adopted, so a moved conversation needs no restart to be on the board.
test("a bundle's conversations are on the target's board the moment it lands", async () => {
    const from = volumeServices(await makeRoots());
    await beginTurn(from.conversations, { conversationId: "moved-1", isolated: false, prompt: "carry me over", profile: {} }, 1_000);
    await from.conversations.send("moved-1", { kind: "settle" }, 2_000).settled;
    const to = volumeServices(await makeRoots());
    const arrivals = createArrivals(to);

    const plan = await arrivals.plan(packBundle(from, { secrets: false, now: PACKED_AT }), BUNDLE_LIMIT);
    await arrivals.apply({ token: plan.token, items: plan.items.map((item) => item.id), includeSecrets: false });

    expect(to.agents.entry("moved-1")).toEqual(from.agents.entry("moved-1"));
    expect(to.agents.list().map((summary) => summary.id)).toEqual(["moved-1"]);
});
