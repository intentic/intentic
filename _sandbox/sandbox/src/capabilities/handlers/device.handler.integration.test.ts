import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { type Capability, deviceScopesOn } from "@intentic/sandbox-contract/schemas/capabilities";
import { stubEnv } from "@intentic/testing/bun";
import { fileInstalls, grantFiles } from "../../hosts/enrollment/file-access.js";
import { fileStandingKeys } from "../../hosts/enrollment/standing-keys.js";
import { authorizedKeyLine } from "../../hosts/mirror/mirror-key.js";
import { report, steps } from "../../hosts/os-usage/usage.testing.js";
import { fileUsageStore } from "../../hosts/os-usage/usage-store.js";
import { HOST_PEER } from "../../hosts/host-peer.js";
import { createPeerHub, type PeerClient } from "../../peers/peer-hub.js";
import { filePeerStore } from "../../peers/peer-store.js";
import { readWorkspaceFile, removeWorkspacePath, writeWorkspaceFile } from "../../workspace/files/workspace-files.js";
import type { CapabilityCtx } from "../capability.js";
import { deviceHandler, refreshDeviceSkill } from "./device.handler.js";
import { DEVICE_REFERENCES, hostToolsNote } from "./host-skills.js";

// The real first-party `devices` extension provides each OS pack; the tool surface it wraps is core.
const EXTENSIONS_DIR = join(repoRoot(import.meta.url), "_extensions");

interface TempCtxOptions {
    // The workspace, to act twice on one skill.
    readonly root?: string;
    readonly cards?: readonly Capability[];
    // What the machine said of itself at its last connect; absent for one that has not connected.
    readonly facts?: object;
}

// A ctx exposing only what deviceHandler touches. The machine is never enrolled here, which is the pre-Connect
// state every add starts in: enrolling one needs a real socket from a real device.
const tempCtx = ({ root = mkdtempSync(join(tmpdir(), "host-cap-")), cards = [], facts }: TempCtxOptions = {}): { ctx: CapabilityCtx; root: string } => {
    const ctx = {
        workspace: { root },
        files: { write: writeWorkspaceFile, read: readWorkspaceFile, remove: removeWorkspacePath },
        capabilities: { list: async () => cards },
        extensionsDir: EXTENSIONS_DIR,
        historyRoot: mkdtempSync(join(tmpdir(), "cap-history-")),
        hosts: { enrolled: async () => false },
        standingKeys: fileStandingKeys(mkdtempSync(join(tmpdir(), "cap-history-"))),
        osUsage: fileUsageStore(mkdtempSync(join(tmpdir(), "cap-history-"))),
        hostHub: { online: () => facts !== undefined, state: () => (facts === undefined ? { online: false } : { online: true, facts }) },
    } as unknown as CapabilityCtx;
    return { ctx, root };
};

const laptop: Capability = {
    id: "my-laptop",
    kind: "device",
    config: { ...deviceScopesOn(["shell", "screen"]), platform: "windows" },
};
const skillPath = (root: string): string => join(root, ".agents", "skills", "my-laptop", "SKILL.md");

const drain = async (gen: AsyncGenerator<unknown>): Promise<void> => {
    for await (const _ of gen) {
        // consume the apply frames
    }
};

test("apply installs the contributed OS pack with the core tools note and this instance's name", async () => {
    const { ctx, root } = tempCtx();
    expect(await deviceHandler.status(ctx, "my-laptop", laptop.config)).toEqual({ state: "inactive" });

    await drain(deviceHandler.apply(ctx, "my-laptop", laptop.config));

    const skill = await readWorkspaceFile(skillPath(root));
    // The pack is the OS half (PowerShell here); `${tools}` is the core half, and `${id}` names the `device` every
    // tool takes for this machine, so the examples are copy-pasteable rather than illustrative.
    expect(skill).toMatch(/Windows/i);
    expect(skill).toContain("mcp__devices__run_command");
    expect(skill).toContain('`device: "my-laptop"`');
    expect(skill).toContain("name: my-laptop");
    expect(skill).not.toContain("${tools}");
    expect(skill).not.toContain("${id}");
    // Added but never connected: the user's next action is running the one-liner over there, and the entry says so.
    expect(await deviceHandler.status(ctx, "my-laptop", laptop.config)).toEqual({
        state: "pending",
        detail: "click Connect and run the one-liner on that device",
    });
});

test("every file the note sends an agent to is one the image ships, and what they hold is in no computer's own skill", () => {
    const os = { intenticOs: { name: "intentic-os", edition: "server", version: "1", channel: "stable" } } as Parameters<typeof hostToolsNote>[0];
    const note = hostToolsNote(os);
    const named = [...new Set([...note.matchAll(/`(?:[^`\s]*\/)?(device-[a-z-]+\.md)`/gu)].map((match) => match[1] ?? ""))].toSorted();
    expect(named).toEqual(["device-android.md", "device-gpu-page.md", "device-intentic-os.md", "device-programs.md", "device-screen.md"]);
    const shipped = join(repoRoot(import.meta.url), "_sandbox/sandbox/seed-skills", DEVICE_REFERENCES.slice("/root/.claude/skills/".length));
    for (const file of named) {
        expect(existsSync(join(shipped, file)), file).toBe(true);
        const headings = readFileSync(join(shipped, file), "utf8").match(/^#+ .+$/gmu) ?? [];
        expect(headings.filter((heading) => note.includes(heading)), file).toEqual([]);
    }
});

// (2026-10-13) An Intentic OS box says so in its facts at connect, usually long after its card was applied: its skill
// gains the steward's section then, and only from the side that speaks for the card.
describe("a device on Intentic OS", () => {
    const box: Capability = { id: "my-laptop", kind: "device", config: { ...laptop.config, platform: "linux", sandboxes: "on" } };
    const OS_FACTS = {
        os: "Intentic OS 2026.10.13.0 (kernel 6.11)",
        arch: "x64",
        shell: "/bin/bash",
        home: "/var/home/intentic",
        roots: [],
        intenticOs: { name: "intentic-os", edition: "server", version: "2026.10.13.0", channel: "stable" },
    };

    test("its connect writes the section in, once", async () => {
        const { ctx, root } = tempCtx({ cards: [box] });
        const online = tempCtx({ root, cards: [box], facts: OS_FACTS }).ctx;
        await drain(deviceHandler.apply(ctx, "my-laptop", box.config));
        expect(await refreshDeviceSkill(online, "my-laptop")).toBe(true);
        const skill = await readWorkspaceFile(skillPath(root));
        expect(skill).toContain("## This device is an Intentic OS box, and you may be its steward");
        // The rest of the note is all still there, around it.
        expect(skill).toContain("mcp__devices__run_command");
        // The same facts again change nothing, so a reconnect does not rewrite the file.
        expect(await refreshDeviceSkill(online, "my-laptop")).toBe(false);
        // An apply while it is connected keeps the section.
        await drain(deviceHandler.apply(online, "my-laptop", box.config));
        expect(await readWorkspaceFile(skillPath(root))).toContain("Intentic OS box");
    });

    test("a Windows PC installed anew as one keeps its card, which says Linux from then on", async () => {
        const { ctx, root } = tempCtx({ cards: [laptop] });
        await drain(deviceHandler.apply(ctx, "my-laptop", laptop.config));
        const stored: Capability[] = [];
        const { ctx: online } = tempCtx({ root, cards: [laptop], facts: OS_FACTS });
        const capabilities = { ...online.capabilities, upsert: async (card: Capability) => void stored.push(card) };

        expect(await refreshDeviceSkill({ ...online, capabilities }, "my-laptop")).toBe(true);
        expect(stored).toEqual([{ ...laptop, config: { ...laptop.config, platform: "linux" } }] as Capability[]);
        expect(await readWorkspaceFile(skillPath(root))).toContain("ydotool");
    });
});

test("an OS with no installed pack is refused rather than writing an empty skill", async () => {
    const { ctx, root } = tempCtx();
    await expect(drain(deviceHandler.apply(ctx, "my-laptop", { ...laptop.config, platform: "plan9" }))).rejects.toThrow(/plan9/);
    expect(await readWorkspaceFile(skillPath(root))).toBeUndefined();
});

// A machine with its Windows side and a WSL distro paired, beside two enrollments that are NOT its: a card whose
// name merely starts the same, and another machine's distro. Real enrollment store on a temp /history; a hub that
// records which sockets it was told to cut.
const pairedMachine = async () => {
    const hosts = filePeerStore(mkdtempSync(join(tmpdir(), "cap-history-")), HOST_PEER.store);
    const tokens = new Map<string, string>();
    for (const id of ["rog", "rog::wsl:archlinux", "rogue", "omen::wsl:archlinux"]) {
        // each enrollment rewrites the file whole
        const enrolled = await hosts.enroll(hosts.mintPairing(id).token);
        tokens.set(id, enrolled?.token ?? "");
    }
    // A real hub, with the Windows side and its distro holding a socket each: what a rename must not cut.
    const hub = createPeerHub<PeerClient<unknown, unknown>, { version: string }, unknown, unknown>(HOST_PEER.hub, { warn: () => {} });
    const closed: string[] = [];
    for (const id of ["rog", "rog::wsl:archlinux"]) {
        const client: PeerClient<unknown, unknown> = { describe: async () => ({}), ping: async () => ({}), mcp: async () => ({ from: id }) };
        hub.attach(id, { client, close: (_code, reason) => void closed.push(`${id}: ${reason}`), announced: { version: "1.0.0" } });
    }
    const disconnected: string[] = [];
    const hostHub = {
        online: hub.online,
        rekey: hub.rekey,
        disconnect: (id: string, reason: string) => {
            disconnected.push(id);
            hub.disconnect(id, reason);
        },
    };
    const ctx = { ...tempCtx().ctx, hosts, hostHub } as unknown as CapabilityCtx;
    const ids = async (): Promise<string[]> => (await hosts.list()).map((peer) => peer.id).toSorted();
    return { ctx, hosts, hub, tokens, closed, disconnected, ids };
};

test("removing a device revokes every OS install it holds, and nothing that merely shares a prefix", async () => {
    const { ctx, disconnected, ids } = await pairedMachine();

    await deviceHandler.remove?.(ctx, "rog", laptop.config);

    // The WSL side left behind was a live key no card listed: exactly how rog::wsl and omen::wsl outlived their
    // cards' removal and re-attached, unasked, when a card of the same name came back.
    expect(await ids()).toEqual(["omen::wsl:archlinux", "rogue"]);
    expect(disconnected).toEqual(["rog", "rog::wsl:archlinux"]);
});

test("renaming a device carries every OS install to the new name, each keeping its own key and its live socket", async () => {
    const { ctx, hosts, hub, tokens, closed, disconnected, ids } = await pairedMachine();

    await deviceHandler.rename.carry?.(ctx, "rog", "desk", laptop.config);

    expect(await ids()).toEqual(["desk", "desk::wsl:archlinux", "omen::wsl:archlinux", "rogue"]);
    // No re-pairing: the distro's own token now answers to the new name.
    expect(await hosts.verify(tokens.get("rog::wsl:archlinux") ?? "")).toEqual({ kind: "enrolled", id: "desk::wsl:archlinux", card: "desk" });
    // The name is a label: nothing was cut, and each side answers under its new id through the socket it already held.
    expect(disconnected).toEqual([]);
    expect(closed).toEqual([]);
    expect(hub.connected().toSorted()).toEqual(["desk", "desk::wsl:archlinux"]);
    expect(await hub.mcp("desk::wsl:archlinux", {})).toEqual({ from: "rog::wsl:archlinux" });
    for (const id of hub.connected()) {
        hub.disconnect(id, "test over");
    }
});

// (2026-10-05) A device card's computers also sync with this sandbox, through a key that removing the card used to leave
// authorized under no card at all. It is on the same record now, so it goes with the card, and nobody else's does.
test("removing a card revokes the desktop-sync keys of the computers it held, and no other's", async () => {
    const home = mkdtempSync(join(tmpdir(), "card-sync-home-"));
    stubEnv("HOME", home);
    const { ctx, hosts } = await pairedMachine();
    for (const [id, machineId] of [["rog", "m-rog-0001"], ["rog::wsl:archlinux", "m-rog-0001"], ["rogue", "m-rogue-0001"]] as const) {
        await hosts.amend(id, { machineId });
    }
    await grantFiles({ hosts }, { key: "ssh-ed25519 AAAArog ROG", mode: "sync" }, { machineId: "m-rog-0001", environment: "native" });
    await grantFiles({ hosts }, { key: "ssh-ed25519 AAAArogwsl ROG", mode: "mirror" }, { machineId: "m-rog-0001", environment: "wsl:archlinux" });
    await grantFiles({ hosts }, { key: "ssh-ed25519 AAAArogue rogue", mode: "mirror" }, { machineId: "m-rogue-0001", environment: "native" });

    await deviceHandler.remove?.(ctx, "rog", {});

    expect((await fileInstalls({ hosts })).map(({ sync }) => sync.machine)).toEqual(["rogue"]);
    expect(readFileSync(join(home, ".ssh", "authorized_keys"), "utf8")).toBe(`${authorizedKeyLine({ key: "ssh-ed25519 AAAArogue rogue", mode: "mirror" })}\n`);
});

// (2026-12-25) What a computer connects with after its system was installed anew is the card's: it goes by the card's name
// wherever that goes, and a card made later under an old name is not opened by it.
test("a card's standing key follows its new name and goes with the card", async () => {
    const { ctx } = await pairedMachine();
    const key = await ctx.standingKeys.mint("rog");
    await deviceHandler.rename.carry?.(ctx, "rog", "desk", laptop.config);
    expect(await ctx.standingKeys.find(key)).toEqual({ card: "desk", several: false });
    await deviceHandler.remove?.(ctx, "desk", laptop.config);
    expect(await ctx.standingKeys.find(key)).toBeUndefined();
});

test("what was kept of a computer's use follows its card's new name and goes with the card", async () => {
    const { ctx } = await pairedMachine();
    const usage = fileUsageStore(mkdtempSync(join(tmpdir(), "cap-history-")));
    const at = Date.now() - 60 * 60_000;
    await usage.take("rog", report(steps(at, 1)));
    const kept = { ...ctx, osUsage: usage };
    await deviceHandler.rename.carry?.(kept, "rog", "desk", laptop.config);
    expect((await usage.span("desk"))?.since).toBe(at);
    await deviceHandler.remove?.(kept, "desk", laptop.config);
    expect(await usage.span("desk")).toBeUndefined();
});
