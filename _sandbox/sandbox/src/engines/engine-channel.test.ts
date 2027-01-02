import type { EngineChannel, EngineId } from "@intentic/sandbox-contract/schemas/engines";
import { stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { onRuntimeChange } from "../seams/runtime-feed.js";
import { blessedList, blessedListReadAt, forgetUpstream, lowestSatisfying, recordedSha256, targetVersion } from "./engine-channel.js";
import { engineDescriptor, grokArch, releaseArch } from "./engine-descriptors.js";
import type { EngineState } from "./engine-store.js";

// Channel selection against stubbed answers, not real npm; an unreachable list or registry must leave a sandbox running
// its current version.

const CLEAN: EngineState = { quarantined: [] };
const HERE = "a".repeat(64);

// Each ask is answered in turn, the last answer again for every ask after; an Error is a server that cannot be reached.
const upstream = (...answers: readonly (object | Response | Error)[]) => {
    const fetchMock = jest.fn(async (_url: string, _init?: RequestInit): Promise<Response> => {
        const answer = answers[Math.min(fetchMock.mock.calls.length, answers.length) - 1];
        if (answer instanceof Error || answer === undefined) {
            throw answer ?? new Error("nothing is served here");
        }
        return answer instanceof Response ? answer.clone() : Response.json(answer);
    });
    stubGlobal("fetch", fetchMock);
    return fetchMock;
};
const npm = (...versions: readonly string[]) => ({ "dist-tags": { latest: versions.at(-1) }, versions: Object.fromEntries(versions.map((version) => [version, {}])) });

beforeEach(() => {
    forgetUpstream();
    process.env["INTENTIC_ENGINES_LIST_URL"] = "https://example.test/engines.json";
});

afterEach(() => {
    unstubAllGlobals();
    delete process.env["INTENTIC_ENGINES_LIST_URL"];
    forgetUpstream();
});

const LIST = {
    engines: {
        claude: { blessed: "0.3.257" },
        // Released daemons drive OpenCode 1 and read the first key; this build reads the second, so neither ever sees the
        // other's version.
        opencode: { blessed: "1.18.35" },
        "opencode-v2": { blessed: "2.0.26" },
        // The same split where the management API changed inside one major.
        translator: { blessed: "8.1.41" },
        "translator-v8-api": { blessed: "8.2.0" },
    },
};

test.each<[string, EngineId, EngineChannel, object, string | undefined]>([
    ["the image channel asks for nothing", "claude", { kind: "image" }, LIST, undefined],
    ["a pin is the answer", "claude", { kind: "pinned", version: "0.3.240" }, LIST, "0.3.240"],
    ["a pin to a major this daemon cannot drive offers nothing", "opencode", { kind: "pinned", version: "1.18.35" }, LIST, undefined],
    ["the blessed channel takes what the list names", "claude", { kind: "blessed" }, LIST, "0.3.257"],
    ["an engine whose major moved reads its own key", "opencode", { kind: "blessed" }, LIST, "2.0.26"],
    ["an engine whose API moved reads its own key", "translator", { kind: "blessed" }, LIST, "8.2.0"],
    ["npm's newest", "claude", { kind: "latest" }, npm("0.3.251", "0.3.260"), "0.3.260"],
    [
        "GitHub's newest that is neither a draft nor a prerelease",
        "translator",
        { kind: "latest" },
        [{ tag_name: "v8.2.0", prerelease: true }, { tag_name: "v8.1.9", draft: true }, { tag_name: "v8.1.3" }, { tag_name: "v8.1.2" }],
        "8.1.3",
    ],
    ["a vendor channel's one line", "grok-build", { kind: "latest" }, new Response("1.0.116\n"), "1.0.116"],
    ["a vendor channel answering a page is no version", "grok-build", { kind: "latest" }, new Response("<html>"), undefined],
    ["Meta's channel", "muse", { kind: "latest" }, { version: "0.9.1" }, "0.9.1"],
    ["a registry answering an unknown shape is no version", "claude", { kind: "latest" }, { versions: "none" }, undefined],
])("%s", async (_name, id, channel, answer, expected) => {
    upstream(answer);
    expect(await targetVersion(id, channel, CLEAN)).toBe(expected);
});

test("a version already refused here is not offered again", async () => {
    upstream(LIST);
    const refused: EngineState = { quarantined: [{ version: "0.3.257", reason: "would not launch", at: "2026-09-01T00:00:00.000Z" }] };
    expect(await targetVersion("claude", { kind: "blessed" }, refused)).toBeUndefined();
});

// An unreachable answer is not remembered as nothing on offer; one that landed serves the card, every tab and each step.
test("an unreachable registry is asked again on the next read, and one answer then serves the rest", async () => {
    const asked = upstream(new Error("offline"), npm("0.3.260"));
    const read = () => targetVersion("claude", { kind: "latest" }, CLEAN);
    expect(await read()).toBeUndefined();
    expect(await Promise.all([read(), read()])).toEqual(["0.3.260", "0.3.260"]);
    expect(await read()).toBe("0.3.260");
    expect(asked).toHaveBeenCalledTimes(2);
});

// A turn just died on a floor upstream raised minutes ago; a held answer could predate the version that clears it.
test("a floor asks the registry afresh", async () => {
    upstream(npm("2.0.0"), npm("2.0.0", "2.2.0"));
    expect(await targetVersion("opencode", { kind: "latest" }, CLEAN)).toBe("2.0.0");
    expect(await lowestSatisfying("opencode", "2.2.0")).toBe("2.2.0");
});

test.each<[string, EngineId, string, readonly string[], string | undefined]>([
    // Claude Code ships sdk 0.3.N as CLI version 2.1.N, and the API states its floors in the second.
    ["a CLI-numbered floor is read by the component the two share", "claude", "2.1.251", ["0.3.233", "0.3.260", "0.3.251", "0.3.257"], "0.3.251"],
    ["a floor in the package's own numbers compares as versions", "claude", "0.3.251", ["0.3.233", "0.3.251", "0.3.257"], "0.3.251"],
    ["the smallest step is taken, by number and not by text", "opencode", "2.9.0", ["2.0.0", "2.10.0", "2.9.1"], "2.9.1"],
    ["a major this daemon cannot drive never meets a floor", "opencode", "1.18.0", ["1.18.35", "2.0.26"], "2.0.26"],
    ["nothing published meets it", "opencode", "3.0.0", ["2.0.26"], undefined],
])("%s", async (_name, id, floor, published, expected) => {
    upstream(npm(...published));
    expect(await lowestSatisfying(id, floor)).toBe(expected);
});

test("a re-read is conditional on the etag it holds, and a 304 or a failed refresh keeps the last list", async () => {
    const asked = upstream(Response.json(LIST, { headers: { etag: `"abc"` } }), new Response(undefined, { status: 304 }), new Error("offline"));
    await blessedList();
    expect((await blessedList(true))?.entries.claude?.blessed).toBe("0.3.257");
    expect(asked.mock.calls[1]?.[1]).toMatchObject({ headers: { "if-none-match": `"abc"` } });
    expect((await blessedList(true))?.entries.claude?.blessed).toBe("0.3.257");
});

test("a list that cannot be reached or parsed is not a version, and has no read time", async () => {
    upstream(new Error("offline"), { engines: { claude: { blessed: 257 } } });
    expect(await targetVersion("claude", { kind: "blessed" }, CLEAN)).toBeUndefined();
    expect(await targetVersion("claude", { kind: "blessed" }, CLEAN)).toBeUndefined();
    expect(blessedListReadAt()).toBeUndefined();
});

// A release engine's download is held to the hash recorded beside its blessed version, for the build this machine runs;
// a `latest` or `pinned` channel may name another version, and the hash is no statement about its bytes.
test.each<[string, EngineId, string, unknown, string | undefined]>([
    ["this machine's build's", "translator", "8.1.3", { [releaseArch()]: HERE, elsewhere: "b".repeat(64) }, HERE],
    ["Grok Build's, which xAI publishes no checksum for", "grok-build", "8.1.3", { [grokArch()]: HERE }, HERE],
    ["none for another version", "translator", "8.1.4", { [releaseArch()]: HERE }, undefined],
    ["none recorded for this machine", "translator", "8.1.3", { elsewhere: HERE }, undefined],
    ["none for an engine npm serves", "claude", "8.1.3", { [releaseArch()]: HERE }, undefined],
    // Every engine is read from the one list, so a hash field that does not parse costs that hash, never the list.
    ["none from a malformed record", "translator", "8.1.3", "not a record", undefined],
])("the recorded hash: %s", async (_name, id, version, sha256, expected) => {
    upstream({ engines: { [engineDescriptor(id).listKey ?? id]: { blessed: "8.1.3", sha256 } } });
    expect(await recordedSha256(id, version)).toBe(expected);
    expect(await targetVersion(id, { kind: "blessed" }, CLEAN)).toBe("8.1.3");
});

// Opening the page more than an hour after the last read waited out a server on the other side of the world.
test("a page is shown the versions last read while they are read again, and told when they moved; what installs waits", async () => {
    const news: string[] = [];
    const stop = onRuntimeChange((domains) => news.push(...domains));
    try {
        upstream(LIST);
        const shown = () => targetVersion("claude", { kind: "blessed" }, CLEAN, "shown");
        // Nothing read yet: there is nothing to show meanwhile.
        expect(await shown()).toBe("0.3.257");
        jest.setSystemTime(Date.now() + 61 * 60_000);
        const answers: ((response: Response) => void)[] = [];
        stubGlobal("fetch", () => new Promise<Response>((resolve) => answers.push(resolve)));
        expect(await shown()).toBe("0.3.257");
        await waitFor(() => expect(answers.length).toBeGreaterThan(0));
        const installs = targetVersion("claude", { kind: "blessed" }, CLEAN);
        for (const answer of answers) {
            answer(Response.json({ engines: { claude: { blessed: "0.3.260" } } }));
        }
        expect(await installs).toBe("0.3.260");
        await waitFor(() => expect(news).toContain("engines"));
        expect(await shown()).toBe("0.3.260");
    } finally {
        jest.setSystemTime();
        stop();
    }
});
