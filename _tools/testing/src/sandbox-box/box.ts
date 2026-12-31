import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { docker, labelOf } from "./docker.js";
import { Hand, type Ready, type RunningProcess } from "./hand.js";

// A throwaway sandbox from any image, to break and to measure: unauthenticated and without a public address, as
// _tools/scripts/image/smoke-image.sh boots one, and otherwise shaped as an owner's is (`ic sandbox run`): the two
// capabilities, an init, a memory cap. AppArmor is off because its default profile keeps the cgroup filesystem read-only,
// and a sandbox without cgroups of its own is not the one most owners run.

const OWNERS_SHAPE = [
    "--init",
    "--cap-add=SYS_ADMIN",
    "--cap-add=SYS_PTRACE",
    "--security-opt=apparmor=unconfined",
    "--memory=4g",
    "--memory-swap=5g",
];

const READY_WITHIN_MS = 120_000;

export interface PlacedFile {
    readonly to: string;
    readonly content: string | Uint8Array;
    readonly mode?: number;
}

export interface BoxOptions {
    readonly image: string;
    /** The run it belongs to (docker.ts `removeRun`). */
    readonly run: string;
    readonly name: string;
    readonly env?: Readonly<Record<string, string>>;
    /** `docker create` flags on top of an owner's; a later one wins. */
    readonly flags?: readonly string[];
    /** Runs instead of the image's entrypoint. */
    readonly entrypoint?: readonly [string, ...string[]];
    /** Written into the container before it starts. */
    readonly files?: readonly PlacedFile[];
}

export class Box {
    private joined: Hand | undefined;

    private constructor(
        readonly container: string,
        private readonly options: BoxOptions,
    ) {}

    /** Created with its files in place, not started. */
    static async create(options: BoxOptions): Promise<Box> {
        const { image, run, name, env = {}, flags = [], entrypoint, files = [] } = options;
        const container = `intentic-box-${run}-${name}`;
        const [program, ...args] = entrypoint ?? [];
        await docker([
            "create",
            "--name",
            container,
            "--label",
            labelOf(run),
            ...OWNERS_SHAPE,
            ...Object.entries(env).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
            ...flags,
            ...(program === undefined ? [] : ["--entrypoint", program]),
            image,
            ...args,
        ]);
        const box = new Box(container, options);
        await box.place(files);
        return box;
    }

    /** Created, started and ready. */
    static async ready(options: BoxOptions): Promise<Box> {
        const box = await Box.create(options);
        await box.start();
        await box.untilReady();
        return box;
    }

    // One file at a time into a folder that is there, and /faults whole: a copied folder's mode replaces the one it lands on.
    private async place(files: readonly PlacedFile[]): Promise<void> {
        const stage = mkdtempSync(join(tmpdir(), "sandbox-box-"));
        try {
            for (const { to, content, mode } of [{ to: "/faults/.here", content: "" } as PlacedFile, ...files]) {
                mkdirSync(join(stage, dirname(to)), { recursive: true });
                writeFileSync(join(stage, to), content, { mode: mode ?? 0o644 });
            }
            await docker(["cp", join(stage, "faults"), `${this.container}:/`]);
            for (const { to } of files.filter((file) => !file.to.startsWith("/faults/"))) {
                await docker(["cp", join(stage, to), `${this.container}:${to}`]);
            }
        } finally {
            rmSync(stage, { recursive: true, force: true });
        }
    }

    get hand(): Hand {
        if (this.joined === undefined) {
            throw new Error(`${this.container} is not started`);
        }
        return this.joined;
    }

    async start(): Promise<void> {
        await docker(["start", this.container]);
        await this.reach();
    }

    /** Reaches in again, once the container was started again and the hand before ended with it. */
    async reach(): Promise<void> {
        this.joined?.leave();
        this.joined = await Hand.join(this.container, this.options.image, this.options.run);
    }

    /** Stopped as an update or `docker restart` stops it, and started again. */
    async restart(): Promise<void> {
        this.joined?.leave();
        await docker(["restart", "--timeout", "10", this.container]);
        await this.reach();
    }

    async untilReady(options: { readonly after?: number; readonly timeoutMs?: number } = {}): Promise<Extract<Ready, { ready: true }>> {
        const ready = await this.hand.ready({ timeoutMs: READY_WITHIN_MS, ...options });
        if (!ready.ready) {
            const logs = await docker(["logs", "--tail", "15", this.container]).catch(() => "");
            throw new Error(`the sandbox never became ready: ${ready.last}\n${logs.slice(-2_000)}`.trim());
        }
        return ready;
    }

    /** Runs a script inside, as `docker exec` does: in the sandbox's limits, so not once it is out of processes. */
    exec(script: string, timeoutMs?: number): Promise<string> {
        return docker(["exec", this.container, "bash", "-c", script], timeoutMs);
    }

    /** The same, left running. */
    async launch(script: string): Promise<void> {
        await docker(["exec", "--detach", this.container, "bash", "-c", script]);
    }

    async state(): Promise<{ readonly restarts: number; readonly startedAt: number }> {
        const said = await docker(["inspect", "--format", "{{.RestartCount}} {{.State.StartedAt}}", this.container]);
        const [restarts, startedAt = ""] = said.trim().split(" ");
        return { restarts: Number(restarts), startedAt: Date.parse(startedAt) };
    }

    private async one(what: string, is: (found: RunningProcess) => boolean): Promise<RunningProcess> {
        const found = (await this.hand.processes()).find(is);
        if (found === undefined) {
            throw new Error(`${what} is not running in ${this.container}`);
        }
        return found;
    }

    netd(): Promise<RunningProcess> {
        return this.one("netd", isNetd);
    }

    daemon(): Promise<RunningProcess> {
        return this.one("the daemon", isDaemon);
    }
}

export const isNetd = ({ args }: RunningProcess): boolean => args.startsWith("/opt/sandbox/netd/intentic-netd");
export const isDaemon = ({ args }: RunningProcess): boolean => args.startsWith("node ") && args.includes("/opt/sandbox/dist/main.js");
export const isBackendHost = ({ args }: RunningProcess): boolean => args.includes("/dist/extensions/backend/");

/** Whether two sightings are of one process, its pid not handed to another in between. */
export const sameProcess = (a: RunningProcess, b: RunningProcess): boolean => a.pid === b.pid && a.startedAt === b.startedAt;

/** The environment that switches on rebuilt parts of the daemon, `all` or names (_sandbox/sandbox/src/seams/rebuilt-parts.ts). */
export const partsEnv = (parts: string): Readonly<Record<string, string>> => (parts === "" ? {} : { INTENTIC_REBUILT_PARTS: parts });

/** `image` by its id, pulled unless this engine holds it: a tag may be moved by another build while a run goes on. */
export const heldImage = async (image: string): Promise<string> => {
    const id = async (): Promise<string> => (await docker(["image", "inspect", "--format", "{{.Id}}", image])).trim();
    return id().catch(async () => {
        await docker(["pull", image], 3_600_000);
        return id();
    });
};

/** The sandbox release in `image`, as its daemon would give it: no label says. */
export const versionIn = async (image: string, run: string): Promise<string> => {
    const say = 'const { version } = require("/opt/sandbox/package.json"); console.log(version)';
    return (await docker(["run", "--rm", "--label", labelOf(run), "--entrypoint", "node", image, "-e", say])).trim();
};
