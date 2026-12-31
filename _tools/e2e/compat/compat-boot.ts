import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { GenericContainer, PullPolicy, type StartedTestContainer, Wait } from "testcontainers";
import bootSignInStack from "../signin/boot.js";
import { announceDaemon, COMPAT_IMAGE, type DaemonUnderTest } from "./compat-tier.js";

// Boots the compatibility tier: the sign-in tier whole (this commit's web build served as the web image serves it, the
// api harness, Postgres with the migrations replayed, Google stood in for), then a sandbox daemon from the released
// image beside it. The daemon runs with loopback auth off
// (SANDBOX_ALLOW_UNAUTHENTICATED) and no platform to announce to, since what is under test is the browser meeting an
// older daemon, not its sign-in. It is reached through testcontainers' host/port mapping, like the Postgres, so the tier
// runs inside a CI job container.

// Generous: the released image is a few GB, and a CI runner pulls it whenever `stable` moved since it last did.
const STARTUP_MS = 240_000;
// Listening comes before converging; the editor would hold every read until this anyway (its warming gate).
const READY_MS = 120_000;

// A released daemon seeded with the starter site (until 2026-12-21) lists its apps, which reads the configured template
// source even when it holds no scaffolded apps.
// Supply that third party locally: this tier measures browser/daemon compatibility, not GitHub's availability or
// the moving canonical repo. A real git source lets the released daemon use its own fetch and manifest parser.
const TEMPLATE_SOURCE = `/opt/compat-templates`;
const templateFixture = async (root: string): Promise<void> => {
    await writeFile(join(root, `templates.json`), JSON.stringify({ scope: `@compat/`, shell: [], shared: [], templates: {} }));
    execFileSync(`git`, [`init`, `--initial-branch=main`, root], { stdio: `ignore` });
    execFileSync(`git`, [`-C`, root, `add`, `templates.json`]);
    execFileSync(`git`, [
        `-C`,
        root,
        `-c`,
        `user.name=Compatibility fixture`,
        `-c`,
        `user.email=compat@example.test`,
        `-c`,
        `commit.gpgsign=false`,
        `commit`,
        `-qm`,
        `Template fixture`,
    ]);
};

interface HealthReading {
    readonly boot?: { readonly ready?: boolean };
    readonly build?: { readonly version?: string };
}

const readyHealth = async (url: string): Promise<HealthReading> => {
    const deadline = Date.now() + READY_MS;
    let last: HealthReading = {};
    while (Date.now() < deadline) {
        // SAFETY: only the two fields above are read, each optional and checked before use; a daemon of any age answers
        // /health with an object, and a body without them reads as not ready yet.
        last = await fetch(`${url}/health`, { signal: AbortSignal.timeout(3_000) })
            .then(async (response) => (response.ok ? ((await response.json()) as HealthReading) : last))
            .catch(() => last);
        if (last.boot?.ready === true) {
            return last;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`the sandbox daemon (${COMPAT_IMAGE}) at ${url} never finished booting in ${READY_MS / 1000}s`);
};

// The extension backend host starts after boot reports ready, and until it is up the daemon answers every /x/<id> call
// 503 "extension backends are <state>", its retry cue. On a two-core runner that took past the first pages (run
// 47147175404: product-health's (now problems') snapshot answered 503 on three of four), so it is waited for here as boot is. Probed
// at an id nothing installs: the proxy answers the host's state before it looks at the id, and anything but that 503
// means the host took the call. A host that never comes up is left for the spec to report on the pages that call it.
const BACKEND_DOWN = /"error":"(extension backends are [^"]*)"/u;
// The host's state while it is down, or undefined once it took the call. An unreachable daemon reads as down.
const backendDown = async (url: string): Promise<string | undefined> => {
    try {
        const response = await fetch(`${url}/x/compat.probe/health`, { signal: AbortSignal.timeout(3_000) });
        return response.status === 503 ? BACKEND_DOWN.exec(await response.text())?.[1] : undefined;
    } catch (error) {
        return `unreachable: ${String(error)}`;
    }
};
const backendsUp = async (url: string): Promise<void> => {
    const deadline = Date.now() + READY_MS;
    let state = `unknown`;
    while (Date.now() < deadline) {
        const down = await backendDown(url);
        if (down === undefined) {
            return;
        }
        state = down;
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    process.stdout.write(`compatibility tier: extension backends still not up after ${READY_MS / 1000}s (${state}); the pages go ahead\n`);
};

// The registry denying the released tag, which is always there: GHCR answered `not found` for it, and for layers of two
// other images, within six minutes (2026-12-31). Any other tag that is not found was named wrong.
const DENIED = `ghcr.io/intentic/sandbox:stable: not found`;
const DENIED_WAITS_MS = [30_000, 60_000, 120_000];

// Starts the daemon, pulling again where the pull and not the image was at fault. On a shared runner, containerd can lose
// the pull's lease or a disk-pressure prune can remove the image between pull and create: once more, at once. Every other
// registry error and any boot error fail the tier.
const startedAgain = async (start: () => Promise<StartedTestContainer>): Promise<StartedTestContainer> => {
    const waits = [...DENIED_WAITS_MS];
    let lost = false;
    for (;;) {
        try {
            return await start();
        } catch (error) {
            const reason = String(error);
            const isLost: boolean = !lost && (reason.includes(`lease does not exist`) || reason.includes(`No such image: ${COMPAT_IMAGE}`));
            const wait: number | undefined = isLost ? 0 : reason.includes(DENIED) ? waits.shift() : undefined;
            if (wait === undefined) {
                throw error;
            }
            lost ||= isLost;
            process.stdout.write(`compatibility tier: ${reason.trim()}, pulling ${COMPAT_IMAGE} again in ${wait / 1000}s\n`);
            await sleep(wait);
        }
    }
};

export default async function globalSetup(): Promise<() => Promise<void>> {
    const stopStack = await bootSignInStack();
    let container: StartedTestContainer | undefined;
    let templates: string | undefined;
    const teardown = async (): Promise<void> => {
        await container?.stop();
        await stopStack();
        if (templates !== undefined) {
            await rm(templates, { recursive: true, force: true });
        }
    };
    try {
        const templateDir = await mkdtemp(join(tmpdir(), `intentic-compat-templates-`));
        templates = templateDir;
        await templateFixture(templateDir);
        const connectToken = randomBytes(16).toString(`base64url`);
        const start = (): Promise<StartedTestContainer> =>
            new GenericContainer(COMPAT_IMAGE)
                // A moving tag is resolved again every run, never whatever a runner pulled last time.
                .withPullPolicy(PullPolicy.alwaysPull())
                .withEnvironment({ CONNECT_TOKEN: connectToken, ZONE: `e2e.invalid`, SANDBOX_ALLOW_UNAUTHENTICATED: `1` })
                .withCopyDirectoriesToContainer([{ source: templateDir, target: TEMPLATE_SOURCE }])
                .withCopyContentToContainer([
                    {
                        content: JSON.stringify({ source: TEMPLATE_SOURCE, ref: `main` }),
                        target: join(WORKSPACE_ROOT, STATE_DIR, `config`, `templates.json`),
                    },
                ])
                .withExposedPorts(8787)
                .withWaitStrategy(Wait.forHttp(`/health`, 8787).forStatusCode(200))
                .withStartupTimeout(STARTUP_MS)
                .start();
        container = await startedAgain(start);
        const url = `http://${container.getHost()}:${container.getMappedPort(8787)}`;
        const health = await readyHealth(url);
        await backendsUp(url);
        // A daemon from before /health named its build is called by its image instead.
        const daemon: DaemonUnderTest = { url, connectToken, version: health.build?.version ?? COMPAT_IMAGE };
        announceDaemon(daemon);
        process.stdout.write(`compatibility tier: ${COMPAT_IMAGE} answers as ${daemon.version} at ${url}\n`);
    } catch (error) {
        await teardown();
        throw error;
    }
    return teardown;
}
