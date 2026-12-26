import { existsSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startByWriting } from "./autostart.js";

const files = () => {
    const dir = mkdtempSync(join(tmpdir(), "autostart-"));
    return { entry: join(dir, "agent.desktop"), release: join(dir, "release.json") };
};

describe("startByWriting", () => {
    it("writes the entry again as it was, which is what Intentic OS starts it on", async () => {
        const { entry, release } = files();
        writeFileSync(release, "{}");
        writeFileSync(entry, "[Desktop Entry]\n");
        utimesSync(entry, 1, 1);
        expect(await startByWriting(entry, release)).toBe(true);
        expect(readFileSync(entry, "utf8")).toBe("[Desktop Entry]\n");
        expect(statSync(entry).mtimeMs).toBeGreaterThan(1000);
    });

    it("starts nothing without an entry, or on a system that does not read the folder by itself", async () => {
        const { entry, release } = files();
        writeFileSync(release, "{}");
        expect(await startByWriting(entry, release)).toBe(false);
        expect(existsSync(entry)).toBe(false);
        writeFileSync(entry, "[Desktop Entry]\n");
        expect(await startByWriting(entry, `${release}.none`)).toBe(false);
    });
});
