import type { DeviceSandboxGroup } from "@intentic/ui";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { stubMediaQueries } from "../mediaQueries.testing";

stubMediaQueries();

// What the Devices page can open (face.ts), and when it asks for a sign-in instead. The app is Tauri's own IPC mock,
// answering for a PC with a running sandbox the platform named, one it never did, and a stopped one.

const SANDBOXES = [
    { slug: `named`, container: `c1`, name: `shop`, running: true, image: `img`, platformId: `cm1shop` },
    { slug: `sandbox-82789f4106b4`, container: `c2`, running: true, image: `img`, platformId: null, sandboxId: `82789f4106b4`, localPort: 30559 },
    { slug: `stopped`, container: `c3`, name: `research`, running: false, image: `img`, platformId: `cm2research` },
];
const SIGNED_IN = { status: 200, body: JSON.stringify({ user: { email: `ada@example.com` }, session: {} }) };
const INFO = {
    version: `1.360.0`,
    os: `windows`,
    appUrl: `https://app.intentic.dev`,
    platformUrl: `https://api.intentic.dev`,
    installId: `install-1`,
    analyticsAllowed: false,
    telemetryInternal: false,
    engineLimitSeconds: 150,
    fixLimitSeconds: 600,
};

const load = async (session: { status: number; body: string } = SIGNED_IN) => {
    const did: unknown[] = [];
    mockIPC((command, args) => {
        switch (command) {
            case `local_roster`:
                return { account: { email: `ada@example.com`, name: null }, sandboxes: [] };
            case `docker_listening`:
                return true;
            case `sandbox_list`:
                return SANDBOXES;
            case `machine_report`:
                return JSON.stringify({ version: `1`, summary: ``, device: { links: [] }, sync: { hostname: `rog`, os: `win32`, pairings: [], ports: [], capturedAt: 1 } });
            case `machine_agents`:
                return [];
            case `account_relay`:
                return session;
            case `local_sandbox_open`:
            case `sign_in`:
                did.push([command, args]);
                return null;
            default:
                return null;
        }
    });
    const [machine, roster, face] = await Promise.all([import(`./machine`), import(`./roster`), import(`./face`)]);
    await Promise.all([machine.refresh(), roster.followRoster()]);
    const groupOf = (slug: string): DeviceSandboxGroup => machine.groups.value.find((group) => group.sandbox?.slug === slug)!;
    return { did, face, machine, groupOf };
};

afterEach(() => clearMocks());

it(`opens a running sandbox in the workspace, or in the face where the platform never named it, and no stopped one`, async () => {
    const { did, face, machine, groupOf } = await load();
    const openable = () => SANDBOXES.map(({ slug }) => face.openable(groupOf(slug)));
    // On a build without the face there is nothing to open an unnamed one in.
    expect(openable()).toEqual([true, false, false]);
    machine.info.value = INFO;
    try {
        expect(openable()).toEqual([true, true, false]);
        await face.openSandbox(groupOf(`named`));
        await face.openSandbox(groupOf(`sandbox-82789f4106b4`));
    } finally {
        machine.info.value = undefined;
    }
    expect(did).toEqual([
        [`local_sandbox_open`, { path: `/?sandbox=cm1shop`, sandbox: `cm1shop` }],
        [`local_sandbox_open`, { path: null, sandbox: `machine-82789f4106b4` }],
    ]);
});

it(`asks for a sign-in instead when the platform answers that nobody is signed in`, async () => {
    const { did, face, groupOf } = await load({ status: 401, body: `{}` });
    await face.openSandbox(groupOf(`named`));
    expect(did.map((each) => (each as [string])[0])).toEqual([`sign_in`]);
});
