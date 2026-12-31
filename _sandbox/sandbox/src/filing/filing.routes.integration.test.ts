import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { toolActor } from "../auth/actor.js";
import { memorySettingsStore } from "../harness/route-stores.testing.js";
import { placeArrivalsBy } from "../workspace/downloads/landing.js";
import { bench, sure, web } from "./filing.testing.js";
import type { FilingService } from "./filing.js";
import { createFilingRoutes, type FilingRoutesDeps } from "./filing.routes.js";

// The press that asks for filing in a sandbox whose jobs were placed before filing had one: on no setup, it would not run.

const PLACED = { "commit-message": "low" };

const harness = (initial: Partial<SandboxSettings>, root = "/work") => {
    const sandboxSettings = memorySettingsStore(initial);
    const said: string[] = [];
    const routes = createFilingRoutes(
        unstubbed<FilingRoutesDeps>("services", {
            workspace: unstubbed<FilingRoutesDeps["workspace"]>("workspace", { root }),
            history: unstubbed<FilingRoutesDeps["history"]>("history", { notifyUserWrite: () => { said.push("write"); } }),
            orgPolicy: unstubbed<FilingRoutesDeps["orgPolicy"]>("orgPolicy", { current: async () => undefined }),
            audit: unstubbed<FilingRoutesDeps["audit"]>("audit", { adoptSettings: async () => {} }),
            sandboxSettings,
            filing: unstubbed<FilingService>("filing", {
                state: async () => ({
                    on: said.includes("on"),
                    dismissed: false,
                    model: { id: "d1", label: "d1 2B", bytes: 1, state: "missing" },
                    runsOn: [],
                    folders: [],
                    rules: [],
                    writes: false,
                }),
                set: async ({ on, dismissed }) => void said.push(on === true ? "on" : on === false ? "off" : `dismissed ${String(dismissed)}`),
                tryOut: async () => void said.push("tried"),
            }),
        }),
    );
    const context: OrpcContext = { headers: new Headers(), method: "POST", url: "/downloads/filing", actor: toolActor("loopback") };
    return { routes, said, as: { context }, placed: async () => (await sandboxSettings.get()).roleSetups };
};

test("trying it puts its jobs on the ladder first, and so does turning it on", async () => {
    const tried = harness({ roleSetups: PLACED });
    await call(tried.routes.tryFiling, undefined, tried.as);
    expect(await tried.placed()).toEqual({ ...PLACED, "file-downloads": "low", "folder-lines": "low" });
    expect(tried.said).toEqual(["tried"]);
    const turned = harness({ roleSetups: PLACED });
    expect(await call(turned.routes.setFiling, { on: true }, turned.as)).toMatchObject({ on: true });
    expect(await turned.placed()).toMatchObject({ "file-downloads": "low" });
});

test("turning it off or putting the offer away moves no job", async () => {
    const { routes, said, as, placed } = harness({ roleSetups: PLACED });
    await call(routes.setFiling, { on: false }, as);
    await call(routes.setFiling, { dismissed: true }, as);
    expect(await placed()).toEqual(PLACED);
    expect(said).toEqual(["off", "dismissed true"]);
});

test("restoring from Downloads checks the workspace path, returns the new name and only writes once", async () => {
    const { root, filing, land } = await bench({ "Old Name.pdf": sure("health") }, { choices: { naming: sure("kebab") } });
    try {
        await filing.set({ reformat: true });
        await filing.setFolder({ path: "health", line: "Health records, kebab-case" });
        const path = "health/old-name.pdf";
        expect(await land("Old Name.pdf", web("clinic.test"))).toBe(path);
        const { routes, as, said } = harness({}, root);
        await expect(call(routes.restore, { path: "../outside.pdf" }, as)).rejects.toMatchObject({ status: 400 });
        expect(await call(routes.restore, { path }, as)).toEqual({ path: "health/Old Name.pdf" });
        await expect(call(routes.restore, { path }, as)).rejects.toMatchObject({ status: 409 });
        expect(said).toEqual(["write"]);
    } finally {
        placeArrivalsBy(undefined);
    }
});
