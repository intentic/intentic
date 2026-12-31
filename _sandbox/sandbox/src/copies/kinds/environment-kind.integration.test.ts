import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { VERSIONED_STATE_PATHS } from "@intentic/sandbox-contract/state/workspace-state";
import { writeNixDeclaration } from "../../environment/nix/nix-declaration.js";
import { NO_NIX_PACKAGES } from "../../environment/nix/nix-profile.js";
import { approvedPath, customPath } from "../../environment/overlay.js";
import { environmentKind, type EnvironmentSeams } from "./environment-kind.js";
import { imageSandboxAt } from "./image-sandbox.testing.js";
import { carry, itemOf, LISTING, removeSandboxes, stateOf, takeBack, type TestSandbox } from "./kinds.testing.js";

afterEach(removeSandboxes);

const ID = "environment:tools";
const GO = "# ---- go ----\nRUN curl -fsSL https://go.test/go.tgz | tar -xz -C /usr/local";
const OUR_GO = "# ---- go ----\nRUN apt-get install -y golang";
const JQ = "# ---- jq ----\nRUN apt-get install -y jq";
const LFS = "# ---- git-lfs ----\n# Large files in git.\nRUN apt-get install -y git-lfs";

const sandbox = async (custom = "", nix: readonly string[] = []): Promise<TestSandbox> => {
    const made = await imageSandboxAt();
    if (custom !== "") {
        await made.services.files.write(customPath(made.services), `${custom}\n`);
    }
    if (nix.length > 0) {
        await writeNixDeclaration(made.work, declaration(nix));
    }
    return made;
};
const packagesNix = (attrs: readonly string[], own = ""): string =>
    `# The packages.\n{ pkgs }:\nwith pkgs; [\n  # intentic:packages:begin\n${attrs.map((attr) => `  ${attr}\n`).join("")}  # intentic:packages:end\n${own}]\n`;
const file = (path: string, text: string) => ({ path, bytesBase64: Buffer.from(text).toString("base64") });
const declaration = (attrs: readonly string[], own?: string) => [
    file("packages.nix", packagesNix(attrs, own)),
    file("config.nix", "{ }\n"),
    file("flake.lock", "{}"),
];

// The profile's build and the device, neither of which a suite has: what was asked of them is what is checked.
const seams = (at: TestSandbox, asked: string[] = []): EnvironmentSeams => ({
    nix: async ({ files }) => {
        await writeNixDeclaration(at.work, files);
        asked.push("nix");
        return { state: "building" };
    },
    applyLive: async () => void asked.push("live"),
});
const customOf = async (at: TestSandbox): Promise<string | undefined> => await at.services.files.read(customPath(at.services));
const nixOf = async (at: TestSandbox, name = "packages.nix"): Promise<string> => await readFile(join(at.work, ".intentic/config/nix", name), "utf8");

const git = (at: TestSandbox, ...args: string[]): string => execFileSync("git", args, { cwd: at.work, encoding: "utf8" }).trim();

test("copied steps and their undo are each a commit, and leave the owner nothing to commit", async () => {
    const [from, to] = [await sandbox(GO), await sandbox()];
    const target = environmentKind(to.services, seams(to));
    const { placed } = await carry(environmentKind(from.services), { kind: target, at: to }, ID);
    expect(git(to, "status", "--porcelain", "--", ...VERSIONED_STATE_PATHS)).toBe("");
    await takeBack(target, ID, placed);
    expect(git(to, "status", "--porcelain", "--", ...VERSIONED_STATE_PATHS)).toBe("");
    expect(git(to, "log", "--format=%s").split("\n")).toEqual([
        "Settings: copied environment steps taken out",
        "Settings: environment steps copied from another sandbox",
    ]);
});

test("tools arrive approved in a sandbox with none, wait for a rebuild where nothing else can bring them, and go again", async () => {
    const [from, to] = [await sandbox(`${GO}\n\n${LFS}`, ["fd", "intentic.rust"]), await sandbox()];
    const asked: string[] = [];
    const [source, target] = [environmentKind(from.services), environmentKind(to.services, seams(to, asked))];
    expect(await itemOf(source, ID)).toMatchObject({ detail: "go, git-lfs, fd, rust", credentials: false });
    expect(await target.list(LISTING)).toEqual([]);

    const { placed, again } = await carry(source, { kind: target, at: to }, ID);
    expect(asked).toEqual(["nix", "live"]);
    expect(placed.next).toEqual({ kind: "rebuild" });
    expect(await customOf(to)).toBe(`${GO}\n\n${LFS}\n`);
    expect(await to.services.files.read(approvedPath(to.services))).toContain("git-lfs");
    expect(await nixOf(to)).toBe(packagesNix(["fd", "intentic.rust"]));
    expect(stateOf((await itemOf(source, ID))!, await itemOf(target, ID))).toBe("same");
    expect(await again()).toEqual(placed);
    expect(await customOf(to)).toBe(`${GO}\n\n${LFS}\n`);

    await takeBack(target, ID, placed);
    expect(await target.list(LISTING)).toEqual([]);
    // Still there, naming nothing: a missing one is taken for lost and put back from the profile, which has these yet.
    expect(await readdir(join(to.work, ".intentic/config/nix"))).toEqual(["packages.nix"]);
    expect(await nixOf(to)).toBe(NO_NIX_PACKAGES);
});

test("a sandbox with tools of its own keeps them, gets the missing ones, and loses only those on undo", async () => {
    const [from, to] = [await sandbox(`${GO}\n\n${LFS}`, ["fd", "htop"]), await sandbox(`${JQ}\n\n${OUR_GO}`, ["htop", "ripgrep"])];
    const [source, target] = [environmentKind(from.services), environmentKind(to.services, seams(to))];
    expect(stateOf((await itemOf(source, ID))!, await itemOf(target, ID))).toBe("changed");
    const { placed, again } = await carry(source, { kind: target, at: to }, ID);
    expect(await customOf(to)).toBe(`${JQ}\n\n${OUR_GO}\n\n${LFS}\n`);
    expect(await nixOf(to)).toBe(packagesNix(["htop", "ripgrep", "fd"]));
    expect(placed.next).toEqual({ kind: "rebuild", note: "This sandbox keeps its own steps for go." });
    // As after a crash: the second run still knows what the first one added.
    expect(await again()).toEqual(placed);
    // Its own way to have Go is still not theirs, and the list says so.
    expect(stateOf((await itemOf(source, ID))!, await itemOf(target, ID))).toBe("changed");

    // A tool that arrived meanwhile is nobody's to take out.
    await to.services.files.write(customPath(to.services), `${(await customOf(to)) ?? ""}\n# ---- tree ----\nRUN apt-get install -y tree\n`);
    await takeBack(target, ID, placed);
    expect(await customOf(to)).toBe(`${JQ}\n\n${OUR_GO}\n\n# ---- tree ----\nRUN apt-get install -y tree\n`);
    expect(await nixOf(to)).toBe(packagesNix(["htop", "ripgrep"]));
});

test("a program an agent added between two tries stays, then and on undo", async () => {
    const [from, to] = [await sandbox("", ["fd"]), await sandbox()];
    const target = environmentKind(to.services, seams(to));
    const { placed, again } = await carry(environmentKind(from.services), { kind: target, at: to }, ID);
    await writeNixDeclaration(to.work, declaration(["fd", "jless"]));
    await again();
    expect(await nixOf(to)).toBe(packagesNix(["fd", "jless"]));
    await takeBack(target, ID, placed);
    expect(await nixOf(to)).toBe(packagesNix(["jless"]));
});

test("a sandbox with more than the other is the same as it", async () => {
    const [from, to] = [await sandbox(JQ, ["fd"]), await sandbox(`${LFS}\n\n${JQ}`, ["htop", "fd"])];
    expect(stateOf((await itemOf(environmentKind(from.services), ID))!, await itemOf(environmentKind(to.services), ID))).toBe("same");
});

test("steps only an image build can run are refused before anything is written, and no room for the programs leaves all as it was", async () => {
    const [bad, from, to] = [await sandbox("# ---- odd ----\nCOPY --from=tools /x /x"), await sandbox(JQ, ["fd"]), await sandbox()];
    expect(await itemOf(environmentKind(bad.services), ID)).toMatchObject({
        blocked: "One of its steps works only in the image it was written for.",
    });
    await expect(carry(environmentKind(bad.services), { kind: environmentKind(to.services, seams(to)), at: to }, ID, { job: "bad" })).rejects.toThrow(
        "cannot be added here",
    );
    expect(await customOf(to)).toBe(undefined);

    const full: Partial<EnvironmentSeams> = {
        nix: async ({ files }) => {
            await writeNixDeclaration(to.work, files);
            return { state: "no-room", detail: "3 GB are free" };
        },
    };
    await expect(carry(environmentKind(from.services), { kind: environmentKind(to.services, full), at: to }, ID, { job: "full" })).rejects.toThrow(
        "not enough disk space",
    );
    expect(await customOf(to)).toBe(undefined);
    expect(await environmentKind(to.services).list(LISTING)).toEqual([]);
});

test("a list of programs written by hand here stays as it is", async () => {
    const [from, to] = [await sandbox("", ["fd"]), await sandbox()];
    const own = "{ pkgs }: [ pkgs.htop ]\n";
    await mkdir(join(to.work, ".intentic/config/nix"), { recursive: true });
    await writeFile(join(to.work, ".intentic/config/nix/packages.nix"), own);
    await carry(environmentKind(from.services), { kind: environmentKind(to.services, seams(to)), at: to }, ID);
    expect(await nixOf(to)).toBe(own);
});
