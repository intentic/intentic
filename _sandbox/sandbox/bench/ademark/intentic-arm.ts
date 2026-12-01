import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { sleep } from "@intentic/base/async";
import { docker } from "../docker.js";
import { type IntenticBox, removeBox, type SettingValue, startBox } from "../intentic-box.js";
import { type Arm, type ArmInput, EFFORT, MODEL, type SendOptions } from "./arms.js";
import { PROXY_ENV } from "./capture.js";
import { NETWORK } from "./network.js";

// Intentic as shipped in a throwaway box (../intentic-box.ts), on the capture network with its traffic through the
// sidecar, the arena as the workspace root.

const INTENTIC = "ademark-intentic";
const VOLUME_PREFIX = "ademark";
const CA_PATH = "/usr/local/share/ca-certificates/ademark-mitm.crt";

// The arm's input: the image, optionally a dev snapshot (dev-overlay.ts) whose dists replace the image's own, and the
// settings to pin before the first turn.
type IntenticInput = ArmInput & {
    readonly image: string;
    readonly dev?: string | undefined;
    readonly settings?: Readonly<Record<string, SettingValue>> | undefined;
};

export const intenticArm = (input: IntenticInput): Arm => {
    let turn = 0;
    let box: IntenticBox | undefined;
    const started = (): IntenticBox => {
        if (box === undefined) {
            throw new Error("the Intentic arm was used before start()");
        }
        return box;
    };
    return {
        name: "intentic",
        version: async () => {
            const digest = (await docker(["image", "inspect", input.image, "--format", "{{index .RepoDigests 0}}"])).trim();
            return input.dev === undefined ? digest : `${digest} + dev dists from ${input.dev}`;
        },
        start: async () => {
            box = await startBox({
                name: INTENTIC,
                image: input.image,
                token: input.token,
                volumePrefix: VOLUME_PREFIX,
                network: NETWORK,
                env: { ...PROXY_ENV, NODE_USE_ENV_PROXY: "1", NODE_EXTRA_CA_CERTS: CA_PATH },
                files: [{ from: input.caPath, to: CA_PATH }],
                dev: input.dev,
                settings: input.settings,
                workspace: input.arena,
            });
        },
        send: async (prompt, { capMs, quietMs }: SendOptions) => {
            turn += 1;
            return started().sendTurn(`ademark-${Date.now().toString(36)}-${turn}`, prompt, { model: MODEL, effort: EFFORT, capMs, quietMs });
        },
        exportMain: async (dest) => {
            const { daemon, fleet } = started();
            // A conversation's work reaches main when a person presses Land; the bench presses it for every conversation
            // that has work waiting, the click a user would make.
            for (const agent of await fleet()) {
                if (agent.status === "ready" || agent.status === "idle") {
                    // A refused land (nothing to merge, a conflict) is reported and the grade shows what main holds.
                    await daemon("POST", `/agents/${agent.id}/land`, { id: agent.id }).catch((error) => {
                        process.stderr.write(`land ${agent.id} refused: ${errorMessage(error)}\n`);
                    });
                }
            }
            await sleep(5000);
            await docker(["cp", `${INTENTIC}:${WORKSPACE_ROOT}/.`, dest]);
            // On a volume /work/.git is the git dir itself. Where the daemon keeps it elsewhere it is a `gitdir:` pointer
            // (no core.worktree set), and the real one replaces it, so the copy is an ordinary checkout the grader can
            // diff against arena-v1.
            const pointerFile = (await stat(join(dest, ".git")).catch(undefinedIfMissing))?.isFile() === true;
            const pointer = pointerFile ? /^gitdir: (.+)$/m.exec(await readFile(join(dest, ".git"), "utf8"))?.[1]?.trim() : undefined;
            if (pointer !== undefined) {
                await rm(join(dest, ".git"), { force: true });
                await docker(["cp", `${INTENTIC}:${pointer}/.`, join(dest, ".git")]);
            }
        },
        stop: async () => {
            box = undefined;
            await removeBox(INTENTIC, VOLUME_PREFIX);
        },
    };
};
