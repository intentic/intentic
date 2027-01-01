import { spawn } from "node:child_process";
import { join } from "node:path";
import { NODE_FLAGS } from "./cachegrind.js";

const runner = join(import.meta.dirname, "counted-process.js");

/** Runs without Valgrind and returns the scenario's canonical JSON result, under the same clock and V8 flags as a count. */
export const scenarioResult = (module: string, cwd: string): Promise<string> =>
    new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [...NODE_FLAGS, runner, module, "result"], {
            cwd,
            env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", LANG: "C.UTF-8", TZ: "UTC" },
            stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
            stdout += chunk;
        });
        child.stderr.on("data", (chunk: string) => {
            stderr += chunk;
        });
        child.on("error", reject);
        child.on("close", (code) => {
            if (code !== 0) {
                reject(new Error(`scenario result for ${module} exited ${code}\n${stderr.slice(-2000)}`));
                return;
            }
            resolve(stdout);
        });
    });
