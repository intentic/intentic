import { satisfiesEngines } from "@intentic/extension-api";

test.each([
    // Caret on 0.x treats the minor as breaking.
    [`^0.1`, `0.1.7`, true],
    [`^0.1`, `0.2.0`, false],
    [`^0.1.3`, `0.1.2`, false],
    // Caret on 1+ pins the major and floors minor.patch.
    [`^1`, `1.4.2`, true],
    [`^1.2`, `1.1.9`, false],
    [`^1.2.3`, `1.2.3`, true],
    [`^1`, `2.0.0`, false],
    // A bare version is exact.
    [`0.1.0`, `0.1.0`, true],
    [`0.1.0`, `0.1.1`, false],
    // Anything else fails closed.
    [`latest`, `0.1.0`, false],
    [`>=0.1`, `0.1.0`, false],
    [``, `0.1.0`, false],
])(`engines %p on host %s: %p`, (range, version, satisfied) => {
    expect(satisfiesEngines(range, version)).toBe(satisfied);
});
