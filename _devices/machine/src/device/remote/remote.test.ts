import { DeviceScopesSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { createRemote, onScreen, type RemoteSeams } from "./remote.js";
import type { RemotedPerson } from "./remoted-files.js";
import { durationWords, movedBetween, takenIn } from "./watching.js";

/* The coordinator's decisions that need no remoted: the refusal while a link lets people do nothing, and who came and
   went between two statuses. The process and its config are remote.integration.test.ts's. */

const ALPHA = "https://alpha.example.dev";
const BETA = "https://beta.example.dev";

test("a link with every one of its switches off is refused before anything is touched, and audited without its secrets", async () => {
    const audited: { tool: string; ok: boolean; detail: string }[] = [];
    // Every seam that would reach past the refusal throws with its own name, so a refusal that touched anything says what.
    const reached = (what: string) => () => {
        throw new Error(`${what} was reached`);
    };
    const seams: RemoteSeams = {
        binary: reached("the binary"),
        resolveBase: reached("the sandbox's address"),
        spawn: reached("spawn"),
        paused: reached("the pause"),
        people: reached("the notice"),
        listening: reached("the notice"),
        watching: reached("the notice"),
        audit: async (entry) => void audited.push(entry),
        configPath: "/nonexistent/remoted.json",
        statusPath: "/nonexistent/remoted-status.json",
        now: () => 0,
    };
    const remote = createRemote(seams, () => undefined);
    // The agents' switches are none of the people's.
    const scopes = DeviceScopesSchema.parse({ shell: "on", screen: "on", control: "on" });
    const mediaKey = "k".repeat(43);
    await expect(remote.start({ sandboxUrl: ALPHA, scopes, log: () => undefined }, { device: "rog", uplinkToken: "secret-token", mediaKey })).rejects.toMatchObject({
        code: "FORBIDDEN",
    });
    expect(audited).toMatchObject([{ tool: "remoteStart", ok: false }]);
    expect(JSON.stringify(audited)).not.toMatch(/secret-token|kkkk/);
    // Nor does a grant pushed on a link that holds no uplink.
    await remote.scopesChanged(ALPHA, DeviceScopesSchema.parse({ remoteView: "on" }));
    expect(audited).toHaveLength(1);
});

test("what came and went is by key, and a person of a kind this agent does not know is shown as someone viewing", () => {
    const keyOf = (one: string): string => one.toLowerCase();
    expect(movedBetween(["a", "b"], ["B", "c"], keyOf)).toEqual({ came: ["c"], went: ["a"] });
    const person: RemotedPerson = { uplink: ALPHA, kind: "file-transfer", session: "f-1", since: 1 };
    expect(onScreen(person)).toEqual({ kind: "view", sandboxUrl: ALPHA });
    expect(onScreen({ ...person, kind: "control" })).toEqual({ kind: "control", sandboxUrl: ALPHA });
});

test("a sandbox takes a source or a camera once however many streams it reads, from the first of them", () => {
    const reader = (uplink: string, since: number) => ({ uplink, since });
    const captures = [
        { id: "output", label: "Speakers", readers: [reader(ALPHA, 30), reader(ALPHA, 10), reader(BETA, 20)] },
        { id: "mic", label: "Microphone", readers: [reader(ALPHA, 40)] },
    ];
    expect(takenIn(captures)).toEqual([
        { sandboxUrl: ALPHA, id: "output", label: "Speakers", since: 10 },
        { sandboxUrl: BETA, id: "output", label: "Speakers", since: 20 },
        { sandboxUrl: ALPHA, id: "mic", label: "Microphone", since: 40 },
    ]);
    expect([59_400, 61_000, 3_600_000 + 5 * 60_000 + 9_000].map(durationWords)).toEqual(["59s", "1m 1s", "1h 5m"]);
});
