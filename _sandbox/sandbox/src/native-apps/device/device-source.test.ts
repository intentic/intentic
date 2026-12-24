import type { Capability, DeviceSwitch } from "@intentic/sandbox-contract/schemas/capabilities";
import { deviceScopesOn } from "@intentic/sandbox-contract/schemas/capabilities";
import type { DeviceApp, DeviceAppJob, DeviceAppJobRead, DeviceApps, InstallAppArgs } from "@intentic/sandbox-contract/schemas/device-apps";
import type { ExtensionProblem } from "@intentic/sandbox-contract/protocol/raw/extension-problems";
import type { AppListing, AppPlaceInfo } from "@intentic/sandbox-contract/schemas/native-apps";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { createDeviceSource, type DeviceSourceServices } from "../sources/device-source.js";
import { AppRefusal, type FixStarter, type PresserFor } from "../source.js";
import type { DeviceMachine } from "./device-machine.js";

// The owner's computers as an app source, over cards, a hub and a machine agent that are all fakes: which computers are
// places and why one cannot take a press, what a reading becomes in the Apps view, fits from the catalog's package ids,
// presses relayed and refused, jobs followed to their end, and Fix handing a failure to a new conversation.

const card = (id: string, platform: string, on: readonly DeviceSwitch[]): Capability => ({ id, kind: "device", config: { ...deviceScopesOn(on), platform } });

interface Computer {
    readonly online: boolean;
    readonly features: readonly string[];
}

const READY: Computer = { online: true, features: ["programs", "apps"] };

const GIMP: AppListing = {
    id: "gimp",
    name: "GIMP",
    summary: "Image editor",
    category: "design",
    mark: { slug: "gimp", color: "#5c5543" },
    builds: ["linux", "windows"],
    packages: { winget: "GIMP.GIMP", flatpak: "org.gimp.GIMP", debian: "gimp" },
};
const NOTES: AppListing = { ...GIMP, id: "notes", name: "Notes", mark: { color: "#123456" }, packages: { debian: "notes" } };

const app = (over: Partial<DeviceApp> & Pick<DeviceApp, "id" | "name">): DeviceApp => ({ running: false, removable: true, ...over });
const job = (over: Partial<DeviceAppJob> = {}): DeviceAppJob => ({
    id: "job-1",
    op: "install",
    name: "GIMP",
    listing: "gimp",
    package: { manager: "winget", id: "GIMP.GIMP" },
    phase: "queued",
    startedAt: "2026-12-21T10:00:00.000Z",
    updatedAt: "2026-12-21T10:00:00.000Z",
    ...over,
});

interface Fixture {
    readonly cards?: readonly Capability[];
    readonly computers?: Readonly<Record<string, Computer>>;
    readonly machine?: Partial<DeviceMachine>;
}

const ROG_APPS: DeviceApps = {
    os: "windows",
    managers: ["winget"],
    apps: [
        app({ id: "win-0123456789abcdef", name: "GIMP 2.10.38", version: "2.10.38", running: true, package: { manager: "winget", id: "GIMP.GIMP" } }),
        app({ id: "win-fedcba9876543210", name: "Tarball", icon: "data:image/png;base64,AAAA", removable: false }),
    ],
    jobs: [],
};

const fixture = (over: Fixture = {}) => {
    const published: string[] = [];
    const started: ExtensionProblem[] = [];
    const start: FixStarter = async (failure) => {
        started.push(failure);
        return { conversation: failure.id };
    };
    const calls: string[] = [];
    const computers = over.computers ?? { rog: READY };
    const cards = over.cards ?? [card("rog", "windows", ["programs", "shell"])];
    const services: DeviceSourceServices = {
        capabilities: unstubbed<DeviceSourceServices["capabilities"]>("capabilities", { list: async () => [...cards] }),
        hostHub: unstubbed<DeviceSourceServices["hostHub"]>("hostHub", {
            state: (id) => ({ online: computers[id]?.online ?? false, facts: { os: "x", arch: "x64", shell: "sh", home: "/h", roots: [], features: [...(computers[id]?.features ?? [])] } }),
            online: (id) => computers[id]?.online ?? false,
            offline: (id) => `"${id}" is not connected right now: the device is asleep, offline, or its agent isn't running.`,
        }),
    };
    const machine: DeviceMachine = {
        installed: async (device) => {
            calls.push(`installed ${device}`);
            return ROG_APPS;
        },
        job: async () => ({ ...job({ phase: "done" }), log: [] }),
        launch: async (device, id) => {
            calls.push(`launch ${device} ${id}`);
        },
        install: async (device, args: InstallAppArgs) => {
            calls.push(`install ${device} ${JSON.stringify(args)}`);
            return job();
        },
        uninstall: async (device, id) => {
            calls.push(`uninstall ${device} ${id}`);
            return job({ op: "remove", app: id, id: "job-2" });
        },
        cancel: async (device, id) => {
            calls.push(`cancel ${device} ${id}`);
        },
        ...over.machine,
    };
    const source = createDeviceSource(services, { machine, publish: () => published.push("apps"), readWaitMs: 20, followMs: 2 });
    return { source, published, started, start, calls };
};

const placesOf = async (source: ReturnType<typeof fixture>["source"]): Promise<readonly AppPlaceInfo[]> => (await source.places?.()) ?? [];

// A state read as the merge makes it: places, the state, then fits for the catalog the other sources described.
const readAll = async (source: ReturnType<typeof fixture>["source"], listings: readonly AppListing[] = [GIMP, NOTES]) => {
    const places = await placesOf(source);
    const state = await source.state(places);
    const fits = (await source.fitsFor?.(listings, places)) ?? [];
    return { places, state, fits };
};

// The device source starts its agents through the daemon, so it asks for nobody's assertion.
const presser: PresserFor = () => Promise.reject(new Error("unused"));

const refusalOf = async (work: Promise<unknown>): Promise<{ kind: string; message: string }> => {
    const error = await work.then(
        () => undefined,
        (thrown: Error) => thrown,
    );
    if (!(error instanceof AppRefusal)) {
        throw new Error(`expected a refusal, got ${String(error)}`);
    }
    return { kind: error.kind, message: error.message };
};

// Waits until the check holds, failing with what it last saw.
const until = async (check: () => boolean): Promise<void> => {
    await waitFor(() => expect(check()).toBe(true));
};

test("every computer is a place, said and ordered as the Run view's lanes", async () => {
    const { source } = fixture({
        cards: [
            card("inwin", "linux", ["programs"]),
            card("z440", "linux", ["programs"]),
            card("rog", "windows", ["programs"]),
            card("omen", "windows", ["shell"]),
            { id: "github", kind: "cli", config: { provider: "github", token: "***" } },
        ],
        computers: { rog: READY, omen: READY, z440: { online: true, features: ["programs"] }, inwin: { online: false, features: ["apps"] } },
    });
    expect(await placesOf(source)).toEqual([
        { place: "device:rog", label: "rog", os: "windows", online: true },
        { place: "device:omen", label: "omen", os: "windows", online: true, block: "switchOff" },
        { place: "device:z440", label: "z440", os: "linux", online: true, block: "agentTooOld" },
        { place: "device:inwin", label: "inwin", os: "linux", online: false, block: "offline" },
    ]);
});

test("a computer's apps are installed apps keyed by computer and app, with the catalog's listing where their package names one", async () => {
    const { source } = fixture();
    await readAll(source);
    const { state } = await readAll(source);
    expect(state.installed).toEqual([
        {
            key: "device:rog:win-0123456789abcdef",
            place: "device:rog",
            source: "device",
            listing: "gimp",
            build: "windows",
            name: "GIMP 2.10.38",
            mark: GIMP.mark,
            running: true,
            opens: "device",
            version: "2.10.38",
            removable: true,
        },
        {
            key: "device:rog:win-fedcba9876543210",
            place: "device:rog",
            source: "device",
            build: "windows",
            name: "Tarball",
            mark: { color: expect.stringMatching(/^#[0-9a-f]{6}$/), image: "data:image/png;base64,AAAA" },
            running: false,
            opens: "device",
            removable: false,
        },
    ]);
});

test("a listing gets a fit on every computer one of whose managers has its package, blocked computers included", async () => {
    const { source } = fixture({
        cards: [card("rog", "windows", ["programs"]), card("z440", "linux", ["programs"]), card("mac", "macos", ["programs"])],
        computers: { rog: READY, z440: { online: true, features: [] }, mac: READY },
        machine: { installed: async (device) => (device === "mac" ? { os: "macos", managers: ["brew"], apps: [], jobs: [] } : ROG_APPS) },
    });
    const { fits } = await readAll(source);
    expect(fits.map((fit) => [fit.listing, fit.place, fit.build, fit.how, fit.verdict, fit.recommended])).toEqual([
        ["gimp", "device:rog", "windows", "winget", "untested", true],
        ["gimp", "device:z440", "linux", "Flatpak", "untested", true],
        ["notes", "device:z440", "linux", "apt", "untested", true],
    ]);
});

test("a computer whose agent has not answered yet is drawn without its apps, and its answer is published when it comes", async () => {
    let answer = (_apps: DeviceApps): void => undefined;
    const slow = new Promise<DeviceApps>((resolve) => {
        answer = resolve;
    });
    const { source, published } = fixture({ machine: { installed: async () => await slow } });
    expect((await readAll(source)).state.installed).toEqual([]);
    expect(published).toEqual([]);
    answer(ROG_APPS);
    await until(() => published.length === 1);
    expect((await readAll(source)).state.installed).toHaveLength(2);
});

test("a state read fails only when no computer answered at all", async () => {
    const broken = fixture({
        machine: {
            installed: async () => {
                throw new AppRefusal("failed", "rog did not answer installed_apps within 90 seconds.");
            },
        },
    });
    await expect(readAll(broken.source)).rejects.toThrow("rog did not answer installed_apps within 90 seconds.");
    const one = fixture({
        cards: [card("rog", "windows", ["programs"]), card("omen", "windows", ["programs"])],
        computers: { rog: READY, omen: READY },
        machine: {
            installed: async (device) => {
                if (device === "omen") {
                    throw new AppRefusal("failed", "omen is slow");
                }
                return ROG_APPS;
            },
        },
    });
    expect((await readAll(one.source)).state.installed).toHaveLength(2);
});

test("a press on a computer that cannot take one is refused, saying what stands in the way", async () => {
    const { source, calls } = fixture({
        cards: [card("omen", "windows", ["shell"]), card("z440", "linux", ["programs"]), card("inwin", "linux", ["programs"])],
        computers: { omen: READY, z440: { online: true, features: ["programs"] }, inwin: { online: false, features: [] } },
    });
    await readAll(source);
    const install = (place: string, build: "windows" | "linux") => source.install({ listing: "gimp", place, source: "device", build });
    expect(await refusalOf(install("device:omen", "windows"))).toEqual({
        kind: "refused",
        message: '"Run programs this sandbox sends" is off for "omen": turn it on in its Devices card to open, install or remove apps there.',
    });
    expect((await refusalOf(install("device:z440", "linux"))).message).toMatch(/^The agent on "z440" is too old to list, open or install apps: update it there/);
    expect((await refusalOf(install("device:inwin", "linux"))).message).toBe(`"inwin" is not connected right now: the device is asleep, offline, or its agent isn't running.`);
    expect((await refusalOf(source.open({ key: "device:omen:gimp" }))).kind).toBe("refused");
    expect((await refusalOf(source.remove({ key: "device:nobody:gimp" }))).kind).toBe("unknown");
    expect(calls.filter((call) => !call.startsWith("installed"))).toEqual([]);
});

test("an install asks the computer's agent for the listing's package in its manager, and its job is followed to its end", async () => {
    // The agent's own jobs: listed by installed_apps for an hour after they end, as the machine keeps them.
    let held: DeviceAppJob | undefined;
    const { source, calls, published } = fixture({
        machine: {
            installed: async (device) => {
                calls.push(`installed ${device}`);
                return { ...ROG_APPS, jobs: held === undefined ? [] : [held] };
            },
            job: async (): Promise<DeviceAppJobRead> => ({ ...(held ?? job()), log: [] }),
            install: async (device, args) => {
                calls.push(`install ${device} ${JSON.stringify(args)}`);
                held = job();
                return held;
            },
        },
    });
    await readAll(source);
    expect(await refusalOf(source.install({ listing: "gimp", place: "device:rog", source: "device", build: "linux" }))).toEqual({
        kind: "invalid",
        message: '"rog" runs Windows apps, not Linux ones.',
    });
    expect((await refusalOf(source.install({ listing: "krita", place: "device:rog", source: "device", build: "windows" }))).kind).toBe("unknown");
    const started = await source.install({ listing: "gimp", place: "device:rog", source: "device", build: "windows" });
    expect(started).toMatchObject({ id: "rog:job-1", op: "install", place: "device:rog", source: "device", listing: "gimp", name: "GIMP", mark: GIMP.mark, phase: "queued", fixable: false });
    expect(calls).toContain(`install rog ${JSON.stringify({ manager: "winget", package: "GIMP.GIMP", name: "GIMP", listing: "gimp" })}`);
    expect(published).toEqual(["apps"]);
    held = job({ phase: "download", progress: { done: 1024, total: 4096 }, updatedAt: "2026-12-21T10:00:05.000Z" });
    await until(() => published.length === 2);
    expect((await readAll(source)).state.jobs).toMatchObject([{ phase: "download", progress: { done: 1024, total: 4096 } }]);
    const readsBefore = calls.filter((call) => call === "installed rog").length;
    held = job({ phase: "done", app: "win-0123456789abcdef", updatedAt: "2026-12-21T10:00:09.000Z" });
    // Its end is published, and so is the reading after it, which shows what it installed.
    await until(() => published.length === 4 && calls.filter((call) => call === "installed rog").length === readsBefore + 1);
    expect((await readAll(source)).state.jobs).toMatchObject([{ id: "rog:job-1", phase: "done", key: "device:rog:win-0123456789abcdef" }]);
    // An hour on, its agent forgets it, and so does the view.
    held = undefined;
    await readAll(source);
    expect((await readAll(source)).state.jobs).toEqual([]);
});

test("a job waiting on the computer says where it is answered", async () => {
    const { source } = fixture({ machine: { installed: async () => ({ ...ROG_APPS, jobs: [job({ phase: "waiting", waiting: "elevation" })] }) } });
    await readAll(source);
    const { state } = await readAll(source);
    expect(state.jobs[0]).toMatchObject({ phase: "waiting", window: "Windows asks for an administrator's yes on rog's screen" });
});

test("an open that fails marks the app until it opens, and Fix hands it to an agent", async () => {
    let fails = true;
    const { source, started, start } = fixture({
        machine: {
            launch: async () => {
                if (fails) {
                    throw new AppRefusal("refused", "Could not start it: The system cannot find the file specified.");
                }
            },
        },
    });
    await readAll(source);
    const key = "device:rog:win-0123456789abcdef";
    expect((await refusalOf(source.open({ key }))).message).toBe("Could not start it: The system cannot find the file specified.");
    expect((await readAll(source)).state.installed[0]?.problem).toBe("Could not start it: The system cannot find the file specified.");
    const fixing = await source.fix?.({ key }, start, presser);
    expect(fixing?.conversation).toBe(started[0]?.id);
    expect(started[0]?.title).toBe("Fix opening GIMP 2.10.38 on rog");
    expect(started[0]?.brief).toContain("It failed with: Could not start it: The system cannot find the file specified.");
    fails = false;
    expect(await source.open({ key })).toEqual({ opens: "device" });
    expect((await readAll(source)).state.installed[0]?.problem).toBeUndefined();
    expect((await refusalOf(source.fix?.({ key }, start, presser) ?? Promise.resolve())).kind).toBe("invalid");
});

test("Fix on a failed job hands an agent its error and the end of its log, and the same install failing again is the same problem", async () => {
    const failed: DeviceAppJobRead = { ...job({ phase: "failed", error: "winget failed (exit 1603)." }), log: ["> winget.exe install --id GIMP.GIMP", "Installer failed with exit code: 1603"] };
    let failing = failed;
    const { source, started, start } = fixture({ machine: { job: async () => failing } });
    await readAll(source);
    expect(await source.fix?.({ job: { id: "rog:job-1", source: "device" } }, start, presser)).toEqual({ conversation: started[0]?.id ?? "" });
    expect(started[0]?.title).toBe("Fix installing GIMP on rog");
    expect(started[0]?.brief).toContain("It ended with: winget failed (exit 1603).");
    expect(started[0]?.brief).toContain("Installer failed with exit code: 1603");
    expect(started[0]?.brief).toContain('`app_job` with id "job-1"');
    // The agent's own try failed: a second Fix is about the same install, told how it stands now.
    failing = { ...failed, id: "job-2", error: "winget failed (exit 1618)." };
    await source.fix?.({ job: { id: "rog:job-2", source: "device" } }, start, presser);
    expect(started[1]?.id).toBe(started[0]?.id);
    expect(started[1]?.nudge).toContain("winget failed (exit 1618).");
    const running = fixture({ machine: { job: async () => ({ ...job({ phase: "install" }), log: [] }) } });
    expect((await refusalOf(running.source.fix?.({ job: { id: "rog:job-1", source: "device" } }, running.start, presser) ?? Promise.resolve())).kind).toBe("invalid");
});

test("removing and cancelling go to the computer by the app's and the job's own ids", async () => {
    const { source, calls } = fixture();
    await readAll(source);
    expect(await source.remove({ key: "device:rog:win-0123456789abcdef" })).toMatchObject({ id: "rog:job-2", op: "remove", key: "device:rog:win-0123456789abcdef" });
    await source.cancel({ id: "rog:job-2", source: "device" });
    expect(calls.filter((call) => !call.startsWith("installed"))).toEqual(["uninstall rog win-0123456789abcdef", "cancel rog job-2"]);
});
