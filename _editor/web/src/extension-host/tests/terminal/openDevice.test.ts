import "@intentic/testing/dom";
import { ExtensionManifestSchema } from "@intentic/extension-manifest";
import type { RemoteStatus } from "@intentic/sandbox-contract/schemas/remote-access";
import { createMemoryHistory, createRouter } from "vue-router";
import { ref } from "vue";
import { activeSandboxScope, SANDBOX_SCOPE } from "../../../client/sandbox/scope/useSandboxScope";
import { remoteApiOf } from "../../../models/sandbox/devices/remote/remoteApi";
import { closeDeviceTerminal, deviceTabName, heldDeviceTerminal, forgetDeviceTerminal } from "../../../models/terminal/deviceTerminals";
import { clearTerminalRequest, useTerminalPanel } from "../../../models/terminal/useTerminalPanel";
import { inSetup, provided } from "../../../testing/inSetup";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { installNavigation } from "../../../workbench/navigation/navigation";
import { createExtensionApi, deactivateAllExtensions } from "../../apiImpl";

// Keep the real host, remote actions and terminal panel. Only the sandbox stands in.
installNavigation(createRouter({ history: createMemoryHistory(), routes: [] }));
const session = `t-web`;
const grant = { session, path: `/system/device-terminal/rog/${session}`, token: `token`, expiresAt: Date.now() + 120_000 };
const openTerminal = jest.fn(async () => grant);
const closeTerminal = jest.fn(async () => ({ ok: true as const }));
const previous: RemoteStatus = {
    available: true,
    allow: { terminal: true, control: false, view: false },
    environments: [`native`, `wsl:Ubuntu`],
    monitors: [],
    terminals: [],
};
const status = jest.fn(async (): Promise<RemoteStatus> => ({ ...previous, acceptsContainer: true }));
const scope = { ...activeSandboxScope, id: ref(`a1b2c3d4e5f6`), rpc: fakeSandboxRpc({ remote: { openTerminal, closeTerminal, status } }) };
const manifest = ExtensionManifestSchema.parse({
    publisher: `acme`,
    name: `stacks`,
    version: `1.0.0`,
    engines: { intentic: `^2.80.0` },
    entry: `dist/extension.js`,
});
const { result: { api }, stop } = inSetup(
    () => createExtensionApi(
        { id: `acme.stacks`, manifest, commit: `test`, source: `builtin`, enabled: true },
        { repos: () => [], capabilities: () => [] },
    ),
    { provides: [provided(SANDBOX_SCOPE, scope)] },
);
const name = deviceTabName(`rog`, session);
const panel = useTerminalPanel();

beforeEach(() => {
    scope.id.value = `a1b2c3d4e5f6`;
    openTerminal.mockClear();
    status.mockClear();
});
afterEach(() => {
    forgetDeviceTerminal(name);
    clearTerminalRequest();
    panel.setOpen(false);
});
afterAll(() => {
    deactivateAllExtensions();
    stop();
});

it(`opens a container on the card's native connection, focuses its tab and closes its session`, async () => {
    await api.terminal.openDevice({ device: `rog`, container: `web-1` });
    expect(status).toHaveBeenCalledWith({ device: `rog` });
    expect(openTerminal).toHaveBeenCalledWith({ device: `rog`, container: `web-1`, cols: 120, rows: 32 });
    expect(panel.shown.value).toBe(true);
    expect(panel.requested.value).toEqual({ name, title: `web-1` });
    expect(heldDeviceTerminal(name)).toMatchObject({ device: `rog`, environment: `native`, session, title: `web-1` });
    await closeDeviceTerminal(name, remoteApiOf(scope));
    expect(closeTerminal).toHaveBeenCalledWith({ device: `rog`, session });
    expect(heldDeviceTerminal(name)).toBeUndefined();
});

it(`can open a host shell with the extension's title without requiring container support`, async () => {
    await api.terminal.openDevice({ device: `rog`, title: `Build computer` });
    expect(status).not.toHaveBeenCalled();
    expect(openTerminal).toHaveBeenCalledWith({ device: `rog`, cols: 120, rows: 32 });
    expect(panel.requested.value).toEqual({ name, title: `Build computer` });
});

it(`passes on the sandbox's refusal without opening a tab or trying a host shell`, async () => {
    const refusal = new Error(`Update remote access on "rog" to open a terminal inside a container.`);
    openTerminal.mockRejectedValueOnce(refusal);
    await expect(api.terminal.openDevice({ device: `rog`, container: `web` })).rejects.toBe(refusal);
    expect(openTerminal).toHaveBeenCalledTimes(1);
    expect(panel.requested.value).toBeUndefined();
    expect(heldDeviceTerminal(name)).toBeUndefined();
});

it(`never sends the open to a sandbox that would ignore the container or to a distro connection id`, async () => {
    status.mockResolvedValueOnce(previous);
    await expect(api.terminal.openDevice({ device: `rog`, container: `web` })).rejects.toThrow(`Update this sandbox`);
    await expect(api.terminal.openDevice({ device: `rog::wsl:Ubuntu`, container: `web` })).rejects.toThrow(`device card id`);
    expect(openTerminal).not.toHaveBeenCalled();
});

it(`never uses one sandbox's support for containers to open a terminal on another`, async () => {
    status.mockImplementationOnce(async () => {
        scope.id.value = `b2c3d4e5f6a1`;
        return { ...previous, acceptsContainer: true };
    });
    await expect(api.terminal.openDevice({ device: `rog`, container: `web` })).rejects.toThrow(`The sandbox changed`);
    expect(openTerminal).not.toHaveBeenCalled();
});
