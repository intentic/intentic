import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostConnectionKey } from "@intentic/sandbox-contract/schemas/hosts";
import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import type { Presented } from "../../peers/enrollment.js";
import { usageRawRoutes } from "./usage.routes.js";
import { fileUsageStore } from "./usage-store.js";
import { DAY, EVENING, HOUR, MINUTE, report, steps } from "./usage.testing.js";

const PATH = "/system/hosts/os-usage";
const TOKENS = new Map<string, Presented>([
    ["iht_jurek", { kind: "enrolled", id: "jurek", card: "jurek" }],
    ["iht_distro", { kind: "enrolled", id: hostConnectionKey("rog", "wsl:arch"), card: "rog" }],
]);

const setUp = async () => {
    const osUsage = fileUsageStore(await mkdtemp(join(tmpdir(), "os-usage-routes-")), () => EVENING + HOUR);
    const routes = usageRawRoutes({
        hosts: unstubbed("hosts", { verify: async (token: string) => TOKENS.get(token) ?? { kind: "unknown" } }),
        osUsage,
    });
    const app = new Hono();
    app.get(PATH, routes["GET /system/hosts/os-usage"]);
    app.post(PATH, routes["POST /system/hosts/os-usage"]);
    const ask = async (token: string, body?: unknown): Promise<{ status: number; said: unknown }> => {
        const response = await app.request(PATH, {
            method: body === undefined ? "GET" : "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, said: await response.json() };
    };
    return { osUsage, ask };
};

test("a computer is told how far its figures are here, and hands over what came since", async () => {
    const { ask, osUsage } = await setUp();
    expect(await ask("iht_jurek")).toEqual({ status: 200, said: {} });
    const until = EVENING + 15 * MINUTE;
    expect(await ask("iht_jurek", report(steps(EVENING, 3)))).toEqual({ status: 200, said: { taken: true, until } });
    expect(await ask("iht_jurek")).toEqual({ status: 200, said: { until } });
    expect(await ask("iht_jurek", report(steps(EVENING, 3)))).toEqual({ status: 200, said: { taken: false, until } });
    expect(await osUsage.read("jurek", EVENING, EVENING + HOUR)).toHaveLength(1);
});

test("names of sandboxes and the browser's pages are not kept, even from an agent that sends them", async () => {
    const { ask, osUsage } = await setUp();
    const said = {
        ...report(steps(EVENING, 1)),
        names: { "work/3f9a1c22b07e": "a secret project" },
        tabs: [{ tab: 4, kind: "page", cpuMs: 1, memory: 1 }],
    };
    expect((await ask("iht_jurek", said)).status).toBe(200);
    expect(JSON.stringify(await osUsage.read("jurek", EVENING, EVENING + HOUR))).not.toMatch(/secret project|"tab/);
});

test("what no later report mends is refused: another setting, another shape, another clock, no such computer", async () => {
    const { ask, osUsage } = await setUp();
    expect((await ask("iht_jurek", { ...report(steps(EVENING, 1)), telemetry: "local" })).status).toBe(400);
    expect((await ask("iht_jurek", { steps: [] })).status).toBe(400);
    expect((await ask("iht_jurek", report(steps(EVENING, 121)))).status).toBe(400);
    expect((await ask("iht_jurek", report(steps(EVENING + DAY, 1)))).status).toBe(422);
    expect((await ask("nobody", report(steps(EVENING, 1)))).status).toBeGreaterThanOrEqual(400);
    expect((await ask("iht_distro", report(steps(EVENING, 1)))).status).toBe(400);
    expect(await osUsage.span("jurek")).toBeUndefined();
});
