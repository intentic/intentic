// The demo the pictures are of: the one at DEMO_URL, or one started here and stopped again.
import { spawn } from "node:child_process";
import { repoRoot } from "@intentic/constants/node";

const PORT = 47_149;
// A cold start bundles monaco, mermaid and shiki first (READY_MS in _site/demo/scripts/dev.mjs).
const START_SECONDS = 360;

const answers = (url) =>
    fetch(url).then(
        ({ ok }) => ok,
        () => false,
    );

/** @returns {Promise<{ url: string, stop: () => void }>} */
export const openDemo = async () => {
    const given = process.env.DEMO_URL?.replace(/\/$/u, "");
    if (given !== undefined && given !== "") {
        return { url: given, stop: () => {} };
    }
    const url = `http://127.0.0.1:${PORT}/demo`;
    const server = spawn("corepack", ["pnpm", "-C", "_site/demo", "dev", "--port", String(PORT), "--strictPort"], {
        cwd: repoRoot(import.meta.url),
        env: { ...process.env, INTENTIC_PREVIEW_DIRECT: "1" },
        stdio: ["ignore", "ignore", "inherit"],
        detached: true,
    });
    const running = () => server.exitCode === null && server.signalCode === null;
    // The whole group: pnpm's child is the server.
    const stop = () => {
        if (running()) {
            process.kill(-server.pid);
        }
    };
    for (let second = 0; second < START_SECONDS && running(); second++) {
        if (await answers(`${url}/`)) {
            return { url, stop };
        }
        await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    const problem = running() ? `the demo did not answer within ${START_SECONDS} s` : "the demo server stopped before it answered";
    stop();
    throw new Error(problem);
};
