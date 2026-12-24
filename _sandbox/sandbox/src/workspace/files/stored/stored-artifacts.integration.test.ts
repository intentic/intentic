import { mkdir, mkdtemp, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { artifactDigest, artifactPart, keepArtifactCopy, readArtifact, sha256Of } from "./stored-artifacts.js";

/* An artifact travels between machines only from and into the artifacts folder: a runner's picture is filed here by the
   path its card names (runners/held-turns/runner-pictures.ts), and a runner serves one by that path. */

let root: string;
let outside: string;

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "stored-artifacts-"));
    outside = await mkdtemp(join(tmpdir(), "stored-artifacts-outside-"));
    await mkdir(join(root, ARTIFACTS_DIR, "browser"), { recursive: true });
});

test("a path outside the artifacts folder is neither served nor filed, whichever way it climbs out, and makes no folder there", async () => {
    await writeFile(join(root, "secret.txt"), "not a picture");
    await writeFile(join(outside, "elsewhere.png"), "not ours");
    await symlink(outside, join(root, ARTIFACTS_DIR, "linked"));
    for (const path of ["secret.txt", `${ARTIFACTS_DIR}../../../secret.txt`, `${ARTIFACTS_DIR}linked/elsewhere.png`]) {
        expect([path, await readArtifact(root, path)]).toEqual([path, { kind: "none" }]);
    }
    // Review, 2026-11-23: the folder a copy is filed in was made before its path was checked, up past the workspace into
    // its parent, or wherever a link inside the artifacts folder led.
    const climbed = `${basename(root)}-made`;
    for (const path of ["src/shot.png", `${ARTIFACTS_DIR}../../../../${climbed}/y/x.png`, `${ARTIFACTS_DIR}linked/deep/x.png`, `${ARTIFACTS_DIR}linked/x.png`]) {
        expect([path, await keepArtifactCopy(root, path, Buffer.from("x")), await artifactPart(root, path)]).toEqual([path, undefined, undefined]);
    }
    expect(existsSync(join(dirname(root), climbed))).toBe(false);
    expect([existsSync(join(root, "src")), await readdir(outside)]).toEqual([false, ["elsewhere.png"]]);
});

test("a copy takes its own name when free, keeps one already holding its bytes, and numbers past one holding others", async () => {
    const shot = `${ARTIFACTS_DIR}browser/after.png`;
    expect(await keepArtifactCopy(root, shot, Buffer.from("first"))).toBe(shot);
    expect(await keepArtifactCopy(root, shot, Buffer.from("first"))).toBe(shot);
    expect(await keepArtifactCopy(root, shot, Buffer.from("second"))).toBe(`${ARTIFACTS_DIR}browser/after-2.png`);
    expect(await keepArtifactCopy(root, shot, Buffer.from("second"))).toBe(`${ARTIFACTS_DIR}browser/after-2.png`);
    expect(await readFile(join(root, shot), "utf8")).toBe("first");
    expect(await artifactDigest(root, `${ARTIFACTS_DIR}browser/after-2.png`)).toBe(sha256Of(Buffer.from("second")));
    // A folder the runner's agent made inside the artifacts folder is made here too.
    expect(await keepArtifactCopy(root, `${ARTIFACTS_DIR}probe/run-1/frame.png`, Buffer.from("f"))).toBe(`${ARTIFACTS_DIR}probe/run-1/frame.png`);
});

// A file brought in pieces (runners/held-turns/runner-artifacts.ts) is written beside where it goes and filed by the same
// rule as a copy in one piece, never replacing a file, and leaves no part behind either way.
test("a file brought in pieces is filed by the copy's rule and leaves no part behind", async () => {
    const take = `${ARTIFACTS_DIR}renders/take.mp4`;
    const bring = async (text: string, discard = false): Promise<string | undefined> => {
        const part = await artifactPart(root, take);
        if (part === undefined) {
            throw new Error("no part for a path in the artifacts folder");
        }
        await writeFile(part.real, text);
        if (discard) {
            await part.discard();
            return undefined;
        }
        return part.keep();
    };
    expect(await bring("first")).toBe(take);
    expect(await bring("first")).toBe(take);
    expect(await bring("second")).toBe(`${ARTIFACTS_DIR}renders/take-2.mp4`);
    expect(await bring("third", true)).toBeUndefined();
    expect(await readFile(join(root, take), "utf8")).toBe("first");
    expect((await readdir(join(root, ARTIFACTS_DIR, "renders"))).toSorted()).toEqual(["take-2.mp4", "take.mp4"]);
});
