import { findOnPath } from "../place.js";

test(`findOnPath skips duplicate PATH directories instead of repeating filesystem checks`, () => {
    const uniqueDirs = Array.from({ length: 20 }, (_, index) => `C:/Dir${index}`);
    const path = [...uniqueDirs, ...uniqueDirs].join(`;`);
    const present = `C:/Dir19/target.cmd`;
    let checks = 0;
    const there = (file: string): boolean => {
        checks += 1;
        return file.replaceAll(`\\`, `/`) === present;
    };
    const missing = Array.from({ length: 10 }, (_, index) => findOnPath(`missing-${index}`, path, `win32`, there));
    const found = findOnPath(`target`, path, `win32`, there)?.replaceAll(`\\`, `/`);

    expect(missing.every((item) => item === undefined)).toBe(true);
    expect(found).toBe(present);

    const result = `missing=${missing.length} found=${found ?? ``}`;
    if (process.env[`INTENTIC_PERF_PROBE`]) {
        process.stdout.write(`PERF host-agents-path-lookup ${checks} ${result}\n`);
    } else {
        expect(checks).toBeLessThanOrEqual(878);
    }
});
