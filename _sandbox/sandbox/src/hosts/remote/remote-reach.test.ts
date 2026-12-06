import { remoteContract } from "@intentic/sandbox-contract/contracts/remote.contract";
import { newSealKeyPair, newSignKeyPair } from "@intentic/sandbox-contract/keyring-seal";
import { adminGrantHolds, SignedAdminRunGrantSchema } from "@intentic/sandbox-contract/policy/admin/admin-grant";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import type { ReachFixInput, ReachFixResult, ReachPlan } from "@intentic/sandbox-contract/schemas/host-reach";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { unstubbed } from "@intentic/testing";
import { pino } from "pino";
import { proven, routesClient } from "../../harness/route-client.testing.js";
import type { HostClient, HostHub } from "../host-peer.js";
import { createRemoteRoutes } from "./remote.routes.js";

const DEVICE = "rog";
const CHECK = "auto-sign-in";
const COMMAND = "Set-DemoReach -AutomaticSignIn";
const PASSWORD = "a-test-only passphrase";
const FACTS = { hostname: DEVICE, os: "Windows", arch: "x64", shell: "pwsh", home: "C:\\Users\\test", roots: [] };

interface AgentOptions {
    readonly adminRun?: boolean;
    readonly offline?: boolean;
    readonly old?: boolean;
    readonly viewer?: boolean;
    readonly plan?: Partial<ReachPlan>;
    readonly fix?: (input: ReachFixInput) => Promise<ReachFixResult>;
}

const setup = (options: AgentOptions = {}) => {
    const recorded: AuditEvent[] = [];
    const lines: string[] = [];
    const logger = pino(
        { level: "trace" },
        {
            write: (line) => {
                lines.push(line);
            },
        },
    );
    const pairs = { sign: newSignKeyPair(), seal: newSealKeyPair() };
    const order: string[] = [];
    const received: ReachFixInput[] = [];
    const agent = unstubbed<HostClient>("reach agent", {
        reachPlan: async ({ checks }) => {
            order.push("plan");
            expect(checks).toEqual([CHECK]);
            return { plan: "planned", adminCommand: COMMAND, needsPassword: true, skipped: [], ...options.plan };
        },
        reachFix: async (input) => {
            order.push("fix");
            received.push(input);
            return options.fix === undefined ? { outcomes: [{ id: CHECK, done: true }], elevation: "service" } : await options.fix(input);
        },
    });
    const features = options.old === true ? [] : options.adminRun === false ? ["reach"] : ["reach", "admin-run"];
    let facts: DeviceFacts = { ...FACTS, features };
    const hostHub = unstubbed<HostHub>("reach hub", {
        client: () => (options.offline === true ? undefined : agent),
        offline: () => '"rog" is offline. Wake it and try again.',
        state: () => ({ facts, online: options.offline !== true }),
        refresh: async (id) => {
            order.push("describe");
            expect(id).toBe(DEVICE);
            facts = { ...facts, reach: { at: 1, checks: [{ id: CHECK, state: "ok", text: "Automatic sign-in is on." }] } };
        },
    });
    type RouteServices = Parameters<typeof createRemoteRoutes>[0];
    const router = createRemoteRoutes({
        hostHub,
        sandboxKeyringKeys: { pairs: async () => pairs, publicKeys: async () => ({ sign: pairs.sign.publicKey, seal: pairs.seal.publicKey }) },
        audit: unstubbed<RouteServices["audit"]>("audit", { record: (event) => void recorded.push(event) }),
        logger,
        auth: unstubbed<NonNullable<RouteServices["auth"]>>("auth", {}),
        remoteAccess: unstubbed<RouteServices["remoteAccess"]>("remote access", {}),
    });
    const client = routesClient(remoteContract, router, proven("member@example.test", options.viewer === true ? "viewer" : "maintainer"));
    return { client, recorded, lines, order, received, hostHub, sign: pairs.sign };
};

test("the HTTP fix plans with the agent, signs its exact command, and re-reads the device", async () => {
    const env = setup();
    expect(await env.client.fixReach({ device: DEVICE, checks: [CHECK], password: PASSWORD })).toEqual({
        outcomes: [{ id: CHECK, done: true }],
        elevation: "service",
    });
    expect(env.order).toEqual(["plan", "fix", "describe"]);
    expect(env.hostHub.state(DEVICE).facts?.reach?.checks[0]?.state).toBe("ok");
    const [input] = env.received;
    expect(input).toMatchObject({ plan: "planned", password: PASSWORD });
    const grant = SignedAdminRunGrantSchema.parse(JSON.parse(input?.grant ?? "{}"));
    expect(adminGrantHolds(env.sign.publicKey, grant, COMMAND, Date.now())).toBe(true);
    expect(adminGrantHolds(env.sign.publicKey, grant, `${COMMAND} other`, Date.now())).toBe(false);
    expect(env.recorded).toMatchObject([{ target: DEVICE, details: { checks: [CHECK], outcome: "done", outcomes: [{ id: CHECK, done: true }] } }]);
    expect(JSON.stringify([env.recorded, env.lines])).not.toContain(PASSWORD);
});

test("a missing password is refused before the agent can apply the plan", async () => {
    const env = setup();
    await expect(env.client.fixReach({ device: DEVICE, checks: [CHECK] })).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining("password"),
    });
    expect(env.order).toEqual(["plan"]);
    expect(env.recorded).toMatchObject([{ outcome: "failed", details: { checks: [CHECK] } }]);
});

test("a device without administrator runs receives no grant and a request failure cannot echo its password", async () => {
    const env = setup({
        adminRun: false,
        fix: async ({ password }) => {
            throw new Error(`Device call failed with input: ${password}`);
        },
    });
    await expect(env.client.fixReach({ device: DEVICE, checks: [CHECK], password: PASSWORD })).rejects.toMatchObject({
        code: "CONFLICT",
        message: "The computer did not confirm the changes. Check its settings before trying again.",
    });
    expect(env.received[0]?.grant).toBeUndefined();
    expect(JSON.stringify([env.recorded, env.lines])).not.toContain(PASSWORD);
});

test("viewer, offline, and older agents cannot plan a fix", async () => {
    const cases = [
        { options: { viewer: true }, code: "FORBIDDEN", message: "Full access" },
        { options: { offline: true }, code: "CONFLICT", message: "Wake it" },
        { options: { old: true }, code: "CONFLICT", message: "Update that device's agent" },
    ];
    for (const { options, code, message } of cases) {
        const env = setup(options);
        await expect(env.client.fixReach({ device: DEVICE, checks: [CHECK] })).rejects.toMatchObject({
            code,
            message: expect.stringContaining(message),
        });
        expect(env.order).toEqual([]);
    }
});

test("the result preserves skipped reasons and strips sensitive device errors", async () => {
    const skipped = setup({
        plan: { needsPassword: false, skipped: [{ id: CHECK, why: "Automatic sign-in is already on." }] },
        fix: async () => ({ outcomes: [] }),
    });
    expect(await skipped.client.fixReach({ device: DEVICE, checks: [CHECK] })).toMatchObject({
        outcomes: [{ id: CHECK, done: false, error: "Automatic sign-in is already on." }],
    });

    const env = setup({ fix: async () => ({ outcomes: [{ id: CHECK, done: false, error: `Windows rejected ${PASSWORD}` }] }) });
    const result = await env.client.fixReach({ device: DEVICE, checks: [CHECK], password: PASSWORD });
    expect(result.outcomes).toEqual([{ id: CHECK, done: false, error: "The computer could not apply this setting." }]);
    expect(JSON.stringify([env.recorded, env.lines])).not.toContain(PASSWORD);
});
