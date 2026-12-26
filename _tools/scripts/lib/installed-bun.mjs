import { accessSync, constants } from "node:fs";
import { dirname, join } from "node:path";

const startable = (path) => {
    try {
        accessSync(path, constants.X_OK);
        return true;
    } catch {
        return false;
    }
};

// The bun a package's runs use: the nearest installed one from the package up, its own pin and then the workspace root's
// (the lockfile's), the order `pnpm test` puts them first on PATH in. PATH's bun is only for a tree without one. A bare
// `suites` or `node_modules/.bin/suites` otherwise ran whatever bun the shell had: a sandbox image's 1.4.3, older than
// the lockfile's 1.4.5, failed every DOM suite in jsdom's EventTarget (2026-12).
//
// On Windows it is the package's own bun.exe. What pnpm puts in .bin there is scripts, which a spawn without a shell
// cannot start, and a spawn of plain `bun` looks for a bun.exe only: with none on PATH, ci.yml's devices-windows started no
// bun at all and tested nothing, on our machine and then on GitHub's (2026-12).
export const installedBun = (from = process.cwd(), { platform = process.platform, canStart = startable } = {}) => {
    const installed = platform === "win32" ? ["bun", "bin", "bun.exe"] : [".bin", "bun"];
    for (let dir = from; ; dir = dirname(dir)) {
        const bin = join(dir, "node_modules", ...installed);
        if (canStart(bin)) {
            return bin;
        }
        if (dirname(dir) === dir) {
            return "bun";
        }
    }
};
