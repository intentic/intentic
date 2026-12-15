import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createNixCatchUp } from "./nix-catch-up.js";
import { nixPackagesPath } from "./nix-profile.js";

const declaring = (root: string, ...attrs: string[]): void => {
    mkdirSync(dirname(nixPackagesPath(root)), { recursive: true });
    writeFileSync(
        nixPackagesPath(root),
        `{ pkgs }: with pkgs; [\n  # intentic:packages:begin\n${attrs.map((attr) => `  ${attr}\n`).join("")}  # intentic:packages:end\n]\n`,
    );
};

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("a runner's Nix profile catching up after a pull", () => {
    const setup = (profile: readonly string[] | undefined) => {
        const root = mkdtempSync(join(tmpdir(), "nix-catch-up-"));
        const restores: string[] = [];
        let finish: () => void = () => {};
        const state = { profile };
        const catchUp = createNixCatchUp({
            workspaceRoot: root,
            profile: async () => state.profile,
            restore: (at) => {
                restores.push(at);
                return new Promise((resolve) => {
                    finish = resolve;
                });
            },
        });
        return { root, restores, state, catchUp, finish: () => finish() };
    };

    it("starts a rebuild when the pulled declaration names a package the profile lacks, and none while it has them all", async () => {
        const { root, restores, catchUp, state, finish } = setup(["ripgrep"]);
        await catchUp();
        expect(restores).toEqual([]);
        declaring(root, "ripgrep");
        await catchUp();
        expect(restores).toEqual([]);
        declaring(root, "ripgrep", "rustc");
        await catchUp();
        expect(restores).toEqual([root]);
        finish();
        await settled();
        state.profile = ["ripgrep", "rustc"];
        declaring(root, "rustc");
        await catchUp();
        expect(restores).toEqual([root]);
    });

    it("builds a fresh runner's profile, which has none until its first pull brings the declaration", async () => {
        const { root, restores, catchUp } = setup(undefined);
        declaring(root, "cargo");
        await catchUp();
        expect(restores).toEqual([root]);
    });

    it("never runs two at once, and tries one declaration once, so a build that fails is not retried on every pull", async () => {
        const { root, restores, catchUp, finish } = setup([]);
        declaring(root, "cargo");
        await Promise.all([catchUp(), catchUp()]);
        expect(restores).toHaveLength(1);
        await catchUp();
        expect(restores).toHaveLength(1);
        finish();
        await settled();
        await catchUp();
        expect(restores).toHaveLength(1);
        declaring(root, "cargo", "jq");
        await catchUp();
        expect(restores).toHaveLength(2);
    });
});
