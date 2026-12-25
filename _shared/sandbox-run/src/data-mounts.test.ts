import { AT_REST_KEY_ENV, AT_REST_KEY_MOUNT, DATA_MOUNTS, SANDBOX_VOLUMES } from "./index.js";
import { asJson, golden } from "./run-cases.testing.js";

// ic cannot import this package, so it keeps copies of DATA_MOUNTS (_hosts/ic/src/sandbox/target_probe.blood), of the
// volumes' destinations (storage.blood) and of the at-rest key's mount (at_rest.rs), and its tests hold each copy to a
// golden file here. `INTENTIC_WRITE_GOLDEN=1` rewrites them, and ic's tests then say whether ic's copies still agree.
test.each([
    ["data-mounts.json", DATA_MOUNTS],
    ["volumes.json", SANDBOX_VOLUMES.map(({ destination }) => destination)],
    ["at-rest.json", { keyMount: AT_REST_KEY_MOUNT, keyEnv: AT_REST_KEY_ENV }],
])("golden/%s is the run contract's own", (name, value) => {
    const { onDisk, expected } = golden(name, asJson(value));
    expect(onDisk).toBe(expected);
});
