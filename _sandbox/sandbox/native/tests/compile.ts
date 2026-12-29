import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** The compiler build.sh would pick: the system's own first, and one whose programs run. Undefined where there is none. */
export const compiler = (): string | undefined => {
    const dir = mkdtempSync(join(tmpdir(), "native-probe-"));
    try {
        const [source, program] = [join(dir, "probe.c"), join(dir, "probe")];
        writeFileSync(source, "int main(void) { return 0; }\n");
        return ["/usr/bin/clang", "/usr/bin/gcc", "/usr/bin/cc", "clang", "gcc", "cc"].find(
            (name) => spawnSync(name, ["-o", program, source], { stdio: "ignore" }).status === 0 && spawnSync(program).status === 0,
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
};

/** Where the headers of the node on PATH are, as build.sh looks for them. Undefined where it came without. */
export const nodeHeaders = (): string | undefined => {
    const node = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout?.trim() ?? "";
    const headers = join(dirname(node), "../include/node");
    return existsSync(join(headers, "node_api.h")) ? headers : undefined;
};

/** Compiles one C file of the native directory to `output`, with build.sh's warnings as errors. */
export const compile = (cc: string, source: string, output: string, flags: readonly string[] = []): void => {
    const args = ["-O2", "-std=gnu11", "-Wall", "-Wextra", "-Werror", ...flags, "-o", output, join(import.meta.dirname, "..", source)];
    const { status, stderr } = spawnSync(cc, args, { encoding: "utf8" });
    if (status !== 0) {
        throw new Error(`${cc} ${args.join(" ")}\n${stderr}`);
    }
};
