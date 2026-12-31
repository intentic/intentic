import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isLitAndOpen } from "./power.js";

test("the word left in the session's folder spares asking ic only while the screen is on and open", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rest-"));
    mkdirSync(join(dir, "rest"));
    const left = (said: string): void => writeFileSync(join(dir, "rest/state.json"), said);
    expect(await isLitAndOpen(dir)).toBe(false);
    left('{"answered":"","locked":false,"refused":null,"screen":"on","sleeping":null}');
    expect(await isLitAndOpen(dir)).toBe(true);
    for (const said of ['{"locked":true,"screen":"on"}', '{"locked":false,"screen":"dark"}', '{"locked":false,"screen":null}', '{"screen":"on"}', '{"locked":fal']) {
        left(said);
        expect(await isLitAndOpen(dir)).toBe(false);
    }
    expect(await isLitAndOpen(undefined)).toBe(false);
});
