import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitOut } from "../../harness/route-fakes.testing.js";
import { registerDeviceCiRunner } from "../../ci/fleet/runner-registration.js";
import { FLEET_DEVICE, fleetDevice, type FleetDeviceOptions, MINTED } from "./device-ci-fleet.testing.js";

// A registration against real git: which GitHub repository a workspace repository's remotes resolve to, the
// registration token minted for it, and what the machine's `ci_runner_register` is then asked. The computer and GitHub
// are the fakes in device-ci-fleet.testing.ts.

let root: string;

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "intentic-ci-fleet-work-"));
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

// A repository at `<root>/<name>` with these remotes, `origin` first.
const repoWith = async (name: string, remotes: Readonly<Record<string, string>>): Promise<void> => {
    const dir = join(root, name);
    await mkdir(dir, { recursive: true });
    await gitOut(dir, "init", "-q", "-b", "main");
    for (const [remote, url] of Object.entries(remotes)) {
        await gitOut(dir, "remote", "add", remote, url);
    }
};

const device = (over: FleetDeviceOptions = {}) => fleetDevice({ root, tool: async () => ({ text: "radarsu-worker-4 registered to acme/web and started." }), ...over });
const registering = { id: FLEET_DEVICE, repo: "web", name: "radarsu-worker-4", labels: ["self-hosted", "linux"] };

test("a registration mints a token for the repository origin names, and hands the machine its url, token, name and labels", async () => {
    await repoWith("web", { origin: "git@github.com:acme/web.git", upstream: "https://github.com/upstream/web.git" });
    const { services, tools, mints, fetchFn } = device();
    expect(await registerDeviceCiRunner(services, registering, fetchFn)).toEqual({ said: "radarsu-worker-4 registered to acme/web and started." });
    expect(mints).toEqual([
        { url: "https://api.github.com/repos/acme/web/actions/runners/registration-token", method: "POST", authorization: "Bearer ghp_connection" },
    ]);
    expect(tools.map(({ tool, args }) => ({ tool, args }))).toEqual([
        {
            tool: "ci_runner_register",
            args: { url: "https://github.com/acme/web", token: MINTED, name: "radarsu-worker-4", labels: ["self-hosted", "linux"] },
        },
    ]);
});

test("a repository with no github.com remote is refused by name, and nothing is minted", async () => {
    await repoWith("web", { origin: "https://gitlab.com/acme/web.git" });
    const { services, tools, mints, fetchFn } = device();
    await expect(registerDeviceCiRunner(services, registering, fetchFn)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(registerDeviceCiRunner(services, { ...registering, repo: "missing" }, fetchFn)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mints).toEqual([]);
    expect(tools).toEqual([]);
});
