import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { mkdirSync, type PathLike, readdirSync, readFileSync, readlinkSync, statSync, writeFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { dirname, join } from "node:path";
import { keyedLock } from "@intentic/base/async";
import type { DeployStackToolArgs, StackOperation, StackOperationAsk } from "@intentic/sandbox-contract/schemas/device-stacks";
import type { ExecResult } from "../../../../sync/exec.js";
import { grantWith } from "../../../device-testing.js";
import { sandboxRunsDir } from "../../programs/artifacts.js";
import { COMPLETE } from "../../programs/builds.js";
import type { HookRunner } from "../deploy.js";
import { applyStep } from "../stack-folder.js";
import { type Docker, stacksRoot } from "../stacks.js";
import { isOver, operationStore } from "./operation-store.js";
import { createStackOperations, type StackOperations } from "./operations.js";

/* A COMPUTER THAT CAN BE STOPPED ANYWHERE, for the operations' suites: a docker engine in memory that behaves as the
   containerd store does (a name that moves takes the old image with it once nothing runs it), and an agent every step of
   which goes through one fuse. When the fuse burns down the agent is gone at that very point: the call it was in happened
   or did not, and nothing after it is ever done. The disk is the real one, and another agent is started on it.
   Not part of the build. */

export const SANDBOX = "https://sandbox-0a1b2c3d4e5f.example.dev";
export const GRANTED = grantWith(["shell", "programs"]);
export const OLD = `${"0".repeat(39)}1`;
export const NEW = `${"0".repeat(39)}2`;

const ok = (stdout = "", stderr = ""): ExecResult => ({ status: 0, stdout, stderr });
const fails = (stderr: string): ExecResult => ({ status: 1, stdout: "", stderr });

export interface RunningService {
    readonly image: string;
    readonly ref: string;
    // The `.env` compose read when it made the container.
    readonly env: string;
    readonly files: string;
}

interface ComposeFile {
    readonly services: Readonly<Record<string, { readonly image?: string; readonly build?: string }>>;
}

const readText = (path: string): string => {
    try {
        return readFileSync(path, "utf8");
    } catch {
        return "";
    }
};

// An image's id is `sha256:<what it is>`, its digest in a registry the same, so a test reads which version runs off it.
interface EngineState {
    // What each registry name leads to, and what each name on this computer does.
    readonly registry: Map<string, string>;
    readonly names: Map<string, string>;
    readonly projects: Map<string, Map<string, RunningService>>;
    // What a registry has, for a digest to find it by.
    readonly published: Set<string>;
}

export const fakeEngine = ({ registry, names, projects, published }: EngineState = { registry: new Map(), names: new Map(), projects: new Map(), published: new Set() }): FakeEngine => {
    // Images whose containers never turn healthy; and whether docker answers at all.
    const broken = new Set<string>();
    const state = { answers: true, tagless: false };
    const withTag = (ref: string): string => (ref.includes("@") || ref.slice(ref.lastIndexOf("/") + 1).includes(":") ? ref : `${ref}:latest`);
    const repo = (ref: string): string => (ref.split("@")[0] ?? "").replace(/:[^:/]*$/, "");
    const inUse = (image: string): boolean => [...projects.values()].some((services) => [...services.values()].some((service) => service.image === image));
    const here = (image: string): boolean => [...names.values()].includes(image) || inUse(image);
    // By name, by an id something here still names, or by a digest under a repository that names it here.
    const resolve = (ref: string): string | undefined => {
        if (ref.startsWith("sha256:")) {
            return [...names.values()].includes(ref) ? ref : undefined;
        }
        const digest = ref.split("@")[1];
        if (digest !== undefined) {
            return [...names].some(([name, named]) => named === digest && repo(name) === repo(ref)) ? digest : undefined;
        }
        return names.get(withTag(ref));
    };
    const pull = (ref: string): string | undefined => {
        const digest = ref.split("@")[1];
        const found = digest === undefined ? registry.get(withTag(ref)) : [...registry.values(), ...published].find((image) => image === digest);
        if (found !== undefined && digest === undefined) {
            names.set(withTag(ref), found);
        } else if (found !== undefined) {
            names.set(`${repo(ref)}:by-digest-${found.slice(7)}`, found);
        }
        return found;
    };
    const composeOf = (files: readonly string[]): ComposeFile["services"] => {
        const merged: Record<string, { image?: string; build?: string }> = {};
        for (const file of files) {
            for (const [service, spec] of Object.entries((JSON.parse(readFileSync(file, "utf8")) as ComposeFile).services)) {
                merged[service] = { ...merged[service], ...spec };
            }
        }
        return merged;
    };
    const flags = (args: readonly string[], flag: string): string[] => args.flatMap((arg, index) => (arg === flag ? [args[index + 1] ?? ""] : []));

    const up = (project: string, args: readonly string[], cwd: string): ExecResult => {
        const files = flags(args, "-f");
        const building = args.includes("--build");
        const running = projects.get(project) ?? new Map<string, RunningService>();
        const wanted = composeOf(files);
        const env = readText(join(cwd, ".env"));
        for (const [service, spec] of Object.entries(wanted)) {
            const ref = spec.image ?? `${project}-${service}`;
            if (building && spec.build !== undefined) {
                names.set(withTag(ref), `sha256:${readText(join(cwd, spec.build)).trim()}`);
            }
            const image = resolve(ref) ?? pull(ref);
            if (image === undefined) {
                return fails(`Error response from daemon: No such image: ${ref}`);
            }
            running.set(service, { image, ref, env, files: files.map((file) => file.slice(cwd.length + 1)).join(",") });
        }
        for (const service of running.keys()) {
            if (!(service in wanted)) {
                running.delete(service);
            }
        }
        projects.set(project, running);
        return ok("", ` Container ${project}-web-1  Started`);
    };

    const row = (project: string, service: string, one: RunningService): string =>
        JSON.stringify({
            id: `${project}-${service}`,
            container: `${project}-${service}-1`,
            ports: "",
            image: one.ref,
            state: "running",
            status: broken.has(one.image) ? "Up 5 seconds (unhealthy)" : "Up 5 seconds (healthy)",
            project,
            service,
            workingDir: join(stacksRoot(), project),
            configFiles: one.files,
            kind: "",
        });

    const inspect = (args: readonly string[]): ExecResult => {
        const wanted = new Set(args.slice(3));
        const lines = [...projects].flatMap(([project, services]) =>
            [...services].filter(([service]) => wanted.has(`${project}-${service}-1`)).map(([service, one]) => JSON.stringify({ service, ref: one.ref, image: one.image })),
        );
        return ok(lines.join("\n"));
    };

    const image = (args: readonly string[]): ExecResult => {
        const asked = args.slice(4);
        if (args[3] === "{{.Id}}") {
            const found = resolve(asked[0] ?? "");
            return found === undefined ? fails(`No such image: ${asked[0]}`) : ok(`${found}\n`);
        }
        const lines = asked.filter(here).map((id) =>
            JSON.stringify({ id, repoDigests: published.has(id) ? [...names].filter(([, held]) => held === id).map(([name]) => `${repo(name)}@${id}`) : [] }),
        );
        return ok(lines.join("\n"));
    };

    const docker: Docker = async (args, { cwd = "" }) => {
        if (!state.answers) {
            return fails("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?");
        }
        switch (args[0]) {
            case "version":
                return ok("29.10.2\n");
            case "ps": {
                const only = args.find((arg) => arg.startsWith("label=com.docker.compose.project="))?.slice("label=com.docker.compose.project=".length);
                return ok([...projects].filter(([name]) => only === undefined || name === only).flatMap(([name, services]) => [...services].map(([service, one]) => row(name, service, one))).join("\n"));
            }
            case "inspect":
                return inspect(args);
            case "image":
                return image(args);
            case "tag": {
                const [, from = "", to = ""] = args;
                const id = [...names.values()].includes(from) ? from : undefined;
                if (id === undefined || state.tagless) {
                    return fails(`No such image: ${from}`);
                }
                names.set(to, id);
                return ok();
            }
            case "compose": {
                if (args[1] === "ls") {
                    return ok("[]");
                }
                const project = args[2] ?? "";
                if (args.at(-1) === "pull") {
                    for (const [service, spec] of Object.entries(composeOf(flags(args, "-f")))) {
                        if (pull(spec.image ?? `${project}-${service}`) === undefined) {
                            return fails(`manifest unknown: ${spec.image}`);
                        }
                    }
                    return ok("", ` web Pulled`);
                }
                return up(project, args, cwd);
            }
            default:
                return fails(`the fake docker does not know ${args.join(" ")}`);
        }
    };
    return {
        docker,
        projects,
        names,
        broken,
        state,
        // A new image under a name in its registry.
        publish: (ref: string, what: string): void => {
            registry.set(withTag(ref), `sha256:${what}`);
            published.add(`sha256:${what}`);
        },
        unpublish: (): void => {
            registry.clear();
            published.clear();
        },
        // Another computer just like this one, `from` being called `to` there.
        copied: (from: string, to: string) =>
            fakeEngine({
                registry: new Map(registry),
                names: new Map([...names].map(([name, named]) => [name.replace(from, to), named])),
                projects: new Map([...projects].map(([project, services]) => [project === from ? to : project, new Map(services)])),
                published: new Set(published),
            }),
        running: (project: string): Readonly<Record<string, RunningService>> => Object.fromEntries(projects.get(project) ?? []),
    };
};
export interface FakeEngine {
    readonly docker: Docker;
    readonly projects: Map<string, Map<string, RunningService>>;
    readonly names: Map<string, string>;
    readonly broken: Set<string>;
    readonly state: { answers: boolean; tagless: boolean };
    readonly publish: (ref: string, what: string) => void;
    readonly unpublish: () => void;
    readonly copied: (from: string, to: string) => FakeEngine;
    readonly running: (project: string) => Readonly<Record<string, RunningService>>;
}

// ---- an agent that can be stopped ---------------------------------------------------------------------------------

// Where an agent dies: at its `at`th change to the world, before it, half-way through it (a file copied or written in
// part), or once it has happened and before the agent knows.
export interface Fuse {
    readonly at: number;
    readonly when: "before" | "half" | "after";
}

// One agent from its start to its end. What it changes on the disk and asks of docker is counted, and once the fuse has
// burnt down nothing it does happens any more.
export class Life {
    readonly calls: string[] = [];
    // The step its operation was written down at, by each of those calls.
    readonly steps: string[] = [];
    step = "before it is taken";
    dead = false;
    readonly opened: { readonly close: () => Promise<void> }[] = [];
    readonly died: Promise<void>;
    private burnt: () => void = () => {};
    private readonly going = new Set<Promise<unknown>>();

    constructor(
        readonly fuse?: Fuse,
        // Whether its disk has hard links.
        readonly links = true,
    ) {
        this.died = new Promise<void>((resolve) => {
            this.burnt = resolve;
        });
    }

    async change<T>(what: string, act: () => Promise<T>, half?: () => Promise<unknown>): Promise<T> {
        if (this.dead) {
            return await new Promise<T>(() => {});
        }
        this.calls.push(what);
        this.steps.push(this.step);
        const last = this.calls.length === this.fuse?.at;
        if (last) {
            this.dead = true;
        }
        const doing = last ? (this.fuse?.when === "before" ? undefined : this.fuse?.when === "half" ? (half ?? act)() : act()) : act();
        if (doing !== undefined) {
            this.going.add(doing);
            await Promise.allSettled([doing]);
            this.going.delete(doing);
        }
        if (last) {
            this.burnt();
        }
        if (this.dead) {
            return await new Promise<T>(() => {});
        }
        return await (doing as Promise<T>);
    }

    // Once what was under way when it died is over, as a kernel finishes a call its process never hears back from.
    async settled(): Promise<void> {
        await this.died;
        await Promise.all(this.going);
        // closed as the kernel does for a process that is gone; one that was closed already answers with a rejection
        await Promise.allSettled(this.opened.map(async (handle) => await handle.close()));
    }
}

const lives = new AsyncLocalStorage<Life>();

const realFs = { ...fsPromises };
const shortened = (path: unknown): string => String(path).split("/").slice(-2).join("/").replace(/\.[0-9a-f]{12}\.tmp$/, ".<staged>");
/** Every change an agent makes on the disk from here on is one it can be stopped at. Once, at the head of a suite, which
    hands in its runner's `mock.module`: this file is imported by a process of its own too, which has none. */
export const stoppableDisk = (replaceModule: (name: string, made: () => unknown) => void): void => {
    const changing =
        <A extends unknown[], T>(name: string, act: (...args: A) => Promise<T>, half?: (...args: A) => Promise<unknown>) =>
        async (...args: A): Promise<T> => {
            const life = lives.getStore();
            return life === undefined ? await act(...args) : await life.change(`${name} ${shortened(args[name === "copyFile" || name === "rename" ? 1 : 0])}`, () => act(...args), half === undefined ? undefined : () => half(...args));
        };
    const stoppable = {
        ...realFs,
        copyFile: changing("copyFile", realFs.copyFile, async (from, to) => {
            const whole = await realFs.readFile(from);
            await realFs.writeFile(to, whole.subarray(0, Math.floor(whole.length / 2)));
        }),
        rename: changing("rename", realFs.rename),
        link: changing("link", async (from: PathLike, to: PathLike) => {
            if (lives.getStore()?.links === false) {
                throw Object.assign(new Error("EPERM: operation not permitted, link"), { code: "EPERM" });
            }
            await realFs.link(from, to);
        }),
        symlink: changing("symlink", realFs.symlink),
        unlink: changing("unlink", realFs.unlink),
        rm: changing("rm", realFs.rm),
        rmdir: changing("rmdir", realFs.rmdir),
        mkdir: changing("mkdir", realFs.mkdir),
        chmod: changing("chmod", realFs.chmod),
        // Opened to be written: a staging file, which is there and empty when it is the last thing that happened. Nothing
        // is flushed: what an agent that stops leaves behind is in the kernel's hands, and thousands of flushes are minutes.
        open: async (...args: Parameters<typeof realFs.open>) => {
            const life = lives.getStore();
            const opened = async (): Promise<Awaited<ReturnType<typeof realFs.open>>> => {
                const handle = await realFs.open(...args);
                handle.sync = async () => {};
                life?.opened.push(handle);
                return handle;
            };
            return life !== undefined && args[1] === "w" ? await life.change(`open ${shortened(args[0])}`, opened) : await opened();
        },
    };
    replaceModule("node:fs/promises", () => ({ ...stoppable, default: stoppable }));
};

export interface FakeAgent {
    readonly operations: StackOperations;
    readonly life: Life;
    readonly logged: string[];
    readonly hooks: { readonly script: string; readonly files: string }[];
    // Runs as this agent: what it changes counts towards its end.
    readonly act: <T>(work: () => Promise<T>) => Promise<T>;
    // Once every operation it took of the stack is over and tidied.
    readonly quiet: (stack: string) => Promise<void>;
}

// The hours pass only as operations sleep; shared by every agent of one computer, as its clock is.
export const fakeClock = (start = Date.parse("2026-12-31T12:00:00Z")) => {
    const clock = { now: start };
    return { now: () => clock.now, pass: (ms: number): void => void (clock.now += ms) };
};

export interface FakeAgentOptions {
    readonly root: string;
    readonly fuse?: Fuse | undefined;
    readonly links?: boolean;
    readonly hook?: (script: string) => ExecResult | undefined;
    readonly probe?: (url: string) => string | undefined;
    readonly onSleep?: () => void;
}

export const fakeAgent = (engine: FakeEngine, clock: ReturnType<typeof fakeClock>, { root, fuse, links, hook: answerHook, probe, onSleep }: FakeAgentOptions): FakeAgent => {
    const life = new Life(fuse, links);
    const logged: string[] = [];
    const hooks: FakeAgent["hooks"][number][] = [];
    const store = operationStore(root);
    // Its own turns: a dead agent holds none of the next one's.
    const turn = keyedLock<string>();
    const docker: Docker = async (args, options) =>
        await life.change(`docker ${args.filter((arg) => !arg.startsWith("/") && !arg.startsWith("{")).join(" ")}`, async () => await engine.docker(args, options));
    const hook: HookRunner = async (script, { env }) =>
        await life.change(`hook ${script}`, async () => {
            hooks.push({ script, files: env["COMPOSE_FILE"] ?? "" });
            return answerHook?.(script) ?? ok(`ran ${script}`);
        });
    const operations = createStackOperations({
        store: {
            ...store,
            put: async (operation) => {
                await store.put(operation);
                life.step = isOver(operation) ? "over" : operation.undoing === undefined ? operation.step : "going back";
            },
        },
        docker,
        long: () => ({ docker, hook }),
        seams: {
            probe: async (url) => probe?.(url),
            sleep: async (ms) =>
                await life.change("sleep", async () => {
                    clock.pass(ms);
                    onSleep?.();
                }),
            now: clock.now,
            userDockerDir: () => "/nonexistent/.docker",
        },
        copy: applyStep,
        turn,
        log: (message) => void logged.push(message),
    });
    return { operations, life, logged, hooks, act: async (work) => await lives.run(life, work), quiet: async (stack) => await turn(stack, async () => {}) };
};

const write = (path: string, text: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
};

// A repository as a push files it for SANDBOX (programs/artifacts.ts), its marker last; the same files in the same folder.
export const pushed = (files: Readonly<Record<string, string>>, owner = SANDBOX): string => {
    const dir = join(sandboxRunsDir(owner), "stack-operations", createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 12));
    for (const [path, text] of Object.entries(files)) {
        write(join(dir, path), text);
    }
    writeFileSync(join(dir, COMPLETE), "sha256\n");
    return dir;
};

export const begin = (id: string, deploy: Partial<DeployStackToolArgs> & Pick<DeployStackToolArgs, "source" | "name" | "commit">, over: Partial<Extract<StackOperationAsk, { op: "begin" }>> = {}): StackOperationAsk => ({
    op: "begin",
    id,
    deploy: { composeFile: "compose.yaml", ...deploy },
    limitSeconds: 14 * 60,
    ...over,
});

// How the operation ended, read as the sandbox reads it; undefined for one this computer does not know.
export const ended = async (operations: StackOperations, id: string, name: string, owner = SANDBOX): Promise<StackOperation | undefined> => {
    let seen: number | undefined;
    for (;;) {
        const { operation } = await operations.ask({ op: "read", id, name, ...(seen === undefined ? {} : { seen, waitSeconds: 5 }) }, GRANTED, owner);
        if (operation === undefined || operation.endedAt !== undefined) {
            return operation;
        }
        seen = operation.revision;
    }
};

// Every path under a stack's folder with what is in it: a file's text and mode, a link's target.
export const folderAsIs = (dir: string): Readonly<Record<string, string>> => {
    const found: Record<string, string> = {};
    const walk = (at: string): void => {
        for (const entry of readdirSync(join(dir, at), { withFileTypes: true })) {
            const path = at === "" ? entry.name : `${at}/${entry.name}`;
            if (entry.isDirectory()) {
                found[`${path}/`] = "";
                walk(path);
            } else if (entry.isSymbolicLink()) {
                found[path] = `-> ${readlinkSync(join(dir, path))}`;
            } else {
                found[path] = `${(statSync(join(dir, path)).mode & 0o777).toString(8)} ${readFileSync(join(dir, path), "utf8")}`;
            }
        }
    };
    try {
        walk("");
    } catch {
        return {};
    }
    return found;
};
