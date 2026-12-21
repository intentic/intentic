// Pins the Claude plugins group on Sandbox ▸ Extensions ▸ Installed (2026-12-19): a plugin is a type of extension, so its
// installs are listed here by name and repository, under the section's filter, each opening its install's page; nothing
// else a sandbox connected is, and with no plugin there is no heading.
import "@intentic/testing/dom";
import { createApp, h, nextTick } from "vue";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { IconStub } from "@intentic/ui/testing";
import * as actualVueRouter from "vue-router";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { linkOf } from "../../../lib/routes/links";

const push = jest.fn();
jest.doMock(`vue-router`, () => ({ ...actualVueRouter, useRouter: () => ({ push }) }));

const card = (id: string, kind: CapabilitySummary[`kind`], config: Record<string, string>): CapabilitySummary => ({
    id,
    kind,
    status: { state: `active` },
    config,
    secrets: [],
});
let capabilities: CapabilitySummary[] = [];

const { default: ClaudePlugins } = await import("./ClaudePlugins.vue");

const mount = (query: string): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(ClaudePlugins, { query, capabilities }) });
    app.component(`Icon`, IconStub);
    app.mount(el);
    return el;
};
// Each tile as its name and the line under it.
const tiles = (el: HTMLElement): string[][] =>
    [...el.querySelectorAll(`[data-plugin]`)].map((tile) => [...tile.querySelectorAll(`.truncate`)].map((line) => line.textContent?.trim() ?? ``));

beforeEach(() => {
    activeSandboxId.value = `a1b2c3d4e5f6`;
    push.mockClear();
    capabilities = [
        card(`superpowers`, `plugin`, { url: `https://github.com/acme/superpowers` }),
        card(`review-kit`, `plugin`, { url: `https://github.com/acme/kits`, path: `review` }),
        card(`github`, `cli`, { provider: `github` }),
        card(`shop-tools`, `extension`, { url: `https://github.com/acme/shop-tools` }),
    ];
});

it(`lists each plugin by name and repository, and nothing else the sandbox connected`, async () => {
    const el = mount(``);
    await nextTick();

    expect(el.querySelector(`[data-claude-plugins]`)?.textContent).toContain(`Claude plugins`);
    expect(tiles(el)).toEqual([
        [`superpowers`, `https://github.com/acme/superpowers`],
        [`review-kit`, `https://github.com/acme/kits · review`],
    ]);
});

it(`narrows to the section's filter, by name or repository`, async () => {
    expect(tiles(mount(`KITS`))).toEqual([[`review-kit`, `https://github.com/acme/kits · review`]]);
    expect(mount(`nothing like it`).querySelector(`[data-claude-plugins]`)).toBeNull();
});

it(`opens a plugin's install page, where its update and removal are`, async () => {
    const el = mount(``);
    el.querySelector<HTMLElement>(`[data-plugin="review-kit"]`)?.click();

    expect(linkOf(push.mock.calls.at(-1)?.[0])).toMatchObject({ page: `capabilities`, params: { entry: `plugin` }, query: { edit: `review-kit` } });
});

it(`draws no heading for a sandbox with no plugin`, async () => {
    capabilities = capabilities.filter((each) => each.kind !== `plugin`);
    expect(mount(``).querySelector(`[data-claude-plugins]`)).toBeNull();
});
