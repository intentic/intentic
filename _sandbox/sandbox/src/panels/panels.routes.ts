import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { STATE_DIR } from "@intentic/constants";
import { panelsContract } from "@intentic/sandbox-contract/contracts/panels.contract";
import { previewUrl } from "@intentic/sandbox-contract/ids/hostnames";
import { implement, ORPCError } from "@orpc/server";
import type { Services } from "../composition.js";
import { opt } from "../opt.js";
import type { OrpcContext } from "../app-env.js";
import { startedForEnv } from "../auth/scope/proven-turn.js";
import { assignedListener, panelListeners, resolvePanelUpstream } from "./panel-upstream.js";
import { discoverPanels, listenerDir, listenersByRepo, oneServerPerDir, panelKey, windowsByRepo } from "./panels.js";
import { type ProgramWindow, programWindows } from "../desktop/program-windows.js";
import { cachedScheme } from "../ports/port-probe.js";
import type { ListeningPort } from "../ports/port-scan.js";
import { panelSession } from "@intentic/sandbox-contract/session-names";
import { publicAddressOf } from "../env.config.js";
import { testRunnerOf } from "../workspace/layout/test-runner.js";
import { sandboxTargetsAt } from "../workspace/layout/run-file.js";
import { ROOT_REPO, repoDirOf } from "../workspace/layout/repo-discovery.js";

// Per-repository panel routes. `list` reports each repo's runtime status and the content facts extensions detect on
// (marker files, evidence, not identity); `start`/`stop` drive the repo's dev server, whose tmux session shows on
// GET /system/terminals. Panels authenticate to the daemon via the injected INTENTIC_PANEL_TOKEN.

// Acceptance evidence: one user-story file per feature; a directory since the stories are the evidence.
const USER_STORIES_DIR = join("docs", "user-stories");

// Architecture docs directory; same evidence shape as USER_STORIES_DIR, the documents themselves are the fact.
const ARCHITECTURE_DIR = join("docs", "architecture");

type PanelsRoutesDeps = Pick<Services, "config" | "panelToken" | "processes" | "scanPorts" | "workspace"> & {
    deviceTunnels: Pick<Services["deviceTunnels"], "ports">;
};

interface PanelsRoutesOptions {
    // The windows open on the sandbox desktop with where each program runs; the real desktop's unless a test says.
    readonly windows?: () => Promise<readonly ProgramWindow[]>;
}

// Probe a managed listener even when its working directory is unreadable.
const detectServers = async (
    workspaceRoot: string,
    repo: string,
    listeners: readonly ListeningPort[],
    assigned: ListeningPort | undefined,
): Promise<{ port: number; url: string; dir?: string; session?: string }[]> => {
    // The chosen preview takes priority over a lower-numbered sidecar in the same directory.
    const candidates = listeners.toSorted((a, b) => a.port - b.port);
    if (assigned) {
        candidates.unshift(assigned);
    }
    const probed = await Promise.all(
        candidates.map(async (listener) => {
            const scheme = await cachedScheme(listener.port, listener.host, listener.socket);
            if (scheme === undefined) {
                return undefined;
            }
            // Always `localhost`: the dev cert, CORS allowlist and auth origin are issued for it, not the dialed
            // address.
            const url = `${scheme}://localhost:${listener.port}`;
            const dir = listenerDir(listener, workspaceRoot, repo);
            return { port: listener.port, url, ...opt("dir", dir), ...opt("session", listener.session) };
        }),
    );
    return oneServerPerDir(probed.filter((server) => server !== undefined));
};

// Facts computed once so the browser never N+1-scans /work; each extension reads its own presence here.
const contentFacts = async (dir: string) => {
    const [directoryUi, workspaceFile, turbo, runner, userStories, docs] = await Promise.all([
        pathExists(join(dir, STATE_DIR, "ui", "index.html")),
        pathExists(join(dir, "pnpm-workspace.yaml")),
        pathExists(join(dir, "turbo.json")),
        testRunnerOf(dir),
        pathExists(join(dir, USER_STORIES_DIR)),
        pathExists(join(dir, ARCHITECTURE_DIR)),
    ]);
    return { directoryUi, monorepo: workspaceFile && turbo, tests: runner !== undefined, userStories, docs };
};

const NO_CONTENT: Awaited<ReturnType<typeof contentFacts>> = {
    directoryUi: false,
    monorepo: false,
    tests: false,
    userStories: false,
    docs: false,
};

export const createPanelsRoutes = (services: PanelsRoutesDeps, { windows: readWindows = programWindows }: PanelsRoutesOptions = {}) => {
    const i = implement(panelsContract).$context<OrpcContext>();
    const { zone, sandboxId } = publicAddressOf(services.config);

    return {
        list: i.list.handler(async () => {
            // One scan for the whole list; scanning per repo would look every socket's owner up again for each.
            const [discovered, listeners, windows] = await Promise.all([discoverPanels(services.workspace), panelListeners(services), readWindows()]);
            const repos = discovered.map(({ repo }) => repo);
            const attributed = listenersByRepo(listeners, services.workspace.root, repos);
            const windowsOf = windowsByRepo(windows, services.workspace.root, repos);
            const dirs = discovered.map(({ repo }) => repoDirOf(services.workspace.root, repo));
            const panels = await Promise.all(
                discovered.map(async ({ repo, plan }) => {
                    const key = panelKey(repo);
                    const port = key !== undefined ? services.processes.portOf(key) : undefined;
                    const dir = repoDirOf(services.workspace.root, repo);
                    // The panel the daemon runs, if any: its assigned port and the terminal the daemon put it in.
                    const session = key === undefined ? undefined : panelSession(key);
                    const sockets = { dir, siblings: dirs, listeners, assignedPort: port, session };
                    const own = (attributed.get(repo) ?? []).filter((row) => row.port !== port);
                    const assigned = assignedListener(sockets);
                    const servers = await detectServers(
                        services.workspace.root,
                        repo,
                        own,
                        assigned && session ? { ...assigned, session } : assigned,
                    );
                    const upstream = resolvePanelUpstream(sockets);
                    const url =
                        key !== undefined && upstream.state === "serving" && servers.some((server) => server.port === upstream.port)
                            ? previewUrl(key, zone, sandboxId)
                            : undefined;
                    // A window is the other way a run shows it is up: a game or a desktop app serves nothing.
                    const opened = (windowsOf.get(repo) ?? []).map(({ id, title }) => ({ id, title }));
                    // `launch` matters only until upstream serves or a window opens; the iframe or the window is the
                    // state after that, so no lingering "starting".
                    const launch =
                        key !== undefined && upstream.state !== "serving" && opened.length === 0 ? await services.processes.launchOf(key) : undefined;
                    return {
                        repo,
                        hasPanel: plan !== undefined,
                        running: port !== undefined,
                        // True whenever the repo answers, including a hand-started server (acceptance just needs an
                        // address) and a program whose window is open.
                        healthy: servers.length > 0 || opened.length > 0,
                        servers,
                        // Nothing runnable means nothing to install for.
                        installed: plan?.installed ?? true,
                        // The workspace root is listed to be run, never as a folder extensions act on: their routes
                        // name a repository's folder, which the root has none of.
                        ...(repo === ROOT_REPO ? NO_CONTENT : await contentFacts(dir)),
                        // Each of these is there only when it applies.
                        ...opt("launch", launch),
                        ...opt("start", plan === undefined ? undefined : { from: plan.source, command: plan.shown }),
                        ...opt("windows", opened.length === 0 ? undefined : opened),
                        ...opt("port", port),
                        ...opt("previewUrl", url),
                        // Its run.json's sandbox targets are its apps; said only when it has some.
                        ...opt("sandboxTargets", (await sandboxTargetsAt(dir)).length === 0 ? undefined : (true as const)),
                    };
                }),
            );
            return { panels };
        }),
        start: i.start.handler(async ({ input, context }) => {
            const found = (await discoverPanels(services.workspace)).find((entry) => entry.repo === input.repo);
            if (found === undefined) {
                throw new ORPCError("NOT_FOUND", { message: "no repository with that name" });
            }
            const key = panelKey(input.repo);
            if (key === undefined) {
                throw new ORPCError("BAD_REQUEST", { message: `${input.repo} has no preview-safe name, only letters, digits, hyphens and / work` });
            }
            if (found.plan === undefined) {
                throw new ORPCError("BAD_REQUEST", {
                    message: `${input.repo} has nothing to start: declare a target with a command in .intentic/run.json, or add a Procfile, a dev or start script, or a Cargo binary`,
                });
            }
            await services.processes.start(key, {
                durable: true,
                command: found.plan.command,
                cwd: found.plan.cwd,
                // Whatever it turns out to be: a window it opens lands on the sandbox desktop, where the Browsers view shows it.
                desktop: true,
                // Server-side only, inside the sandbox; the panel token never reaches the browser iframe.
                // Started by a turn, it is that conversation's work, and counts on its card (ownerStamp); a person's stays nobody's.
                env: {
                    INTENTIC_DAEMON: `http://127.0.0.1:${services.config.sandbox.port}`,
                    INTENTIC_PANEL_TOKEN: services.panelToken,
                    ...startedForEnv(context.headers),
                },
            });
            return { ok: true } as const;
        }),
        stop: i.stop.handler(async ({ input }) => {
            if (!(await discoverPanels(services.workspace)).some((entry) => entry.repo === input.repo)) {
                throw new ORPCError("NOT_FOUND", { message: "no repository with that name" });
            }
            const key = panelKey(input.repo);
            if (key !== undefined) {
                await services.processes.stop(key);
            }
            return { ok: true } as const;
        }),
    };
};
