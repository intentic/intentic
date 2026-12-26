import { ARTIFACTS_DIR, isFiledArtifact, isLeftArtifact, pathInArtifacts } from "./artifacts-dir.js";

test("a path from the artifacts folder, however much of the way there it says", () => {
    const path = "blood-port/cut-over.md";
    for (const reference of [path, `./${path}`, `artifacts/${path}`, `records/artifacts/${path}/`, `${ARTIFACTS_DIR}${path}`, `/work/${ARTIFACTS_DIR}${path}`]) {
        expect(pathInArtifacts(reference)).toBe(path);
    }
    // A folder that only shares the name is its own.
    expect(pathInArtifacts("build/artifacts/app.zip")).toBe("build/artifacts/app.zip");
});

test("what an agent left there is told from what the sandbox files there", () => {
    const paths = [`${ARTIFACTS_DIR}audit/report.md`, `${ARTIFACTS_DIR}browser-notes.md`, `${ARTIFACTS_DIR}browser/page-1.yml`, `${ARTIFACTS_DIR}attachments/x/a.png`, `${ARTIFACTS_DIR}shown/c1/0a/a.png`, ARTIFACTS_DIR, "docs/report.md"];
    expect(paths.map(isLeftArtifact)).toEqual([true, true, false, false, false, false, false]);
    expect(paths.map(isFiledArtifact)).toEqual([false, false, true, true, true, false, false]);
});
