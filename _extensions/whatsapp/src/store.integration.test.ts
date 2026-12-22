import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlite } from "@intentic/base/sqlite";
import { openWaStore } from "./store.js";

/* The store outlives the gateway: a restart opens what the last one wrote, and never a file a different version of the
 * gateway laid out. */

const storePath = async (): Promise<string> => join(await mkdtemp(join(tmpdir(), "wa-store-")), "store.db");

test("a store opened again holds what it was told, and one with another schema version is refused", async () => {
    const path = await storePath();
    const first = openWaStore(path);
    first.upsertContacts([{ id: "85512345678@s.whatsapp.net", name: "Vicheta Samnang" }]);
    first.close();
    const second = openWaStore(path);
    expect(second.nameOf("85512345678@s.whatsapp.net")).toBe("Vicheta Samnang");
    second.setMeta("schema_version", "2");
    second.close();

    expect(() => openWaStore(path)).toThrow("whatsapp store schema 2 != 1");
    // Nothing of the refused file was changed, and it was let go of.
    const raw = openSqlite(path);
    expect(raw.prepare("SELECT name FROM contacts").all()).toEqual([{ name: "Vicheta Samnang" }]);
    raw.close();
});
