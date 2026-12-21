import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Services } from "../composition.js";
import { type AutostartApp, autostartDocument, runAutostart } from "./autostart.js";

/* WHAT EVERY BOOT AFTER THE FIRST DEPENDS ON. */

let root: string;
let started: { key: string; spec: { command: string; cwd: string } }[];

const services = (): Services =>
    ({
        workspace: { root },
        config: { zone: "sbx.test", connectToken: "", sandbox: { publicUrl: "" } },
        processes: { start: jest.fn((key: string, spec: { command: string; cwd: string }) => Promise.resolve(void started.push({ key, spec }))) },
    }) as unknown as Services;

const app = async (repo: string, name: string, pkg: string | undefined): Promise<void> => {
    const dir = join(root, repo, "_apps", name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), pkg === undefined ? "{}\n" : `${JSON.stringify({ name: pkg, scripts: { dev: "astro dev" } })}\n`);
};

// The file as the owner writes it, or as an earlier release's seed left it.
const listed = async (...apps: readonly AutostartApp[]): Promise<void> => {
    const file = join(root, autostartDocument.path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify({ apps })}\n`);
};
const DEV = "pnpm --filter {pkg} dev";

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "intentic-autostart-"));
    started = [];
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

describe("autostart", () => {
    it("starts what is listed, under the process manager's key, with the app's real package name filled in", async () => {
        await app("site", "landing", "@app_/landing");
        await listed({ repo: "site", app: "landing", dev: DEV });

        expect(await runAutostart(services())).toEqual({ started: ["site--landing"], skipped: [] });
        expect(started).toHaveLength(1);
        expect(started[0]?.key).toBe("site--landing");
        expect(started[0]?.spec.cwd).toBe(join(root, "site"));
        expect(started[0]?.spec.command).toContain("pnpm --filter @app_/landing dev");
    });

    it("skips an app whose folder is gone or unnamed, and says so, without touching the rest", async () => {
        await app("site", "landing", "@app_/landing");
        await app("site", "nameless", undefined);
        await listed({ repo: "site", app: "gone", dev: DEV }, { repo: "site", app: "nameless", dev: DEV }, { repo: "site", app: "landing", dev: DEV });

        expect(await runAutostart(services())).toEqual({
            started: ["site--landing"],
            skipped: [
                { key: "site--gone", why: "its folder is gone" },
                { key: "site--nameless", why: "no named package.json" },
            ],
        });
        expect(started.map((entry) => entry.key)).toEqual(["site--landing"]);
    });

    it("starts nothing on a workspace with no list, which is every new one", async () => {
        expect(await runAutostart(services())).toEqual({ started: [], skipped: [] });
        expect(started).toEqual([]);
    });
});
