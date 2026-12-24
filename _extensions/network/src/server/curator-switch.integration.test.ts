import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeExtensionApi } from "@intentic/extension-api/testing";
import { manifest } from "../manifest.js";
import { carryAutoCurate, curatesUnasked } from "./curator-switch.js";
import { NetworkStore } from "./store.js";

/* What starts the curator unasked, against a fake daemon that serves the ladder and refuses any route the manifest does
   not declare: its job's rung alone, with what the `autoCurate` setting said until 2026-12-24 carried onto it once. */

const CURATOR = `network-curator`;

interface Sandbox {
    readonly settings?: Readonly<Record<string, boolean>>;
    readonly on?: string | undefined;
}

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
        await cleanup();
    }
});

const sandboxOf = async ({ settings = {}, on = `low` }: Sandbox) => {
    const state = { on: on as string | undefined, placed: [] as unknown[], down: false };
    const dir = mkdtempSync(join(tmpdir(), `network-switch-`));
    const store = new NetworkStore(join(dir, `network.sqlite`));
    const fake = await fakeExtensionApi({
        manifest,
        settings,
        daemon: async (request) => {
            const route = `${request.method} ${new URL(request.url).pathname}`;
            if (state.down) {
                return new Response(`busy`, { status: 503 });
            }
            if (route === `GET /settings/model-roles`) {
                return Response.json({ roles: [{ id: CURATOR, label: `Network curator`, blurb: `Curates.`, kind: `run`, icon: `globe`, setup: `low`, enabled: true, ...(state.on === undefined ? {} : { on: state.on }) }] });
            }
            if (route === `POST /settings/model-roles/own`) {
                state.placed.push(await request.json());
                state.on = undefined;
                return Response.json({});
            }
            return undefined;
        },
    });
    cleanups.push(() => fake.dispose(), () => {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    });
    return { state, store, api: fake.api };
};

it(`starts the curator while its job is on a rung, and not once it is taken off`, async () => {
    const { state, store, api } = await sandboxOf({ settings: { autoCurate: true } });
    expect(await curatesUnasked(api, store)).toBe(true);
    state.on = undefined;
    expect(await curatesUnasked(api, store)).toBe(false);
    expect(state.placed).toEqual([]);
});

it(`takes the job off the ladder, once, where the setting was stored off`, async () => {
    const { state, store, api } = await sandboxOf({ settings: { autoCurate: false } });
    expect(await curatesUnasked(api, store)).toBe(false);
    expect(state.placed).toEqual([{ job: CURATOR }]);
    // Put back on a rung by the owner, it stays there: the setting is never read again.
    state.on = `low`;
    expect(await curatesUnasked(api, store)).toBe(true);
    expect(state.placed).toHaveLength(1);
});

it(`takes the job off the ladder where the setting was never touched, which was off`, async () => {
    const { state, store, api } = await sandboxOf({});
    expect(await curatesUnasked(api, store)).toBe(false);
    expect(state.placed).toEqual([{ job: CURATOR }]);
});

it(`starts nothing while the setting could not be carried, and carries it at the next ask`, async () => {
    const { state, store, api } = await sandboxOf({ settings: { autoCurate: false } });
    state.down = true;
    await expect(curatesUnasked(api, store)).rejects.toThrow();
    expect(state.placed).toEqual([]);
    state.down = false;
    expect(await curatesUnasked(api, store)).toBe(false);
    expect(state.placed).toEqual([{ job: CURATOR }]);
});
