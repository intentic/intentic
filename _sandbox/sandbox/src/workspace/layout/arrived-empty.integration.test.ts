import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { workspaceArrivedEmpty } from "./arrived-empty.js";

// Tells the daemon's own furniture from somebody's work by what is in the workspace alone.

let root: string;

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "intentic-arrived-"));
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

it("reads the daemon's own dotted state and the reference shelf as empty", async () => {
    await mkdir(join(root, STATE_DIR, "config"), { recursive: true });
    await mkdir(join(root, ".claude"), { recursive: true });
    await mkdir(join(root, "refs"), { recursive: true });

    expect(workspaceArrivedEmpty(root)).toBe(true);
});

it("reads anything else at all as somebody's work", async () => {
    await mkdir(join(root, "my-project"), { recursive: true });

    expect(workspaceArrivedEmpty(root)).toBe(false);
});

it("reads an AGENTS.md that was already there as somebody's work", async () => {
    await writeFile(join(root, "AGENTS.md"), "# how I work\n");

    expect(workspaceArrivedEmpty(root)).toBe(false);
});

it("reads a root it cannot list as no workspace to fill", () => {
    expect(workspaceArrivedEmpty(join(root, "absent"))).toBe(false);
});
