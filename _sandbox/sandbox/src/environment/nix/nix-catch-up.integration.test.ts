import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { diskLedger } from "../../system/resources/storage/disk-room/disk-ledger.js";
import type { DiskVerdict } from "../../system/resources/storage/disk-room/disk-room.js";
import { createNixCatchUp } from "./nix-catch-up.js";
import { nixDeclarationHash, nixDeclarationRefusal, type NixDeclarationFile, readNixDeclaration, writeNixDeclaration } from "./nix-declaration.js";
import { nixDeclaresSomething, nixPackagesPath, type NixProfileProvenance } from "./nix-profile.js";

const GIB = 1024 ** 3;
const file = (path: string, text: string): NixDeclarationFile => ({ path, bytesBase64: Buffer.from(text).toString("base64") });
const packages = (...attrs: string[]): NixDeclarationFile =>
    file(
        "packages.nix",
        `{ pkgs }: with pkgs; [\n  # intentic:packages:begin\n${attrs.map((attr) => `  ${attr}\n`).join("")}  # intentic:packages:end\n]\n`,
    );
const declaring = (...attrs: string[]) => ({ files: [packages(...attrs)] });
const provenanceOf = (packagesList: readonly string[], files: readonly NixDeclarationFile[], sourceHash?: string): NixProfileProvenance => {
    const provenance: NixProfileProvenance = {
        packages: packagesList,
        declarationHash: nixDeclarationHash(files),
    };
    if (sourceHash !== undefined) {
        return { ...provenance, sourceHash };
    }
    return provenance;
};
const scratch = (): string => mkdtempSync(join(tmpdir(), "nix-catch-up-"));
const inFolder = (root: string, path: string): string => join(dirname(nixPackagesPath(root)), path);

describe("a runner's Nix profile catching up with the declaration its parent sent", () => {
    const setup = (profile: NixProfileProvenance | undefined, profileBytes?: number) => {
        const root = scratch();
        const restores: string[] = [];
        let finish: () => void = () => {};
        const state: { profile: NixProfileProvenance | undefined; verdict: DiskVerdict; judged: number[] } = {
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

    it("builds from the first declaration it is sent, which it keeps, and nothing when provenance matches", async () => {
        const { root, restores, state, catchUp, finish } = setup(undefined);
        expect(await catchUp(declaring("cargo"))).toEqual({ state: "building" });
        expect(restores).toHaveLength(1);
        expect(readFileSync(nixPackagesPath(root), "utf8")).toContain("cargo");
        state.profile = provenanceOf(["cargo"], declaring("cargo").files);
        finish();
        await waitFor(async () => expect(await catchUp(declaring("cargo"))).toEqual({ state: "current" }));
        expect(restores).toHaveLength(1);
        // Same declaration with only flake.lock or keep-in-image.json different stays current with no rebuild.
        expect(await catchUp({ files: [...declaring("cargo").files, file("flake.lock", "other"), file("keep-in-image.json", `{"fd":"stay"}`)] })).toEqual({
            state: "current",
        });
        expect(restores).toHaveLength(1);
    });

    it("rebuilds when a custom expression, same-name definition, extra file, or removed package changes the declaration", async () => {
        const base = [
            packages("fd"),
            file("config.nix", "{ }\n"),
            file("sdk/android.nix", "{ version = \"1\"; }\n"),
        ];
        const { restores, state, catchUp, finish } = setup(provenanceOf(["fd"], base));
        // Unchanged declaration does not trigger a rebuild.
        expect(await catchUp({ files: base })).toEqual({ state: "current" });
        expect(restores).toEqual([]);

        // Custom expression added after markers with no new marker attr triggers restore.
        const withCustom = [
            file(
                "packages.nix",
                `{ pkgs }: with pkgs; [\n  # intentic:packages:begin\n  fd\n  # intentic:packages:end\n  (pkgs.writeShellScriptBin "mytool" "echo v1")\n]\n`,
            ),
            file("config.nix", "{ }\n"),
            file("sdk/android.nix", "{ version = \"1\"; }\n"),
        ];
        expect(await catchUp({ files: withCustom })).toEqual({ state: "building" });
        expect(restores).toHaveLength(1);
        state.profile = provenanceOf(["fd"], withCustom);
        finish();
        await waitFor(async () => expect(await catchUp({ files: withCustom })).toEqual({ state: "current" }));

        // Same-name package definition changed ("echo v1" -> "echo v2") triggers restore.
        const sameNameChanged = withCustom.map((entry) =>
            entry.path === "packages.nix" ? file("packages.nix", Buffer.from(entry.bytesBase64, "base64").toString("utf8").replace("echo v1", "echo v2")) : entry,
        );
        expect(await catchUp({ files: sameNameChanged })).toEqual({ state: "building" });
        expect(restores).toHaveLength(2);
        state.profile = provenanceOf(["fd"], sameNameChanged);
        finish();
        await waitFor(async () => expect(await catchUp({ files: sameNameChanged })).toEqual({ state: "current" }));

        // Helper file changed without touching packages.nix triggers restore.
        const helperChanged = sameNameChanged.map((entry) =>
            entry.path === "sdk/android.nix" ? file("sdk/android.nix", "{ version = \"2\"; }\n") : entry,
        );
        expect(await catchUp({ files: helperChanged })).toEqual({ state: "building" });
        expect(restores).toHaveLength(3);
        state.profile = provenanceOf(["fd"], helperChanged);
        finish();
        await waitFor(async () => expect(await catchUp({ files: helperChanged })).toEqual({ state: "current" }));

        // Markerless custom expression changed triggers restore even though marker attrs are empty on both sides.
        const markerlessV1 = [file("packages.nix", `{ pkgs }: [ (pkgs.writeShellScriptBin "only" "v1") ]\n`)];
        const markerlessV2 = [file("packages.nix", `{ pkgs }: [ (pkgs.writeShellScriptBin "only" "v2") ]\n`)];
        const markerless = setup(provenanceOf([], markerlessV1));
        expect(await markerless.catchUp({ files: markerlessV1 })).toEqual({ state: "current" });
        expect(await markerless.catchUp({ files: markerlessV2 })).toEqual({ state: "building" });
        markerless.state.profile = provenanceOf([], markerlessV2);
        markerless.finish();
        await waitFor(async () => expect(await markerless.catchUp({ files: markerlessV2 })).toEqual({ state: "current" }));

        // A profile carrying an extra package that was removed from the declaration rebuilds to match.
        const extra = setup(provenanceOf(["ripgrep", "fd"], declaring("ripgrep", "fd").files));
        expect(await extra.catchUp(declaring("ripgrep"))).toEqual({ state: "building" });
        extra.finish();
    });

    it("accepts a matching sourceHash from pre-scaffolding restore without rebuilding, and clears tried only on matching build", async () => {
        const bare = declaring("fd").files;
        const scaffolded = [...bare, file("config.nix", "{ }\n"), file("flake.nix", "{ }\n")];
        const { restores, catchUp } = setup(provenanceOf(["fd"], scaffolded, nixDeclarationHash(bare)));
        expect(await catchUp({ files: bare })).toEqual({ state: "current" });
        expect(restores).toEqual([]);

        // Rollback H1 -> H2 -> H1 rebuilds H1 cleanly after H1 previously succeeded.
        const h1 = declaring("cargo").files;
        const h2 = declaring("cargo", "jq").files;
        const rb = setup(undefined);
        expect(await rb.catchUp({ files: h1 })).toEqual({ state: "building" });
        rb.state.profile = provenanceOf(["cargo"], h1);
        rb.finish();
        await waitFor(async () => expect(await rb.catchUp({ files: h1 })).toEqual({ state: "current" }));
        expect(await rb.catchUp({ files: h2 })).toEqual({ state: "building" });
        rb.state.profile = provenanceOf(["cargo", "jq"], h2);
        rb.finish();
        await waitFor(async () => expect(await rb.catchUp({ files: h2 })).toEqual({ state: "current" }));
        expect(await rb.catchUp({ files: h1 })).toEqual({ state: "building" });
        expect(rb.restores).toHaveLength(3);
        rb.finish();
    });

    it("leaves an empty declaration alone when there is no profile, and detects custom expressions anywhere outside markers", async () => {
        const empty = [file("packages.nix", "{ pkgs }:\nwith pkgs; [\n  # intentic:packages:begin\n  # intentic:packages:end\n]\n")];
        const { restores, catchUp } = setup(undefined);
        expect(await catchUp({ files: empty })).toEqual({ state: "current" });
        expect(restores).toEqual([]);
        expect(nixDeclaresSomething(Buffer.from(empty[0]!.bytesBase64, "base64").toString("utf8"))).toBe(false);
        expect(nixDeclaresSomething("{ pkgs }:\nlet t = pkgs.jq; in\nwith pkgs; [\n  t\n  # intentic:packages:begin\n  # intentic:packages:end\n]\n")).toBe(true);
    });

    it("never runs two at once, and tries one declaration once, so a build that fails is not retried on every connect", async () => {
        const { restores, catchUp, finish } = setup({ packages: [] });
        await Promise.all([catchUp(declaring("cargo")), catchUp(declaring("cargo"))]);
        expect(restores).toHaveLength(1);
        finish();
        await waitFor(async () => expect((await catchUp(declaring("cargo"))).state).toBe("tried"));
        expect(restores).toHaveLength(1);
        // Same declaration with a different flake.lock stays tried.
        expect((await catchUp({ files: [...declaring("cargo").files, file("flake.lock", "new-lock")] })).state).toBe("tried");
        expect(restores).toHaveLength(1);
        expect((await catchUp(declaring("cargo", "jq"))).state).toBe("building");
        expect(restores).toHaveLength(2);
        finish();
        await waitFor(async () => expect((await catchUp(declaring("cargo", "jq"))).state).toBe("tried"));
        // Changing config.nix also counts as a new declaration and tries again.
        expect((await catchUp({ files: [...declaring("cargo", "jq").files, file("config.nix", "{ allowUnfree = true; }\n")] })).state).toBe("building");
        expect(restores).toHaveLength(3);
        finish();
    });

    it("takes the newest declaration that arrived during a build only once it ended, files and all", async () => {
        const { root, restores, catchUp, finish } = setup({ packages: [] });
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
        const { state, catchUp, finish } = setup({ packages: [] }, own === undefined ? undefined : own * GIB);
        const sent = parent === undefined ? declaring("cargo") : { ...declaring("cargo"), profileBytes: parent * GIB };
        await catchUp(sent);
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
