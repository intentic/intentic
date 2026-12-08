import { CI_FLEET_STATUS_COMMAND } from "@intentic/sandbox-contract/schemas/ci-fleet";
import { type DeviceFacts, HOST_NATIVE_ENVIRONMENT } from "@intentic/sandbox-contract/schemas/hosts";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { ciRunnerRefusal, hostCallRoute, partlyConnectedRefusal } from "../host-call-route.js";

// ONE CARD, ONE COMPUTER, A SOCKET PER SIDE (2026-10-15). rog's Windows agent went away while its WSL agent stayed
// connected, and every call to rog was refused for two days, `in: "wsl:archlinux"` included. A call naming a side that
// is up goes to that side's own agent; anything else is told which sides are up and how to reach them.

const RECORDS = [
    { id: "rog", card: "rog", environment: HOST_NATIVE_ENVIRONMENT, machineId: "card:rog" },
    { id: "rog::wsl:archlinux", card: "rog", environment: "wsl:archlinux", machineId: "card:rog" },
    { id: "rog::wsl:ubuntu", card: "rog", environment: "wsl:ubuntu", machineId: "card:rog" },
    { id: "omen::wsl:archlinux", card: "omen", environment: "wsl:archlinux", machineId: "card:omen" },
];

const routeOver = (online: readonly string[]) =>
    hostCallRoute({
        hosts: unstubbed<Services["hosts"]>("hosts", { list: async () => RECORDS }),
        hostHub: unstubbed<Services["hostHub"]>("hostHub", { online: (id: string) => online.includes(id) }),
    });

const call = (args: Record<string, unknown>) => ({
    jsonrpc: "2.0" as const,
    id: 3,
    method: "tools/call",
    params: { name: "run_command", arguments: args },
});

test("a call naming an awake distro goes to that distro's own agent, without the crossing it no longer needs", async () => {
    const route = routeOver(["rog::wsl:archlinux"]);
    expect(await route("rog", call({ command: "uname -a", in: "wsl:archlinux", timeoutMs: 5000 }))).toEqual({
        id: "rog::wsl:archlinux",
        message: call({ command: "uname -a", timeoutMs: 5000 }),
    });
    // WSL's names are case-blind, so a model's spelling is too.
    expect(await route("rog", call({ command: "ls", in: "wsl:ArchLinux" }))).toMatchObject({ id: "rog::wsl:archlinux" });
});

// The minimal change: while the Windows side answers, a call crosses through it as it always did.
test("nothing is rerouted while the Windows side holds its socket", async () => {
    const route = routeOver(["rog", "rog::wsl:archlinux"]);
    expect(await route("rog", call({ command: "ls", in: "wsl:archlinux" }))).toBeUndefined();
});

test("a call naming no side, or one that is down, is told which sides are up and how to reach them", async () => {
    const route = routeOver(["rog::wsl:archlinux"]);
    const bare = await route("rog", call({ command: "dir" }));
    expect(bare).toEqual({ refusal: partlyConnectedRefusal("rog", ["wsl:archlinux"], undefined) });
    const asleep = await route("rog", call({ command: "ls", in: "wsl:ubuntu" }));
    expect(asleep).toEqual({ refusal: partlyConnectedRefusal("rog", ["wsl:archlinux"], "wsl:ubuntu") });
    // A tool with no crossing at all is refused the same way: only the Windows side serves it.
    expect(await route("rog", { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "screenshot", arguments: {} } })).toHaveProperty(
        "refusal",
    );
});

// rog's Windows agent slept while its WSL agent stayed up (2026-11-17): the sandbox reads went unanswered, though the
// distro's `ic` reads the same Docker engine. A stack's log is read from that engine too (2026-11-19).
test("an engine read naming no side goes to an awake distro, and a sandbox change or a stack list still waits for the Windows side", async () => {
    const route = routeOver(["rog::wsl:ubuntu"]);
    const read = (name: string) => ({ jsonrpc: "2.0" as const, id: 6, method: "tools/call", params: { name, arguments: { slug: "sandbox-a4ba63bf2aa5" } } });
    for (const name of ["list_sandboxes", "inspect_sandbox", "sandbox_logs", "diagnose_sandbox", "stack_logs"]) {
        expect(await route("rog", read(name))).toEqual({ id: "rog::wsl:ubuntu", message: read(name) });
    }
    expect(await route("rog", read("manage_sandbox"))).toHaveProperty("refusal");
    // A stack list names the answering side's own stacks folder, so it is not the same answer from a distro.
    expect(await route("rog", read("list_stacks"))).toHaveProperty("refusal");
    // While the Windows side answers, it serves them as it always did.
    expect(await routeOver(["rog", "rog::wsl:ubuntu"])("rog", read("list_sandboxes"))).toBeUndefined();
});

// Another card's distro is another computer, however its environment is spelled.
test("only the card's own sides count, and with none of them up the door's own offline answer stands", async () => {
    expect(await routeOver(["omen::wsl:archlinux"])("rog", call({ command: "ls", in: "wsl:archlinux" }))).toBeUndefined();
    expect(await routeOver([])("rog", call({ command: "ls", in: "wsl:archlinux" }))).toBeUndefined();
});

// The handshake and the tool list are answered for the card whatever its sides are doing.
test("only a tool call is routed", async () => {
    const route = routeOver(["rog::wsl:archlinux"]);
    expect(await route("rog", { jsonrpc: "2.0", id: 1, method: "tools/list" })).toBeUndefined();
    expect(await route("rog", { jsonrpc: "2.0", id: 1, method: "initialize" })).toBeUndefined();
});

test("the refusal names every side that is up, and the way into each", () => {
    expect(partlyConnectedRefusal("rog", ["wsl:archlinux"], undefined)).toBe(
        `"rog" (its Windows side) is not connected right now: its agent there is not running or cannot reach this sandbox. ` +
            `Its WSL side archlinux is: pass in: "wsl:archlinux" to run_command to run there. ` +
            `The engine reads (list_sandboxes, inspect_sandbox, sandbox_logs, diagnose_sandbox, stack_logs) are answered there too; every other tool reaches the Windows side only, so it waits until that side is back.`,
    );
    expect(partlyConnectedRefusal("rog", ["wsl:archlinux", "wsl:ubuntu"], "wsl:debian")).toBe(
        `Nothing on "rog" answers to in: "wsl:debian" right now, and its Windows side is not connected either: its agent there is not running or cannot reach this sandbox. ` +
            `Its WSL sides archlinux and ubuntu are: pass in: "wsl:archlinux" or in: "wsl:ubuntu" to run_command to run in one. ` +
            `The engine reads (list_sandboxes, inspect_sandbox, sandbox_logs, diagnose_sandbox, stack_logs) are answered there too; every other tool reaches the Windows side only, so it waits until that side is back.`,
    );
});

// Whoever stops a program, the computer says so back: a conversation's app_stop carries its id, whatever `by` it wrote.
test("an app_stop carries the conversation it comes from, to the side that serves it, and nothing else is touched", async () => {
    const stop = (args: Record<string, unknown>) => ({ jsonrpc: "2.0" as const, id: 5, method: "tools/call", params: { name: "app_stop", arguments: args } });
    const route = routeOver(["rog"]);
    expect(await route("rog", stop({ id: "local-server-9639d9", by: "the owner" }), { conversationId: "coral-maple-kmq3" })).toEqual({
        id: "rog",
        message: stop({ id: "local-server-9639d9", by: "app_stop from conversation coral-maple-kmq3" }),
    });
    expect(await route("rog", stop({ id: "x-123456" }))).toEqual({ id: "rog", message: stop({ id: "x-123456", by: "app_stop from an agent" }) });
    expect(await route("rog", call({ command: "ls" }), { conversationId: "coral-maple-kmq3" })).toBeUndefined();
});

// A WINDOWS COMPUTER'S CI RUNNERS ARE ITS DISTRO'S (2026-12-08). The runners are systemd units inside a WSL distro, and
// every ci_runners call to omen was answered by its Windows agent with "ask that side of this computer", which no tool
// could do: none of them takes an `in`.
const facts = (os: string): DeviceFacts => ({ os, arch: "x64", shell: "pwsh", home: "/home/a", roots: [] });
const WINDOWS: DeviceFacts = { ...facts("Windows 11 Pro 24H2"), wslDistros: ["archlinux", "ubuntu", "docker-desktop"] };

const runnerRoute = (online: readonly string[], said: DeviceFacts = WINDOWS) =>
    hostCallRoute({
        hosts: unstubbed<Services["hosts"]>("hosts", { list: async () => RECORDS }),
        hostHub: unstubbed<Services["hostHub"]>("hostHub", {
            online: (id: string) => online.includes(id),
            state: () => ({ online: online.includes("rog"), facts: said }),
        }),
    });

const runners = (name: string, args: Record<string, unknown> = {}) => ({ jsonrpc: "2.0" as const, id: 7, method: "tools/call", params: { name, arguments: args } });

test("a ci_runner call to a Windows card goes to its one connected distro, whether or not the Windows side is up", async () => {
    for (const online of [["rog", "rog::wsl:ubuntu"], ["rog::wsl:ubuntu"]]) {
        const route = runnerRoute(online);
        expect(await route("rog", runners("ci_runners"))).toEqual({ id: "rog::wsl:ubuntu", message: runners("ci_runners") });
        expect(await route("rog", runners("ci_runner_logs", { name: "omen-1", tail: 20 }))).toEqual({
            id: "rog::wsl:ubuntu",
            message: runners("ci_runner_logs", { name: "omen-1", tail: 20 }),
        });
    }
});

test("with several distros connected, `in` picks one and is dropped on the way; without it the agent is asked which", async () => {
    const route = runnerRoute(["rog", "rog::wsl:archlinux", "rog::wsl:ubuntu"]);
    expect(await route("rog", runners("ci_runner_action", { name: "omen-1", op: "drain", in: "wsl:ArchLinux" }))).toEqual({
        id: "rog::wsl:archlinux",
        message: runners("ci_runner_action", { name: "omen-1", op: "drain" }),
    });
    // The bare distro name is the same distro.
    expect(await route("rog", runners("ci_runners", { in: "ubuntu" }))).toMatchObject({ id: "rog::wsl:ubuntu" });
    expect(await route("rog", runners("ci_runners"))).toEqual({
        refusal:
            `"rog" is a Windows computer: its CI runners are systemd units inside one of its WSL distros, and only that distro's own agent can answer ci_runners. ` +
            `More than one of them is connected (archlinux and ubuntu): pass in: "wsl:archlinux" or in: "wsl:ubuntu" to ci_runners to say which.`,
    });
    expect(await route("rog", runners("ci_runners", { in: "wsl:debian" }))).toEqual({
        refusal: ciRunnerRefusal("rog", "ci_runners", { connected: ["wsl:archlinux", "wsl:ubuntu"], distros: [], named: "wsl:debian" }),
    });
});

test("with no distro connected, the refusal names the card's distros and the run_command that reads the same fleet", async () => {
    expect(await runnerRoute(["rog"])("rog", runners("ci_runners"))).toHaveProperty(
        "refusal",
        `"rog" is a Windows computer: its CI runners are systemd units inside one of its WSL distros, and only that distro's own agent can answer ci_runners. ` +
            `None of its distros has an agent connected to this sandbox right now; its distros are archlinux and ubuntu. ` +
            `Read the runners through its Windows side instead: run_command with in: "wsl:archlinux" (or another of its distros: ubuntu) and the command \`${CI_FLEET_STATUS_COMMAND}\` ` +
            `prints what ci_runners would. Starting, stopping or reading a runner's logs needs that distro's agent connected.`,
    );
    // Engine distros are not the user's; an agent older than wslDistros still has its enrolled distros named.
    expect(await runnerRoute(["rog"], facts("Windows 11 Pro"))("rog", runners("ci_runners"))).toHaveProperty(
        "refusal",
        expect.stringContaining("its distros are archlinux and ubuntu."),
    );
    // With nothing of the computer up, the door's own "not connected" stands.
    expect(await runnerRoute([])("rog", runners("ci_runners"))).toBeUndefined();
});

test("a ci_runner call to a computer that is not Windows, or to a distro's own connection, is left alone", async () => {
    // A server with no distro enrolled whose agent says it is Linux answers its own runners.
    expect(await runnerRoute(["radarsu-server"], facts("Arch Linux"))("radarsu-server", runners("ci_runners"))).toBeUndefined();
    expect(await runnerRoute(["rog::wsl:ubuntu"])("rog::wsl:ubuntu", runners("ci_runners"))).toBeUndefined();
    // Any other tool to the Windows side is not touched by it.
    expect(await runnerRoute(["rog", "rog::wsl:ubuntu"])("rog", runners("screenshot"))).toBeUndefined();
});
