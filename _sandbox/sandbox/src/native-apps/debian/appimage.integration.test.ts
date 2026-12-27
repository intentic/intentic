import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { putUnpacked, removeUnpacked } from "./appimage.js";
import type { JobContext } from "./jobs.js";

let root = "";

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "unpacked-"));
    await mkdir(join(root, "arrived"));
    await writeFile(join(root, "arrived/app"), "new program");
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

const context: Pick<JobContext, "command"> = {
    command: async (command, args, cwd) =>
        await new Promise((resolve) => {
            execFile(command, [...args], { cwd }, (error, stdout, stderr) => resolve({ code: error === null ? 0 : 1, output: `${stdout}${stderr}` }));
        }),
};

const app = () => ({
    from: join(root, "arrived"),
    folder: join(root, "opt/App"),
    entry: { file: join(root, "entries/app.desktop"), text: "[Desktop Entry]\n" },
});

describe("putUnpacked", () => {
    test("puts the folder and its entry in place of an older one, and takes both out again", async () => {
        await mkdir(join(root, "opt/App"), { recursive: true });
        await writeFile(join(root, "opt/App/of-the-old-one"), "");
        await putUnpacked(context, app());
        expect(await readdir(join(root, "opt"))).toEqual(["App"]);
        expect(await readdir(join(root, "opt/App"))).toEqual(["app"]);
        expect(await readFile(join(root, "opt/App/app"), "utf8")).toBe("new program");
        expect(await readFile(app().entry.file, "utf8")).toBe("[Desktop Entry]\n");
        await removeUnpacked(app());
        expect(await readdir(join(root, "opt"))).toEqual([]);
        expect(await readdir(join(root, "entries"))).toEqual([]);
    });

    test("leaves the app that is here alone when the new one cannot be copied", async () => {
        await mkdir(join(root, "opt/App"), { recursive: true });
        await writeFile(join(root, "opt/App/app"), "old program");
        await expect(putUnpacked(context, { ...app(), from: join(root, "nothing") })).rejects.toThrow("could not be copied");
        expect(await readFile(join(root, "opt/App/app"), "utf8")).toBe("old program");
        expect(await readdir(join(root, "opt"))).toEqual(["App"]);
    });
});
