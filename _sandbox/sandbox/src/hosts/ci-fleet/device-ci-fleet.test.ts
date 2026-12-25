import { registerDeviceCiRunner, removeDeviceCiRunner } from "../../ci/fleet/runner-registration.js";
import { deviceCiFleet, deviceCiRunnerLogs, deviceCiRunnerOp } from "./device-ci-fleet.js";
import { FLEET, FLEET_DEVICE, fleetDevice, MINTED, RUNNER } from "./device-ci-fleet.testing.js";

// The CI runner routes' relay to a computer's own tools, and the GitHub tokens a removal mints: what reaches the
// machine and GitHub, and how each way a call can end reads to the Pipelines view. A registration resolves a workspace
// repository's remote on disk, so it is device-ci-fleet.integration.test.ts's.

// The fleet for `ci_runners`, and a plain sentence for every other tool.
const answering = (said = "done") => async (call: { tool: string }) => ({ text: call.tool === "ci_runners" ? JSON.stringify(FLEET) : said });

const everyCall = ({ services, fetchFn }: ReturnType<typeof fleetDevice>) => [
    () => deviceCiFleet(services, FLEET_DEVICE),
    () => deviceCiRunnerOp(services, { id: FLEET_DEVICE, name: RUNNER.name, op: "drain" }),
    () => deviceCiRunnerLogs(services, { id: FLEET_DEVICE, name: RUNNER.name }),
    () => registerDeviceCiRunner(services, { id: FLEET_DEVICE, repo: "web", name: "radarsu-worker-4", labels: ["self-hosted"] }, fetchFn),
    () => removeDeviceCiRunner(services, { id: FLEET_DEVICE, name: RUNNER.name }, fetchFn),
];

test.each([{ online: false }, { features: ["stacks", "programs"] }])("a computer that cannot be asked about runners (%p) is refused before it or GitHub is asked anything", async (over) => {
    const device = fleetDevice(over);
    for (const call of everyCall(device)) {
        await expect(call()).rejects.toMatchObject({ code: "CONFLICT" });
    }
    expect([device.tools, device.mints]).toEqual([[], []]);
});

test("the machine's refusal reaches the view as FORBIDDEN, in the machine's own words, and an unreadable fleet as a bad gateway", async () => {
    const said = 'CI runners need "Run commands" switched on for this sandbox on omen.';
    const { services } = fleetDevice({ tool: async () => ({ text: said, refused: true }) });
    await expect(deviceCiFleet(services, FLEET_DEVICE)).rejects.toMatchObject({ code: "FORBIDDEN", message: said });
    await expect(deviceCiRunnerOp(services, { id: FLEET_DEVICE, name: RUNNER.name, op: "stop" })).rejects.toMatchObject({ code: "FORBIDDEN", message: said });
    const garbled = fleetDevice({ tool: async () => ({ text: "systemctl: command not found" }) });
    await expect(deviceCiFleet(garbled.services, FLEET_DEVICE)).rejects.toMatchObject({ code: "BAD_GATEWAY" });
});

test("each call reaches the machine's tool with just its inputs and answers what the machine said", async () => {
    const { services, tools } = fleetDevice({ tool: answering("said") });
    expect(await deviceCiFleet(services, FLEET_DEVICE)).toEqual(FLEET);
    expect(await deviceCiRunnerOp(services, { id: FLEET_DEVICE, name: RUNNER.name, op: "drain" })).toEqual({ said: "said" });
    expect(await deviceCiRunnerLogs(services, { id: FLEET_DEVICE, name: RUNNER.name })).toEqual({ text: "said" });
    await deviceCiRunnerLogs(services, { id: FLEET_DEVICE, name: RUNNER.name, tail: 50 });
    expect(tools.map(({ tool, args }) => [tool, args])).toEqual([
        ["ci_runners", {}],
        ["ci_runner_action", { name: RUNNER.name, op: "drain" }],
        ["ci_runner_logs", { name: RUNNER.name }],
        ["ci_runner_logs", { name: RUNNER.name, tail: 50 }],
    ]);
});

test("a link that fails under the call is a bad gateway, said as what it means for the call", async () => {
    const { services } = fleetDevice({
        tool: async () => {
            throw new Error("WebSocket is not open: readyState 3 (CLOSED)");
        },
    });
    await expect(deviceCiRunnerOp(services, { id: FLEET_DEVICE, name: RUNNER.name, op: "restart" })).rejects.toMatchObject({
        code: "BAD_GATEWAY",
        message: expect.stringContaining("may or may not have finished"),
    });
    // A read the machine lists as read-only changed nothing, and is said to be safe to make again.
    await expect(deviceCiRunnerLogs(services, { id: FLEET_DEVICE, name: RUNNER.name })).rejects.toMatchObject({
        code: "BAD_GATEWAY",
        message: expect.stringContaining("safe to call again"),
    });
});

test("a removal mints a removal token for the repository the runner is registered to, and hands it to the machine alone", async () => {
    const device = fleetDevice({ tool: answering("radarsu-worker-3 removed from acme/web and from this computer.") });
    expect(await removeDeviceCiRunner(device.services, { id: FLEET_DEVICE, name: RUNNER.name }, device.fetchFn)).toEqual({
        said: "radarsu-worker-3 removed from acme/web and from this computer.",
    });
    expect(device.mints).toEqual([
        { url: "https://api.github.com/repos/acme/web/actions/runners/remove-token", method: "POST", authorization: "Bearer ghp_connection" },
    ]);
    expect(device.tools.map(({ tool, args }) => ({ tool, args }))).toEqual([
        { tool: "ci_runners", args: {} },
        { tool: "ci_runner_remove", args: { name: RUNNER.name, token: MINTED } },
    ]);
});

test("an organisation's runner has its removal token minted for the organisation", async () => {
    const fleet = { ...FLEET, runners: [{ ...RUNNER, url: "https://github.com/acme" }] };
    const device = fleetDevice({ tool: async (call) => ({ text: call.tool === "ci_runners" ? JSON.stringify(fleet) : "removed" }) });
    await removeDeviceCiRunner(device.services, { id: FLEET_DEVICE, name: RUNNER.name }, device.fetchFn);
    expect(device.mints.map(({ url }) => url)).toEqual(["https://api.github.com/orgs/acme/actions/runners/remove-token"]);
});

test("a removal of a runner the computer does not have, or one that names no registration, mints nothing", async () => {
    const device = fleetDevice({ tool: answering() });
    await expect(removeDeviceCiRunner(device.services, { id: FLEET_DEVICE, name: "nobody" }, device.fetchFn)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const { url: _url, ...unregistered } = RUNNER;
    const bare = fleetDevice({ tool: async () => ({ text: JSON.stringify({ ...FLEET, runners: [unregistered] }) }) });
    await expect(removeDeviceCiRunner(bare.services, { id: FLEET_DEVICE, name: RUNNER.name }, bare.fetchFn)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect([...device.mints, ...bare.mints]).toEqual([]);
});

test("no GitHub connection, or a token GitHub refuses, is FORBIDDEN, and the machine is not asked to remove", async () => {
    const answered = (status: number, message: string) => async () => new Response(JSON.stringify({ message }), { status });
    for (const [over, said] of [
        [{ github: false }, "connect GitHub"],
        [{ mint: answered(403, "Resource not accessible by integration") }, "needs admin on acme/web"],
        // As GitHub hides what a token may not read.
        [{ mint: answered(404, "Not Found") }, "needs admin on acme/web"],
        [{ mint: answered(401, "Bad credentials") }, "reconnect GitHub"],
    ] as const) {
        const device = fleetDevice({ tool: answering(), ...over });
        await expect(removeDeviceCiRunner(device.services, { id: FLEET_DEVICE, name: RUNNER.name }, device.fetchFn)).rejects.toMatchObject({
            code: "FORBIDDEN",
            message: expect.stringContaining(said),
        });
        expect(device.tools.map(({ tool }) => tool)).toEqual(["ci_runners"]);
    }
    const empty = fleetDevice({ tool: answering(), mint: async () => new Response("{}", { status: 201 }) });
    await expect(removeDeviceCiRunner(empty.services, { id: FLEET_DEVICE, name: RUNNER.name }, empty.fetchFn)).rejects.toMatchObject({ code: "BAD_GATEWAY" });
});
