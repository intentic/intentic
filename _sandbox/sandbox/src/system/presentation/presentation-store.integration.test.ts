import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { filePresentationStore } from "./presentation-store.js";

// What GET /system/presentation answers and `ic` reads through `docker cp` for a sandbox's name and logo: kept in the
// shape `ic` parses, written once per change, and never guessed from a file that is not one.

const logo = "data:image/webp;base64,AA==";

test("the copy is written in the shape the host reads, and read back as written", async () => {
    const root = await mkdtemp(join(tmpdir(), "presentation-"));
    const store = filePresentationStore(root);
    expect(await store.read()).toBeUndefined();

    const copy = { name: "radarsu-intentic", image: logo, digest: "02b432befa9d920e3ee21b6ef5d0a5e6", at: "2026-11-09T12:00:00.000Z" };
    expect(await store.keep(copy)).toEqual(copy);
    expect(await store.read()).toEqual(copy);
    expect(JSON.parse(await readFile(join(root, "presentation.json"), "utf8"))).toEqual(copy);
    // The host reads it as someone other than the daemon's user: nothing in it is a secret.
    expect((await stat(join(root, "presentation.json"))).mode & 0o777).toBe(0o644);
});

