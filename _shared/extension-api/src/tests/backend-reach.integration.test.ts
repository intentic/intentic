import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyExtensionPayload, verifyIdentity } from "@intentic/sandbox-contract/s2s";
import { waitFor } from "@intentic/testing/bun";
import { connectExtensionProcess } from "../runtime.js";
import type { AutomationFire } from "../server.js";
import type { ConnectedDevices, RunSettled, SandboxActivity } from "../server-reach.js";
import { FAKE_SANDBOX_IDENTITY, type FakeExtension, type FakeManifest, fakeExtensionApi } from "../testing.js";

// What a backend hears, holds, runs and is woken by beyond its routes (backend-reach.ts, runtime.ts), each declared under
// its manifest's `permissions`: driven through the SDK's own fake daemon, which refuses what the manifest does not
// declare as the daemon does (extensions/runtime/own.routes.ts, own-doors.ts in the sandbox).

const opened: FakeExtension[] = [];
const fake = async (options: Parameters<typeof fakeExtensionApi>[0]): Promise<FakeExtension> => {
    const made = await fakeExtensionApi(options);
    opened.push(made);
    return made;
};
afterEach(async () => {
    await Promise.all(opened.splice(0).map((each) => each.dispose()));
});

const declaring = (permissions: NonNullable<FakeManifest["permissions"]>): FakeManifest => ({ publisher: "acme", name: "maintenance", permissions });
const bare = declaring({});

describe("api.events", () => {
    test("its own conversations' runs and the sandbox's activity arrive as the daemon frames them", async () => {
        const extension = await fake({ manifest: declaring({ events: ["run", "activity"] }) });
        const runs: RunSettled[] = [];
        const activity: SandboxActivity[] = [];
        extension.api.events.onRunSettled((run) => runs.push(run));
        extension.api.events.onActivity((now) => activity.push(now));
        extension.emit({ kind: "activity", live: true });
        extension.emit({ kind: "run", conversationId: "fix-main-1", run: "r1", outcome: "failed", error: "spent", closing: "I could not finish." });
        extension.emit({ kind: "activity", live: false });
        await waitFor(() => expect(activity).toHaveLength(2));
        expect(activity).toEqual([{ live: true }, { live: false }]);
        expect(runs).toEqual([{ conversationId: "fix-main-1", run: "r1", outcome: "failed", error: "spent", closing: "I could not finish." }]);
        // The stream asked for the kinds the manifest declares, and the daemon admitted it.
        expect(extension.calls).toEqual([{ line: "GET /extension/events", admitted: true }]);
    });

    // (2026-12-09) The owner's computers connected, the whole set each frame.
    test("the computers connected arrive as the daemon frames them, and only once declared", async () => {
        const extension = await fake({ manifest: declaring({ events: ["devices"] }) });
        const heard: ConnectedDevices[] = [];
        extension.api.events.onDevices((devices) => heard.push(devices));
        extension.emit({ kind: "devices", connected: ["rog"] });
        extension.emit({ kind: "devices", connected: ["jurek", "rog"] });
        await waitFor(() => expect(heard).toEqual([{ connected: ["rog"] }, { connected: ["jurek", "rog"] }]));
        const undeclared = await fake({ manifest: declaring({ events: ["run"] }) });
        expect(() => undeclared.api.events.onDevices(() => undefined)).toThrow(
            `extension "acme.maintenance" listened for the owner's connected computers (\`devices\`) without declaring it: declare it in permissions.events in its manifest`,
        );
    });

    test("a listener of a kind the manifest does not declare is refused before anything is sent", async () => {
        const extension = await fake({ manifest: declaring({ events: ["run"] }) });
        expect(() => extension.api.events.onActivity(() => undefined)).toThrow(
            `extension "acme.maintenance" listened for the sandbox's activity (\`activity\`) without declaring it: declare it in permissions.events in its manifest`,
        );
        expect(extension.calls).toEqual([]);
    });

    test("the daemon refuses a stream asking for a kind the manifest does not declare", async () => {
        const extension = await fake({ manifest: declaring({ events: ["run"] }) });
        expect((await extension.api.daemon.request("/extension/events?kinds=activity")).status).toBe(403);
        const asked = await extension.api.daemon.request("/extension/events?kinds=run");
        expect(asked.status).toBe(200);
        await asked.body?.cancel();
    });
});

describe("api.work.hold", () => {
    test("a hold stands while it is held and goes when it is let go", async () => {
        const extension = await fake({ manifest: declaring({ work: true }) });
        const held = extension.api.work.hold("code-health probes");
        await waitFor(() => expect(extension.holds).toEqual(["code-health probes"]));
        held.dispose();
        await waitFor(() => expect(extension.holds).toEqual([]));
    });

    test("holding without declaring `work` throws, naming the field", async () => {
        const extension = await fake({ manifest: bare });
        expect(() => extension.api.work.hold("anything")).toThrow(/declare it in permissions\.work in its manifest/);
        expect(extension.holds).toEqual([]);
    });
});

describe("api.work.at", () => {
    test("work promised for a moment is counted as promised, runs then, and its promise stands until the run settles", async () => {
        const extension = await fake({ manifest: declaring({ work: true }) });
        const running = Promise.withResolvers<void>();
        let ran = 0;
        const at = Date.now() + 100;
        extension.api.work.at(at, "a re-run", async () => {
            ran += 1;
            await running.promise;
        });
        await waitFor(() => expect(extension.promises).toEqual([{ label: "a re-run", at }]));
        expect(extension.holds).toEqual([]);
        expect(ran).toBe(0);
        await waitFor(() => expect(ran).toBe(1));
        expect(Date.now()).toBeGreaterThanOrEqual(at);
        expect(extension.promises).toHaveLength(1);
        running.resolve();
        await waitFor(() => expect(extension.promises).toEqual([]));
        expect(ran).toBe(1);
    });

    test("a moment gone by runs at once, and a run that throws is said in the log and lets its promise go", async () => {
        const extension = await fake({ manifest: declaring({ work: true }) });
        extension.api.work.at(1, "a re-run", () => Promise.reject(new Error("the forge is down")));
        await waitFor(() => expect(extension.logs.join("\n")).toContain('"a re-run" failed: the forge is down'));
        await waitFor(() => expect(extension.promises).toEqual([]));
    });

    test("dropped before its moment it never runs, however far off that is", async () => {
        const extension = await fake({ manifest: declaring({ work: true }) });
        let ran = 0;
        const soon = extension.api.work.at(Date.now() + 300, "soon", () => void (ran += 1));
        // Past setTimeout's longest wait, where a delay handed over as it is would fire at once.
        const farOff = extension.api.work.at(Date.now() + 40 * 24 * 60 * 60_000, "in forty days", () => void (ran += 1));
        await waitFor(() => expect(extension.promises.map(({ label }) => label)).toEqual(["soon", "in forty days"]));
        soon.dispose();
        await Bun.sleep(350);
        expect(ran).toBe(0);
        farOff.dispose();
        await waitFor(() => expect(extension.promises).toEqual([]));
    });

    test("promising without declaring `work` throws, naming the field", async () => {
        const extension = await fake({ manifest: bare });
        expect(() => extension.api.work.at(1, "anything", () => undefined)).toThrow(/declare it in permissions\.work in its manifest/);
    });
});

describe("api.exec", () => {
    test("a declared class runs, and the daemon's answer comes back as it was given", async () => {
        const extension = await fake({
            manifest: declaring({ exec: ["toolchain"] }),
            exec: (command) => ({ waitedMs: 12, exitCode: 1, stdout: `ran ${command.argv.join(" ")}`, stderr: "1 finding", truncated: false }),
        });
        const result = await extension.api.exec(["knip", "--reporter", "json"], { class: "toolchain", cwd: "intentic", timeoutMs: 60_000, label: "knip" });
        expect(result).toEqual({ waitedMs: 12, exitCode: 1, stdout: "ran knip --reporter json", stderr: "1 finding", truncated: false });
        expect(extension.execs).toEqual([
            { argv: ["knip", "--reporter", "json"], class: "toolchain", cwd: "intentic", timeoutMs: 60_000, outputBytes: 1024 * 1024, label: "knip" },
        ]);
    });

    test("a class the manifest does not declare is refused before anything is sent", async () => {
        const extension = await fake({ manifest: declaring({ exec: ["toolchain"] }) });
        await expect(extension.api.exec(["ls"])).rejects.toThrow(`extension "acme.maintenance" ran a command in the command class without declaring it`);
        expect(extension.execs).toEqual([]);
    });

    test("the daemon refuses a class the manifest does not declare, asked by hand", async () => {
        const extension = await fake({ manifest: declaring({ exec: ["command"] }) });
        const body = JSON.stringify({ argv: ["tsc"], class: "toolchain", timeoutMs: 1_000, outputBytes: 1_000 });
        expect((await extension.api.daemon.request("/extension/exec", { method: "POST", body })).status).toBe(403);
    });
});

describe("api.automations.onFire", () => {
    test("a declared handler is handed its fire, and lets go of its name when disposed", async () => {
        const extension = await fake({ manifest: declaring({ fires: ["sweep"] }) });
        const fired: AutomationFire[] = [];
        const registered = extension.api.automations.onFire("sweep", (fire) => {
            fired.push(fire);
        });
        await extension.fire("sweep", { id: "f1", automationId: "maintenance-sweep", firedAt: 1_000, coalesced: 3, prompt: "Sweep the probes." });
        expect(fired).toEqual([
            { id: "f1", automationId: "maintenance-sweep", handler: "sweep", firedAt: 1_000, coalesced: 3, prompt: "Sweep the probes.", payload: undefined, observed: undefined },
        ]);
        registered.dispose();
        await expect(extension.fire("sweep")).rejects.toThrow(`"acme.maintenance" has registered no "sweep" fire handler`);
    });

    test("registering a handler the manifest does not declare throws, naming the field", async () => {
        const extension = await fake({ manifest: declaring({ fires: ["sweep"] }) });
        expect(() => extension.api.automations.onFire("nightly", () => undefined)).toThrow(
            `extension "acme.maintenance" registered the fire handler "nightly" without declaring it: declare it in permissions.fires in its manifest`,
        );
    });
});

test("a process reads its declared reach from the environment the daemon started it with", async () => {
    const root = await mkdtemp(join(tmpdir(), "process-declared-"));
    const env = {
        INTENTIC_EXTENSION_ID: "acme.maintenance",
        INTENTIC_DAEMON: "http://127.0.0.1:1",
        INTENTIC_EXTENSION_TOKEN: "t",
        INTENTIC_WORKSPACE: root,
        INTENTIC_EXTENSION_STATE: root,
        INTENTIC_EXTENSION_CACHE: root,
    };
    try {
        const undeclared = connectExtensionProcess(env);
        expect(() => undeclared.api.work.hold("probes")).toThrow(/permissions\.work/);
        undeclared.close();
        const declared = connectExtensionProcess({
            ...env,
            INTENTIC_EXTENSION_DECLARED: JSON.stringify({ events: ["activity"], work: true, exec: ["toolchain"], fires: [] }),
        });
        const held = declared.api.work.hold("probes");
        held.dispose();
        expect(() => declared.api.events.onActivity(() => undefined).dispose()).not.toThrow();
        declared.close();
        expect(() => connectExtensionProcess({ ...env, INTENTIC_EXTENSION_DECLARED: JSON.stringify({ events: ["ci"] }) })).toThrow(
            "INTENTIC_EXTENSION_DECLARED is not the JSON of a declared reach",
        );
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

const RECORD = { "@type": "Event", name: "Launch", startDate: "2026-12-01" };

// (2026-11-28) `api.identity`: the fake daemon signs with a real key set and refuses what the manifest does not declare,
// as own-identity.ts does in the sandbox, so what a backend is handed verifies with the contract's own verifier.
describe("api.identity", () => {
    test("answers the sandbox's document, undeclared, and it verifies as itself", async () => {
        const extension = await fake({ manifest: { publisher: "acme", name: "plain" } });
        const document = await extension.api.identity.document();
        expect(document).toEqual(extension.identity.document());
        expect(document).toMatchObject({ ...FAKE_SANDBOX_IDENTITY, v: 2 });
        expect(verifyIdentity(document)).toEqual({ ok: true });
        expect(extension.calls).toEqual([{ line: "GET /extension/identity", admitted: true }]);
    });

    test("signs a declared extension's record under its own domain, verifiable with the document's keys", async () => {
        const extension = await fake({ manifest: { publisher: "acme", name: "network", permissions: { identity: ["sign"] } } });
        const signed = await extension.api.identity.sign("log.entry", RECORD);
        expect(signed.domain).toBe("ext:acme.network/log.entry");
        expect(signed.document).toEqual(extension.identity.document());
        expect(signed.fingerprint).toBe(signed.document.fingerprint);
        expect(verifyExtensionPayload("acme.network", "log.entry", RECORD, signed.sig, signed.document.keys)).toBe(true);
        expect(verifyExtensionPayload("acme.network", "log.entry", { ...RECORD, name: "Lunch" }, signed.sig, signed.document.keys)).toBe(false);
        expect(extension.identity.signed).toEqual([{ purpose: "log.entry", payload: RECORD, domain: "ext:acme.network/log.entry" }]);
    });

    test("refuses to sign undeclared before anything is sent, and the daemon refuses it too", async () => {
        const extension = await fake({ manifest: { publisher: "acme", name: "plain" } });
        await expect(extension.api.identity.sign("log.entry", RECORD)).rejects.toThrow(
            `extension "acme.plain" signed a record ("log.entry") as the sandbox without declaring it: declare it in permissions.identity ["sign"] in its manifest`,
        );
        expect(extension.calls).toEqual([]);
        const asked = await extension.api.daemon.request("/extension/identity/sign", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ purpose: "log.entry", payload: RECORD }),
        });
        expect(asked.status).toBe(403);
    });

    test("rejects with the daemon's words for a purpose outside its pattern", async () => {
        const extension = await fake({ manifest: { publisher: "acme", name: "network", permissions: { identity: ["sign"] } } });
        await expect(extension.api.identity.sign("Log Entry", RECORD)).rejects.toThrow(
            `daemon answered 400 for POST /extension/identity/sign: {"error":"\\"Log Entry\\" is not a signing purpose: a lowercase word of up to 64 characters, dots and dashes inside"}`,
        );
        expect(extension.identity.signed).toEqual([]);
    });
});
