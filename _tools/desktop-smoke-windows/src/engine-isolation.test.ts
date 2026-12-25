import { engineIsolationOf } from "./engine-isolation.js";

const root = `C:\\Users\\ci\\Temp\\intentic-engine-smoke`;
const bind = (Source: string) => [{ Type: `bind`, Source }];

// Cleanup deletes the tier's home; a sandbox of the runner's own that still mounts its key from there would lose it.
test.each([`C:/`, `c:\\`, `/mnt/c/`, `/run/desktop/mnt/host/c/`, `/host_mnt/c/`, `/c/`])(`a bind into the home counts in the %s spelling`, (prefix) => {
    const Mounts = bind(`${prefix}Users/ci/Temp/intentic-engine-smoke/home/.intentic/keys/key`);
    const isolation = engineIsolationOf([{ Name: `/intentic-sandbox-runner-omen`, HostPlatform: `linux`, Mounts }, { Name: `/another-app`, Mounts }], root);
    expect(isolation.homeUsers).toEqual([`intentic-sandbox-runner-omen`, `another-app`]);
});

test(`the root itself counts; a sibling path, a named volume and the tier's own fixtures do not`, () => {
    const isolation = engineIsolationOf(
        [
            { Name: `/at-root`, Mounts: bind(root.toUpperCase()) },
            { Name: `/sibling`, Mounts: bind(`${root}-other/home/key`) },
            { Name: `/volume`, Mounts: [{ Type: `volume`, Source: `${root}/volume` }] },
            { Name: `/intentic-sandbox-winengine`, Mounts: bind(`${root}/home/key`) },
        ],
        root,
    );
    expect(isolation).toEqual({ unexpected: [], homeUsers: [`at-root`] });
});

test(`Windows and unstamped sandboxes block the move; the fixtures, their parked copies and WSL keepers do not`, () => {
    const sandboxes = [[`winengine`], [`winsmoke`], [`winengine.moved`], [`winsmoke.previous`], [`wsl`, `linux`], [`windows`, `WINDOWS`], [`legacy`], [`unstamped`, ``]] as const;
    const containers = sandboxes.map(([slug, HostPlatform]) => ({ Name: `/intentic-sandbox-${slug}`, Mounts: [], ...(HostPlatform === undefined ? {} : { HostPlatform }) }));
    expect(engineIsolationOf(containers, root).unexpected).toEqual([`intentic-sandbox-windows`, `intentic-sandbox-legacy`, `intentic-sandbox-unstamped`]);
});
