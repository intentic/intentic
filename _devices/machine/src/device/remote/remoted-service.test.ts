import { ORPCError } from "@orpc/server";
import type { ElevatedOutcome } from "../../admin/elevated.js";
import { createRemotedService, outcomeFields, readServiceLine, type RemotedServiceSeams, sandboxKeysUrl } from "./remoted-service.js";

/* remoted's Windows service for the lock screen and administrator prompts, as the agent reads and changes it: what remoted
   is run with, how its one JSON line is read, when an installed service is older than the agent's remoted, and what one
   UAC prompt's ending comes to. Nothing runs: remoted's lines are the ones its `service` verbs print. */

const CLIENT = "C:\\Users\\radar\\.intentic\\machine\\bin\\intentic-remoted.exe";
const INSTALLED = JSON.stringify({
    supported: true,
    installed: true,
    state: "running",
    version: "1.430.0",
    binary: "C:\\ProgramData\\Intentic\\Remoted\\bin\\intentic-remoted.exe",
    clients: [CLIENT],
    helper: { session: 1, desktop: "Winlogon" },
});
const NOT_INSTALLED = JSON.stringify({ supported: true, installed: false });
const LINK = { sandboxUrl: "https://sandbox-abc.example.dev", log: () => undefined };
// The asking sandbox's signing key, as GET /keyring/keys answers it, and a stand-in for its post-quantum half (`signPq`).
const SIGN_KEY = "6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw";
const SIGN_PQ = "hsig-1-key-of-the-sandbox";

test("a sandbox's keys are asked for at its own address over TLS, whatever door its link dials", () => {
    expect(sandboxKeysUrl("wss://sandbox-abc.example.dev/system/device").href).toBe("https://sandbox-abc.example.dev/keyring/keys");
});

test("remoted's answer is the last line of stdout, and nothing when that is not one it prints", () => {
    expect(readServiceLine(`opening the service manager\r\n${NOT_INSTALLED}\r\n`)).toEqual({ supported: true, installed: false });
    expect(readServiceLine(JSON.stringify({ error: "needs an administrator" }))).toEqual({ error: "needs an administrator" });
    for (const other of ["", `${INSTALLED}\nerror: unrecognized subcommand 'service'`, JSON.stringify({ supported: true, installed: true })]) {
        expect(readServiceLine(other)).toBeUndefined();
    }
});

test("a yes that did what it was asked says nothing more; one that did not, a prompt never shown and one nobody answered are errors", () => {
    const now = { installed: true, outOfDate: false };
    const gone = { installed: false, outOfDate: false };
    expect(outcomeFields("install", { kind: "done" }, now)).toEqual({});
    expect(outcomeFields("uninstall", { kind: "done" }, gone)).toEqual({});
    expect(outcomeFields("install", { kind: "done" }, gone).error).toContain("not there");
    expect(outcomeFields("install", { kind: "done" }, { installed: true, outOfDate: true }).error).toContain("older version");
    expect(outcomeFields("uninstall", { kind: "done" }, now).error).toContain("still there");
    expect(outcomeFields("install", { kind: "unstarted", why: "ENOENT" }, gone).error).toContain("could not be shown (ENOENT)");
    expect(outcomeFields("install", { kind: "failed", exitCode: null, said: "", timedOut: true }, gone).error).toContain("Nobody answered");
});

interface Recorded {
    readonly ran: string[][];
    readonly elevated: string[][];
    readonly audited: { tool: string; ok: boolean; detail: string }[];
}

// A Windows agent whose remoted says `status` lines from `statuses` in turn and is version 1.431.0, whose prompt ends
// as `prompt` says, whose unelevated uninstall exits `quietExit` (3: no helper to ask), and whose elevated run wrote
// `answer` to its result file.
const windows = (
    statuses: string[],
    prompt: () => Promise<ElevatedOutcome> = async () => ({ kind: "done" }),
    {
        quietExit = 3,
        answer,
        signKeys = async () => ({ sign: SIGN_KEY }),
    }: { quietExit?: number; answer?: string; signKeys?: (url: string) => Promise<{ sign: string; signPq?: string }> } = {},
) => {
    const recorded: Recorded = { ran: [], elevated: [], audited: [] };
    const seams: RemotedServiceSeams = {
        platform: "win32",
        beforeSignIn: () => false,
        binary: async () => CLIENT,
        run: async (_binary, args) => {
            recorded.ran.push([...args]);
            if (args[0] === "version") {
                return { exitCode: 0, stdout: "1.431.0\n" };
            }
            return args[1] === "uninstall" ? { exitCode: quietExit, stdout: "" } : { exitCode: 0, stdout: statuses.shift() ?? "" };
        },
        elevated: async (_binary, args) => {
            recorded.elevated.push([...args]);
            return await prompt();
        },
        resultFile: () => "RESULT",
        readResult: async () => answer,
        audit: async (entry) => void recorded.audited.push(entry),
        signKeys,
    };
    return { recorded, seams };
};

const refusal = async (promise: Promise<unknown>): Promise<{ readonly code: string; readonly message: string }> => {
    try {
        await promise;
    } catch (error) {
        if (error instanceof ORPCError) {
            return { code: error.code, message: error.message };
        }
        throw error;
    }
    throw new Error("expected a refusal");
};

describe("the agent's remoteService", () => {
    test("answers supported: false off Windows without running anything", async () => {
        const { recorded, seams } = windows([]);
        const service = createRemotedService({ ...seams, platform: "linux" });
        expect(await service.run("install", LINK)).toMatchObject({ supported: false, installed: false, outOfDate: false });
        expect(recorded).toEqual({ ran: [], elevated: [], audited: [] });
    });

    test("reads what administrator runs need with `service status` alone, as far as its remoted says, and nothing off Windows", async () => {
        const said = [JSON.stringify({ ...JSON.parse(INSTALLED), adminRuns: true, adminKeys: 1, pinnedKeys: [SIGN_KEY] }), INSTALLED, NOT_INSTALLED];
        const { recorded, seams } = windows(said);
        const service = createRemotedService(seams);
        expect(await service.admin(() => undefined)).toEqual({ installed: true, adminRuns: true, keys: 1, pinnedKeys: [SIGN_KEY] });
        expect(recorded.ran).toEqual([["service", "status"]]);
        // A remoted from before says nothing of them.
        expect(await service.admin(() => undefined)).toEqual({ installed: true });
        expect(await service.admin(() => undefined)).toEqual({ installed: false });
        expect(await createRemotedService({ ...seams, platform: "linux" }).admin(() => undefined)).toBeUndefined();
    });

    test("reads the status unelevated, with no prompt and nothing audited", async () => {
        const { recorded, seams } = windows([INSTALLED]);
        expect(await createRemotedService(seams).run("status", LINK)).toEqual({
            supported: true,
            installed: true,
            state: "running",
            version: "1.430.0",
            agentVersion: "1.431.0",
            outOfDate: true,
            helper: { session: 1, desktop: "Winlogon" },
        });
        expect(recorded.ran.toSorted()).toEqual([["service", "status"], ["version"]]);
        expect(recorded.elevated).toEqual([]);
        expect(recorded.audited).toEqual([]);
    });

    test("installs through one prompt with the agent's remoted as client, then reads the status again, and audits it", async () => {
        const { recorded, seams } = windows([JSON.stringify({ ...JSON.parse(INSTALLED), version: "1.431.0" })]);
        const answer = await createRemotedService(seams).run("install", LINK);
        expect(recorded.elevated).toEqual([["service", "install", "--client", CLIENT, "--trust", SIGN_KEY, "--result", "RESULT"]]);
        expect(answer).toMatchObject({ installed: true, version: "1.431.0", outOfDate: false });
        expect(Object.keys(answer)).not.toContain("error");
        expect(recorded.audited).toMatchObject([{ tool: "remoteService", ok: true }]);
    });

    test("pins the asking sandbox's signing key, and still sets the service up when that key cannot be fetched", async () => {
        const asked: string[] = [];
        const { recorded, seams } = windows([INSTALLED], undefined, {
            signKeys: async (url) => {
                asked.push(url);
                throw new Error("it answered HTTP 503");
            },
        });
        await createRemotedService(seams).run("install", LINK);
        expect(asked).toEqual([LINK.sandboxUrl]);
        expect(recorded.elevated).toEqual([["service", "install", "--client", CLIENT, "--result", "RESULT"]]);
    });

    test("pins the sandbox's post-quantum key beside it, but only on a remoted whose status says it takes one", async () => {
        const after = JSON.stringify({ ...JSON.parse(INSTALLED), version: "1.431.0", trustPq: true });
        const withPq = { signKeys: async () => ({ sign: SIGN_KEY, signPq: SIGN_PQ }) };
        const current = windows([JSON.stringify({ supported: true, installed: false, trustPq: true }), after], undefined, withPq);
        await createRemotedService(current.seams).run("install", LINK);
        expect(current.recorded.elevated).toEqual([["service", "install", "--client", CLIENT, "--trust", SIGN_KEY, "--trust-pq", SIGN_PQ, "--result", "RESULT"]]);
        // A remoted from before says nothing of `trustPq`, and would refuse the whole install over an argument it does not know.
        const older = windows([NOT_INSTALLED, INSTALLED], undefined, withPq);
        await createRemotedService(older.seams).run("install", LINK);
        expect(older.recorded.elevated).toEqual([["service", "install", "--client", CLIENT, "--trust", SIGN_KEY, "--result", "RESULT"]]);
        // Without a post-quantum key nothing is asked of remoted before the prompt.
        const classical = windows([INSTALLED]);
        await createRemotedService(classical.seams).run("install", LINK);
        expect(classical.recorded.ran.filter((args) => args[1] === "status")).toHaveLength(1);
    });

    test("a no comes back declined with the status as it stands, and audited as not done", async () => {
        const { recorded, seams } = windows([NOT_INSTALLED], async () => ({ kind: "declined" }));
        expect(await createRemotedService(seams).run("install", LINK)).toEqual({
            supported: true,
            installed: false,
            outOfDate: false,
            agentVersion: "1.431.0",
            declined: true,
        });
        expect(recorded.audited.map((entry) => entry.ok)).toEqual([false]);
    });

    test("one prompt at a time: a second change while the first waits is refused, and the first still ends", async () => {
        let answer: ((outcome: ElevatedOutcome) => void) | undefined;
        let shown: (() => void) | undefined;
        const promptUp = new Promise<void>((up) => void (shown = up));
        const { recorded, seams } = windows([NOT_INSTALLED], async () => {
            shown?.();
            return await new Promise<ElevatedOutcome>((done) => void (answer = done));
        });
        const service = createRemotedService(seams);
        const first = service.run("uninstall", LINK);
        await promptUp;
        const second = await refusal(service.run("install", LINK));
        expect(second.code).toBe("CONFLICT");
        answer?.({ kind: "done" });
        expect(await first).toMatchObject({ installed: false });
        expect(recorded.elevated).toEqual([["service", "uninstall", "--result", "RESULT"]]);
    });

    test("uninstall asks the running service to remove itself first, with no prompt", async () => {
        const { recorded, seams } = windows([NOT_INSTALLED], async () => ({ kind: "done" }), { quietExit: 0 });
        expect(await createRemotedService(seams).run("uninstall", LINK)).toMatchObject({ installed: false });
        expect(recorded.elevated).toEqual([]);
        expect(recorded.ran).toContainEqual(["service", "uninstall"]);
        expect(recorded.audited.map((entry) => entry.ok)).toEqual([true]);
    });

    test("an elevated run's failure carries the reason it wrote to its result file", async () => {
        const { seams } = windows([NOT_INSTALLED], async () => ({ kind: "failed", exitCode: 1, said: "", timedOut: false }), {
            answer: `${JSON.stringify({ error: "creating the service: Access is denied." })}\n`,
        });
        expect(await createRemotedService(seams).run("install", LINK)).toMatchObject({
            error: expect.stringContaining("creating the service: Access is denied."),
        });
    });

    test("refuses a change with nobody signed in, and says why remoted could not answer a status", async () => {
        const { seams } = windows([JSON.stringify({ error: "the service manager refused: access denied" })]);
        const early = await refusal(createRemotedService({ ...seams, beforeSignIn: () => true }).run("install", LINK));
        expect(early.code).toBe("CONFLICT");
        expect((await refusal(createRemotedService(seams).run("status", LINK))).message).toContain("the service manager refused: access denied");
    });

    test("a remoted that cannot be had is a refusal saying why", async () => {
        const { seams } = windows([]);
        const missing = await refusal(
            createRemotedService({
                ...seams,
                binary: async () => {
                    throw new Error("no intentic-remoted is published for win32 on arm64");
                },
            }).run("status", LINK),
        );
        expect(missing.code).toBe("PRECONDITION_FAILED");
        expect(missing.message).toContain("no intentic-remoted is published for win32 on arm64");
    });
});
