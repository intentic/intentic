import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { serviceLog } from "./service-run.js";

const dir = mkdtempSync(join(tmpdir(), "service-log-"));
afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
});

const messages = (path: string): string[] =>
    readFileSync(path, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => line.replace(/^\S+ service: /, ""));

test("a service that never stops keeps two files of its log, the newest lines in order", async () => {
    const path = join(dir, "keyring.log");
    // Three lines reach the limit: each is 24 characters of time, 10 of prefix, its word and a newline.
    const log = serviceLog(path, 3 * 41);
    for (let index = 10; index < 30; index += 1) {
        log(`line${index}`);
    }
    await waitFor(() => expect(messages(path).at(-1)).toBe("line29"));
    expect(readdirSync(dir).toSorted()).toEqual(["keyring.log", "keyring.log.1"]);
    const kept = [...messages(`${path}.1`), ...messages(path)];
    expect(kept.length).toBeLessThanOrEqual(6);
    expect(kept).toEqual(Array.from({ length: kept.length }, (_, index) => `line${30 - kept.length + index}`));
});
