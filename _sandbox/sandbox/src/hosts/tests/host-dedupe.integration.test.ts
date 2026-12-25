import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { filePeerStore } from "../../peers/peer-store.js";
import { revokeSuperseded } from "../host-dedupe.js";
import { HOST_PEER } from "../host-peer.js";

// The dedupe's "made before it" is the enrollment store's own order, so it is checked on the real store.

const ROG = "m-f9491b45-2639-4a69-9e4e-c4697c0403d6";

const quiet = unstubbed<Services["logger"]>("logger", { info: () => undefined });

test("re-pairing a key that already exists moves it to the end, so it counts as the newest", async () => {
    const hosts = filePeerStore(mkdtempSync(join(tmpdir(), "host-dedupe-")), HOST_PEER.store);
    for (const id of ["desk", "rog", "desk"]) {
        await hosts.enroll(hosts.mintPairing(id).token);
        await hosts.amend(id, { machineId: ROG });
    }
    const asleep = unstubbed<Services["hostHub"]>("hostHub", { online: () => false });
    expect(await revokeSuperseded({ hosts, hostHub: asleep, logger: quiet })).toEqual(["rog"]);
    expect((await hosts.list()).map((entry) => entry.id)).toEqual(["desk"]);
});
