import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { diskLedger } from "../../system/resources/storage/disk-room/disk-ledger.js";
import type { DiskVerdict } from "../../system/resources/storage/disk-room/disk-room.js";
import { createNixCatchUp } from "./nix-catch-up.js";
import { nixDeclarationRefusal, type NixDeclarationFile, readNixDeclaration, writeNixDeclaration } from "./nix-declaration.js";
import { nixPackagesPath } from "./nix-profile.js";

const GIB = 1024 ** 3;
const file = (path: string, text: string): NixDeclarationFile => ({ path, bytesBase64: Buffer.from(text).toString("base64") });
const packages = (...attrs: string[]): NixDeclarationFile =>
    file(
        "packages.nix",
        `{ pkgs }: with pkgs; [\n  # intentic:packages:begin\n${attrs.map((attr) => `  ${attr}\n`).join("")}  # intentic:packages:end\n]\n`,
    );
const declaring = (...attrs: string[]) => ({ files: [packages(...attrs)] });
const scratch = (): string => mkdtempSync(join(tmpdir(), "nix-catch-up-"));
const inFolder = (root: string, path: string): string => join(dirname(nixPackagesPath(root)), path);

describe("a runner's Nix profile catching up with the declaration its parent sent", () => {
    const setup = (profile: readonly string[] | undefined, profileBytes?: number) => {
        const root = scratch();
        const restores: string[] = [];
        let finish: () => void = () => {};
        const state: { profile: readonly string[] | undefined; verdict: DiskVerdict; judged: number[] } = {
            profile,
            verdict: { allowed: true },
            judged: [],
        };
        const catchUp = createNixCatchUp({
            workspaceRoot: root,
            profile: async () => state.profile,
            profileBytes: async () => profileBytes,
            judge: async (bytes) => {
                state.judged.push(bytes);
                return state.verdict;
            },
            restore: (at) => {
                restores.push(readFileSync(nixPackagesPath(at), "utf8"));
                return new Promise((resolve) => {
                    finish = resolve;
                });
            },
        });
        return { root, restores, state, catchUp, finish: () => finish() };
    };
    const nixPromises = () => diskLedger.standing().filter((promise) => promise.what === "Nix profile");

    it("builds from the first declaration it is sent, which it keeps, and nothing while the profile has every declared package", async () => {
        const { root, restores, catchUp, finish } = setup(undefined);
        expect(await catchUp(declaring("cargo"))).toEqual({ state: "building" });
        expect(restores).toHaveLength(1);
        expect(readFileSync(nixPackagesPath(root), "utf8")).toContain("cargo");
        finish();
        const held = setup(["ripgrep", "fd"]);
        expect(await held.catchUp(declaring("ripgrep"))).toEqual({ state: "current" });
        expect(held.restores).toEqual([]);
    });

    it("never runs two at once, and tries one declaration once, so a build that fails is not retried on every connect", async () => {
        const { restores, catchUp, finish } = setup([]);
        await Promise.all([catchUp(declaring("cargo")), catchUp(declaring("cargo"))]);
        expect(restores).toHaveLength(1);
        finish();
        await waitFor(async () => expect((await catchUp(declaring("cargo"))).state).toBe("tried"));
        expect(restores).toHaveLength(1);
        expect((await catchUp(declaring("cargo", "jq"))).state).toBe("building");
        expect(restores).toHaveLength(2);
        finish();
    });

    it("takes the newest declaration that arrived during a build only once it ended, files and all", async () => {
        const { root, restores, catchUp, finish } = setup([]);
        await catchUp(declaring("cargo"));
        await catchUp(declaring("cargo", "jq"));
        expect(await catchUp(declaring("cargo", "jq", "fd"))).toEqual({ state: "building" });
        expect(readFileSync(nixPackagesPath(root), "utf8")).not.toContain("jq");
        finish();
        await waitFor(() => expect(restores).toHaveLength(2));
        expect(restores[1]).toContain("fd");
        finish();
    });

    it("does not build on a disk without room, says why, and asks again at the next send", async () => {
        const { restores, state, catchUp, finish } = setup(undefined);
        state.verdict = { allowed: false, code: "no-room", reason: "its disk has 9 GB free", leftBytes: 9 * GIB };
        expect(await catchUp({ ...declaring("cargo"), profileBytes: 17 * GIB })).toEqual({ state: "no-room", detail: "its disk has 9 GB free" });
        expect(state.judged).toEqual([17 * GIB]);
        expect(restores).toEqual([]);
        state.verdict = { allowed: true };
        expect((await catchUp({ ...declaring("cargo"), profileBytes: 17 * GIB })).state).toBe("building");
        expect(nixPromises().map((promise) => promise.bytes)).toContain(17 * GIB);
        finish();
        await waitFor(() => expect(nixPromises().map((promise) => promise.bytes)).not.toContain(17 * GIB));
    });

    // What the parent's profile takes beyond the runner's own, and never less than any job needs.
    it.each([
        [17, 7, 10],
        [17, 16, 5],
        [undefined, undefined, 5],
    ])("asks the disk for the difference between profiles of %s and %s GB: %s", async (parent, own, asked) => {
        const { state, catchUp, finish } = setup([], own === undefined ? undefined : own * GIB);
        await catchUp({ ...declaring("cargo"), ...(parent === undefined ? {} : { profileBytes: parent * GIB }) });
        expect(state.judged).toEqual([asked * GIB]);
        finish();
    });
});

describe("the declaration as files", () => {
    it("reaches the other side whole, folders included, and takes away what is no longer sent", async () => {
        const parent = scratch();
        const runner = scratch();
        const sent = [file("config.nix", "{ allowUnfree = true; }"), packages("fd"), file("sdk/android.nix", "{ }")];
        await writeNixDeclaration(parent, sent);
        await writeNixDeclaration(runner, [packages("jq"), file("old.nix", "{ }")]);
        const read = await readNixDeclaration(parent);
        expect(read).toEqual(sent);
        await writeNixDeclaration(runner, read ?? []);
        expect(await readNixDeclaration(runner)).toEqual(sent);
        expect(existsSync(inFolder(runner, "old.nix"))).toBe(false);
    });

    it("leaves a lock the runner's own image wrote while nothing else changed", async () => {
        const root = scratch();
        await writeNixDeclaration(root, [packages("fd"), file("flake.lock", "runner")]);
        await writeNixDeclaration(root, [packages("fd"), file("flake.lock", "parent")]);
        expect(readFileSync(inFolder(root, "flake.lock"), "utf8")).toBe("runner");
        await writeNixDeclaration(root, [packages("fd", "jq"), file("flake.lock", "parent")]);
        expect(readFileSync(inFolder(root, "flake.lock"), "utf8")).toBe("parent");
    });

    it("is none without a packages.nix, and too large a folder is refused", async () => {
        const root = scratch();
        expect(await readNixDeclaration(root)).toBeUndefined();
        mkdirSync(dirname(nixPackagesPath(root)), { recursive: true });
        writeFileSync(inFolder(root, "keep-in-image.json"), "[]");
        expect(await readNixDeclaration(root)).toBeUndefined();
        writeFileSync(nixPackagesPath(root), "x".repeat(1024 * 1024 + 1));
        await expect(readNixDeclaration(root)).rejects.toThrow("too much for a Nix declaration");
    });

    it("may not be put down when a path leaves its folder or it names no packages.nix", () => {
        expect(nixDeclarationRefusal("/w", [packages("fd"), file("sdk/a.nix", "")])).toBeUndefined();
        expect(nixDeclarationRefusal("/w", [packages("fd"), file("../settings.json", "")])).toContain("../settings.json");
        expect(nixDeclarationRefusal("/w", [packages("fd"), file(".", "")])).toContain("outside its folder");
        expect(nixDeclarationRefusal("/w", [file("config.nix", "")])).toContain("packages.nix");
    });
});
