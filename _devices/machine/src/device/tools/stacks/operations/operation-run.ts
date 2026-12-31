import { delimiter, join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { pathExists } from "@intentic/base/fs";
import type { StackImagePins, StackOperationWentBack, StackRegistryLogin } from "@intentic/sandbox-contract/schemas/device-stacks";
import type { Log } from "@intentic/local-agent";
import { type DeploySeams, deploySteps, type HookName, placeState, recordOf, refuseTakeover, runHook } from "../deploy.js";
import { readDigests, readServiceImages, type ServiceImage, waitHealthy } from "../deploy-health.js";
import { composeFileIn, copySteps, type CopyStep, DEPLOY_RECORD, readDeployRecord, recordDeploy, refuseOtherOwner, STACK_STATE_DIR } from "../stack-folder.js";
import { DOCKER_DIR, ENV_FILE, hideSecrets, PINS_FILE, readPins, refuseHandPlacedEnv, secretsIn, stackDockerConfig, writePins } from "../stack-state.js";
import { clipped, composeArgs, type Docker, readStacks, READ_TIMEOUT_MS, runSteps, stacksChanged } from "../stacks.js";
import { holdImages, pinsFor } from "./held-images.js";
import { leftoverGone } from "./operation-process.js";
import { isOver, type OperationStore, reached, type Step, type StoredOperation } from "./operation-store.js";
import { changingSteps, dropBefore, flushPlaced, putBack, recordBefore, saveBefore, setAside } from "./stack-before.js";

/* ONE OPERATION CARRIED OUT (operations.ts takes them and hands each here in its stack's turn). It ends on the new version
   or on the one before, whatever stops in between:

     accepted, saving   nothing of the stack has changed; what it held is being kept (stack-before.ts)
     placing            the new files, `.env`, logins and pins go in; everything they replace is kept
     placed             all of it is in place and on the disk
     preDeploy          the hook runs; compose has not been asked for anything
     pull, up, health   compose, then the wait for it to come up
     postDeploy         the hook runs on the healthy stack
     finishing          the images it runs are read, and the deploy is recorded as one that came up

   Each is written down before it begins. A FAILURE before `up` puts the files back, and the containers were never touched.
   From `up` on it goes back when the sandbox said what to and that is what was here (`goesBack`): files, then `up` with each
   image that moved pinned to the one that ran, then that version's own health check; otherwise the new version stays, as it
   does for a deploy the sandbox drives. AN AGENT THAT STOPPED takes it up again (`takeUp`): before `placed` the files go
   back and the operation is forgotten, since the secrets it carried were only ever in memory, and the sandbox finds it
   gone and may hand it over again; from there on it carries on from the step it was at, except in a hook, which is never
   run twice: how it ended is not known, so the deploy failed. */

// How long going back may take, from when docker answers: another `up`, its health check and hooks.
const BACK_LIMIT_MS = 10 * 60_000;
const BACK_UP_TRIES = 3;
const BACK_UP_PAUSE_MS = 10_000;
// A computer that restarted answers for docker after the agent; one whose docker is off may take a person to start it.
const DOCKER_LOOK_MS = 3_000;
const DOCKER_LOOK_MAX_MS = 30_000;
const DOCKER_WAIT_MS = 24 * 60 * 60_000;

export interface RunDeps {
    readonly store: OperationStore;
    // Reads: short, and never what a dead agent leaves behind.
    readonly docker: Docker;
    // The long steps and the hooks, which the next agent must be able to end (operation-process.ts).
    readonly longDocker: Docker;
    readonly seams: DeploySeams;
    readonly copy: (step: CopyStep) => Promise<void>;
    readonly log: Log;
    // The agent is stopping: nothing more is done or written, and the next one takes it from what the file says.
    readonly halted: () => boolean;
}

// An operation this agent holds: what its file says, what only memory has, and who waits for it to change.
export interface LiveOperation {
    stored: StoredOperation;
    // The rendered parts, until they are where compose reads them.
    brings: { env?: string | undefined; registries?: readonly StackRegistryLogin[] | undefined };
    secrets: readonly string[];
    writing: Promise<void>;
    readonly waiting: Set<() => void>;
    // Undone before anything ran and forgotten: this computer no longer knows it.
    gone: boolean;
}

class Halted extends Error {}

const wake = (live: LiveOperation): void => {
    for (const waiter of live.waiting) {
        waiter();
    }
};

const goOn = (deps: RunDeps): void => {
    if (deps.halted()) {
        throw new Halted("the agent is stopping");
    }
};

// The file as `live` stands when its turn to be written comes, one write after another.
const written = (deps: RunDeps, live: LiveOperation): Promise<void> => {
    const write = async (): Promise<void> => {
        goOn(deps);
        await deps.store.put(live.stored);
    };
    live.writing = live.writing.then(write, write);
    return live.writing;
};

// A change written down before what it says begins.
const note = async (deps: RunDeps, live: LiveOperation, change: Partial<StoredOperation>): Promise<void> => {
    goOn(deps);
    live.stored = { ...live.stored, ...change, revision: live.stored.revision + 1 };
    await written(deps, live);
    wake(live);
};

// The same where nothing may be left undone because it could not be written (a full disk): said, and gone on with. The
// next agent would then do again what this one did, which every step here allows.
const noteAnyway = async (deps: RunDeps, live: LiveOperation, change: Partial<StoredOperation>): Promise<void> => {
    try {
        await note(deps, live, change);
    } catch (error) {
        if (error instanceof Halted) {
            throw error;
        }
        deps.log(`stack ${live.stored.deploy.name}: how its deploy ${live.stored.id} stands could not be written down (${errorMessage(error)}).`);
        wake(live);
    }
};

const added = (output: string, more: string): string => clipped([output, more].filter((text) => text !== "").join("\n"));
const hidden = (live: LiveOperation, text: string): string => hideSecrets(text, live.secrets);
const wordsOf = (live: LiveOperation, error: unknown): string => hidden(live, errorMessage(error));

// What every command of the stack is run with: its compose files, and the environment its hooks see.
interface StackCommands {
    readonly files: readonly string[];
    readonly env: Readonly<Record<string, string>> | undefined;
    readonly hookEnv: Readonly<Record<string, string>>;
}

const commandsIn = async (name: string, dir: string, composeFile: string): Promise<StackCommands> => {
    const pins = join(dir, STACK_STATE_DIR, PINS_FILE);
    const files = [await composeFileIn(dir, composeFile, "the stack's folder"), ...((await readPins(pins)) === undefined ? [] : [pins])];
    const config = await stackDockerConfig(dir);
    const env = config === undefined ? undefined : { DOCKER_CONFIG: config };
    return { files, env, hookEnv: { ...env, COMPOSE_PROJECT_NAME: name, COMPOSE_FILE: files.join(delimiter) } };
};

const compose = async (deps: RunDeps, live: LiveOperation, args: readonly string[], commands: StackCommands, deadline: number, earlier: string): Promise<string> => {
    const { name } = live.stored.deploy;
    const dir = live.stored.path;
    const what = (step: readonly string[]): string => `docker compose ${step.at(-1) === "pull" ? "pull" : "up"} for ${name} in ${dir}`;
    return await runSteps([args], { cwd: dir, env: commands.env, deadline, now: deps.seams.now }, deps.longDocker, what, earlier === "" ? [] : [earlier]);
};

const answers = async (docker: Docker): Promise<boolean> =>
    // docker missing or hung is docker not answering, which is what is asked
    (await docker(["version", "--format", "{{.Server.Version}}"], { timeoutMs: READ_TIMEOUT_MS }).catch(() => undefined))?.status === 0;

// Whether docker answers, waited for until `until`.
const dockerAnswers = async (deps: RunDeps, until: number): Promise<boolean> => {
    let pause = DOCKER_LOOK_MS;
    // allow(product-polling): an engine that is starting says nothing to a client it does not answer; bounded, and only
    // for an operation that cannot go on without it
    while (!(await answers(deps.docker))) {
        goOn(deps);
        if (deps.seams.now() >= until) {
            return false;
        }
        await deps.seams.sleep(pause);
        pause = Math.min(pause * 2, DOCKER_LOOK_MAX_MS);
        goOn(deps);
    }
    return true;
};

// ---- forward -----------------------------------------------------------------------------------------------------

// Whether what is in the folder is the version the sandbox would go back to: its commit, brought up, with its `.env`.
const isVersionBefore = (back: StoredOperation["back"], record: Awaited<ReturnType<typeof readDeployRecord>>): boolean =>
    back !== undefined &&
    record !== undefined &&
    record.commit === back.commit &&
    record.cameUp !== false &&
    (back.envDigest === undefined || record.envDigest === undefined || back.envDigest === record.envDigest);

const outOfTime = (stored: StoredOperation, why: string): Error =>
    new Error(`The deploy of "${stored.deploy.name}" had ${Math.round((stored.deadlineAt - stored.startedAt) / 60_000)} minutes, and ${why}.`);

// What was there, read and judged before anything changes. Every refusal deploy_stack makes is made here.
const look = async (deps: RunDeps, live: LiveOperation): Promise<{ readonly steps: readonly CopyStep[]; readonly images: readonly ServiceImage[] }> => {
    const { deploy, owner, back, bringsEnv, path: dir } = live.stored;
    if (deps.seams.now() >= live.stored.deadlineAt) {
        throw outOfTime(live.stored, "another change to this stack took all of them: nothing was changed");
    }
    const record = await readDeployRecord(dir);
    refuseOtherOwner(deploy.name, record, owner);
    const goesBack = isVersionBefore(back, record);
    const found = { deployed: record !== undefined, goesBack, takesOver: false, ...(record?.envDigest === undefined ? {} : { envDigest: record.envDigest }), images: [] };
    // Before the refusals, so one of them still says the stack is on the version before.
    await note(deps, live, { step: "saving", found });
    const existing = (await readStacks(deps.docker)).stacks.find((stack) => stack.name === deploy.name);
    const takesOver = refuseTakeover(existing, deploy.adopt === true);
    if (bringsEnv !== undefined) {
        await refuseHandPlacedEnv(deploy.name, dir, record?.envDigest);
    }
    const steps = await changingSteps(await copySteps(deploy.source, dir));
    const images = (existing?.services.length ?? 0) === 0 ? [] : await readServiceImages(deploy.name, deps.docker, READ_TIMEOUT_MS);
    if (images === undefined && goesBack) {
        throw new Error(`Docker did not say which images "${deploy.name}" runs now, so this deploy could not have been undone: nothing was changed.`);
    }
    await note(deps, live, { found: { ...found, takesOver, images: [...(images ?? [])] } });
    return { steps, images: images ?? [] };
};

const place = async (deps: RunDeps, live: LiveOperation): Promise<void> => {
    const { id, deploy, owner, bringsEnv, path: dir } = live.stored;
    const { steps, images } = await look(deps, live);
    await holdImages(deploy.name, images, deps.docker, deps.log);
    await saveBefore(dir, steps, id, bringsEnv);
    await note(deps, live, { step: "placing" });
    for (const step of steps) {
        // in order: a folder is made before anything goes into it
        await deps.copy(step);
    }
    await setAside(dir, id);
    const { env, registries = [] } = live.brings;
    await placeState(dir, { ...deploy, env, registries: [...registries] }, deps.seams);
    await recordDeploy(dir, { ...recordOf(deploy, owner, bringsEnv ?? live.stored.found?.envDigest), operation: id });
    const state = join(dir, STACK_STATE_DIR);
    await flushPlaced(
        dir,
        steps,
        await present([join(dir, ENV_FILE), join(dir, DEPLOY_RECORD), join(state, PINS_FILE), join(state, DOCKER_DIR, "config.json")]),
    );
    await note(deps, live, { step: "placed" });
    // On the disk where compose reads them, and nowhere else from here on.
    live.brings = {};
};

const present = async (paths: readonly string[]): Promise<string[]> => {
    const there = await Promise.all(paths.map(pathExists));
    return paths.filter((_path, index) => there[index]);
};

const isHook = (step: Step): step is HookName => step === "preDeploy" || step === "postDeploy";
const FORWARD_HOOK_AFTER: Readonly<Record<HookName, string>> = {
    preDeploy: "so compose was not run: the containers that ran before still run",
    postDeploy: "after the stack came up",
};

const finish = async (deps: RunDeps, live: LiveOperation): Promise<void> => {
    const { id, deploy, owner, path: dir, deadlineAt, bringsEnv } = live.stored;
    const digests = await readDigests(deploy.name, deps.docker, Math.max(Math.min(READ_TIMEOUT_MS, deadlineAt - deps.seams.now()), 1_000));
    const record = (await readDeployRecord(dir)) ?? { ...recordOf(deploy, owner, bringsEnv), operation: id };
    await recordDeploy(dir, { ...record, cameUp: true });
    await over(deps, live, { state: "succeeded", ...(digests === undefined ? {} : { digests }), ...(bringsEnv === undefined ? {} : { envDigest: bringsEnv }) }, false);
};

// Everything from `placed` on. `from` is where an agent that takes it up finds it; the step it is at begins again, a hook
// excepted.
const carryOn = async (deps: RunDeps, live: LiveOperation, from: Step | undefined): Promise<void> => {
    const { deploy, path: dir, deadlineAt } = live.stored;
    const commands = await commandsIn(deploy.name, dir, deploy.composeFile);
    const run = { docker: deps.docker, seams: deps.seams, deadline: deadlineAt };
    const print = async (text: string): Promise<void> => await note(deps, live, { output: added(live.stored.output, hidden(live, text)) });
    const hook = (which: HookName) => async (): Promise<void> => {
        const script = deploy.hooks?.[which];
        if (script !== undefined) {
            await print(await runHook(which, script, dir, commands.hookEnv, run, FORWARD_HOOK_AFTER[which]));
        }
    };
    const commandsOf = deploySteps(deploy.name, commands.files, deploy.mode ?? "build", live.stored.found?.takesOver === true);
    const composed = (args: readonly string[] | undefined) => async (): Promise<void> => {
        if (args !== undefined) {
            await print(await compose(deps, live, args, commands, deadlineAt, live.stored.output));
        }
    };
    const health = async (): Promise<void> => {
        if (deploy.health !== undefined) {
            await note(deps, live, { healthySeconds: await waitHealthy(deploy.name, deploy.health, deps.docker, deps.seams, deadlineAt) });
        }
    };
    const work: readonly (readonly [Step, boolean, () => Promise<void>])[] = [
        ["preDeploy", deploy.hooks?.preDeploy !== undefined, hook("preDeploy")],
        ["pull", commandsOf.length > 1, composed(commandsOf.length > 1 ? commandsOf[0] : undefined)],
        ["up", true, composed(commandsOf.at(-1))],
        ["health", deploy.health !== undefined, health],
        ["postDeploy", deploy.hooks?.postDeploy !== undefined, hook("postDeploy")],
        ["finishing", true, async () => await finish(deps, live)],
    ];
    for (const [step, needed, act] of work) {
        if (!needed || (from !== undefined && !reached(step, from))) {
            continue;
        }
        if (step !== from) {
            await note(deps, live, { step });
        } else if (isHook(step)) {
            throw new Error(`The agent on this computer stopped while the ${step} hook ran, so how it ended is not known, ${FORWARD_HOOK_AFTER[step]}.`);
        }
        await act();
    }
};

// ---- how it ends -------------------------------------------------------------------------------------------------

type Ending = Pick<StoredOperation, "state"> & Partial<Pick<StoredOperation, "digests" | "envDigest" | "error" | "wentBack">>;

// Over, written down first; then what was kept of the version before goes. `undone`: the folder is as it was found.
const over = async (deps: RunDeps, live: LiveOperation, ending: Ending, undone: boolean): Promise<void> => {
    await noteAnyway(deps, live, { ...ending, endedAt: deps.seams.now(), undoing: undefined, child: undefined });
    await tidy(deps, live, undone);
};

const tidy = async (deps: RunDeps, live: LiveOperation, undone: boolean): Promise<void> => {
    const { id, deploy, path: dir } = live.stored;
    try {
        await dropBefore(dir, id, undone);
        await noteAnyway(deps, live, { tidied: true });
    } catch (error) {
        if (error instanceof Halted) {
            throw error;
        }
        // The next agent, or the next deploy of the stack, clears it.
        deps.log(`stack ${deploy.name}: what was kept of the version before its deploy ${id} could not be removed (${errorMessage(error)}).`);
    } finally {
        stacksChanged();
    }
};

const failed = async (deps: RunDeps, live: LiveOperation, cause: unknown): Promise<void> => {
    const error = wordsOf(live, cause);
    const { step, found, back } = live.stored;
    const goesBack = found?.goesBack === true && back !== undefined;
    if (!reached(step, "placing")) {
        await over(deps, live, { state: "failed", error, ...(goesBack ? { wentBack: neverLeft(live.stored, back.commit) } : {}) }, true);
        return;
    }
    // Before `up` no container has changed, so the files alone go back; a first deploy whose files are all in place keeps
    // them, as there is no version before for its hook or its pull to have failed on top of.
    const undoing = reached(step, "up") ? (goesBack ? "all" : undefined) : step === "placing" || found?.deployed === true ? "files" : undefined;
    if (undoing === undefined) {
        await over(deps, live, { state: "failed", error }, false);
        return;
    }
    await noteAnyway(deps, live, { undoing, error, ...(goesBack ? { state: "going-back" as const } : {}) });
    await undo(deps, live, undoing);
};

const pinsOf = (images: readonly ServiceImage[]): StackImagePins | undefined =>
    images.length === 0 ? undefined : Object.fromEntries(images.map(({ service, pin }) => [service, pin]));

// The version before, for a stack no container of which was touched.
const neverLeft = (stored: StoredOperation, commit: string): StackOperationWentBack => {
    const digests = pinsOf(stored.found?.images ?? []);
    return { ok: true, commit, ...(digests === undefined ? {} : { digests }), ...(stored.found?.envDigest === undefined ? {} : { envDigest: stored.found.envDigest }) };
};

// ---- back --------------------------------------------------------------------------------------------------------

// The containers of the version before, once its files are back: its images pinned where a name now leads to another one,
// its own health check and hooks. Fails in words when it does not come up.
const bringBack = async (deps: RunDeps, live: LiveOperation, say: (text: string) => void): Promise<Pick<StackOperationWentBack, "digests" | "healthySeconds">> => {
    const { deploy, back, found, path: dir } = live.stored;
    if (!(await dockerAnswers(deps, deps.seams.now() + DOCKER_WAIT_MS))) {
        throw new Error("Docker did not answer for a day.");
    }
    const deadline = deps.seams.now() + BACK_LIMIT_MS;
    const run = { docker: deps.docker, seams: deps.seams, deadline };
    const kept = (await readPins(join(dir, STACK_STATE_DIR, PINS_FILE))) ?? {};
    await writePins(dir, await pinsFor(found?.images ?? [], kept, back?.pins ?? {}, deps.docker));
    const composeFile = (await recordBefore(dir))?.composeFile ?? deploy.composeFile;
    const commands = await commandsIn(deploy.name, dir, composeFile);
    const problems: string[] = [];
    const hook = async (which: HookName): Promise<void> => {
        const script = back?.hooks?.[which];
        if (script !== undefined) {
            // Its failure is said and does not keep the version before from being started.
            await runHook(which, script, dir, commands.hookEnv, run, "while going back").then(say, (error: unknown) => {
                goOn(deps);
                problems.push(errorMessage(error));
            });
        }
    };
    await hook("preDeploy");
    // Nothing is built, and nothing is fetched that is here: the images are the ones that ran.
    const up = [...composeArgs(deploy.name, commands.files), "up", "-d", "--no-build", "--pull", "missing", "--remove-orphans"];
    // allow(product-polling): a retry after a failure, of a docker that says nothing when it could start a container again
    for (let attempt = 1; ; attempt += 1) {
        try {
            say(await compose(deps, live, up, commands, deadline, ""));
            break;
        } catch (error) {
            goOn(deps);
            if (attempt >= BACK_UP_TRIES || deps.seams.now() >= deadline) {
                throw error;
            }
            await deps.seams.sleep(BACK_UP_PAUSE_MS * attempt);
            await dockerAnswers(deps, deps.seams.now() + DOCKER_WAIT_MS);
        }
    }
    const healthySeconds = back?.health === undefined ? undefined : await waitHealthy(deploy.name, back.health, deps.docker, deps.seams, deadline);
    await hook("postDeploy");
    if (problems.length > 0) {
        throw new Error(problems.join("\n"));
    }
    const digests = await readDigests(deploy.name, deps.docker, READ_TIMEOUT_MS);
    return { ...(digests === undefined ? {} : { digests }), ...(healthySeconds === undefined ? {} : { healthySeconds }) };
};

// The one hook a deploy that never reached `up` may still have to answer for: what the new version's changed, the version
// before's puts right.
const hookBack = async (deps: RunDeps, live: LiveOperation, say: (text: string) => void): Promise<void> => {
    const { deploy, back, step, path: dir } = live.stored;
    const script = back?.hooks?.preDeploy;
    if (script === undefined || deploy.hooks?.preDeploy === undefined || !reached(step, "preDeploy")) {
        return;
    }
    const commands = await commandsIn(deploy.name, dir, (await recordBefore(dir))?.composeFile ?? deploy.composeFile);
    say(await runHook("preDeploy", script, dir, commands.hookEnv, { docker: deps.docker, seams: deps.seams, deadline: deps.seams.now() + BACK_LIMIT_MS }, "while going back"));
};

// Going back, from the start each time it is taken up: every part of it can be done over what an earlier try left.
const undo = async (deps: RunDeps, live: LiveOperation, how: "files" | "all"): Promise<void> => {
    const { id, back, found, error, path: dir } = live.stored;
    let output = "";
    const say = (text: string): void => {
        output = added(output, hidden(live, text));
    };
    let came: Partial<StackOperationWentBack> = {};
    let problem: string | undefined;
    try {
        await putBack(dir, id);
        const before = await recordBefore(dir);
        live.secrets = [...new Set([...live.secrets, ...(await secretsIn(dir, before?.envDigest))])].toSorted((a, b) => b.length - a.length);
        if (found?.goesBack === true && how === "files") {
            await hookBack(deps, live, say);
        }
        if (how === "all") {
            came = await bringBack(deps, live, say);
        }
        if (before !== undefined && how === "all") {
            await recordDeploy(dir, { ...before, cameUp: true });
        }
    } catch (cause) {
        goOn(deps);
        problem = wordsOf(live, cause);
        const before = await recordBefore(dir);
        if (before !== undefined && how === "all") {
            // Not one the next deploy may take for a version that came up.
            await recordDeploy(dir, { ...before, cameUp: false }).catch((unwritten: unknown) => deps.log(`${dir}: ${errorMessage(unwritten)}`));
        }
    }
    if (found?.goesBack !== true || back === undefined) {
        await over(deps, live, { state: "failed", error: [error, problem].filter((text) => text !== undefined).join(" ") }, problem === undefined);
        return;
    }
    const wentBack: StackOperationWentBack = {
        ...(how === "files" ? neverLeft(live.stored, back.commit) : { commit: back.commit, ...(found.envDigest === undefined ? {} : { envDigest: found.envDigest }), ...came }),
        ok: problem === undefined,
        ...(output === "" ? {} : { output }),
        ...(problem === undefined ? {} : { error: problem }),
    };
    await over(deps, live, { state: "failed", wentBack }, problem === undefined);
};

// ---- the two ways in ---------------------------------------------------------------------------------------------

const guarded = async (deps: RunDeps, live: LiveOperation, work: () => Promise<void>): Promise<void> => {
    try {
        try {
            await work();
        } catch (error) {
            goOn(deps);
            await failed(deps, live, error);
        }
    } catch (error) {
        if (error instanceof Halted || deps.halted()) {
            return;
        }
        const said = `its deploy ${live.stored.id} stopped on an error of this agent's own: ${wordsOf(live, error)}`;
        deps.log(`stack ${live.stored.deploy.name}: ${said}`);
        if (!isOver(live.stored)) {
            // Never left as one still going: whoever asks reads that it ended, and that the stack needs looking at.
            await noteAnyway(deps, live, { state: "failed", endedAt: deps.seams.now(), error: [live.stored.error, said].filter((text) => text !== undefined).join(" ") }).catch(() => undefined);
        }
    }
};

/** A new operation, in its stack's turn. */
export const carryOut = async (deps: RunDeps, live: LiveOperation): Promise<void> =>
    await guarded(deps, live, async () => {
        await place(deps, live);
        await carryOn(deps, live, undefined);
    });

// Whether the folder still is this operation's to finish or undo. An agent without operations (one put back by a release
// that would not start) may have deployed over it since: that deploy stands, and nothing here is put back over it.
const stillOurs = async (stored: StoredOperation): Promise<boolean> => {
    if (!reached(stored.step, "placing")) {
        // it changed nothing there, whoever's deploy is in the folder now
        return true;
    }
    const record = await readDeployRecord(stored.path);
    if (record?.operation === stored.id) {
        return true;
    }
    if (reached(stored.step, "placed") && stored.undoing === undefined) {
        return false;
    }
    const before = await recordBefore(stored.path);
    return record?.commit === before?.commit && record?.deployedAt === before?.deployedAt;
};

// Undone before a container or a hook had felt it, and forgotten: whoever asks finds no such operation here.
const forget = async (deps: RunDeps, live: LiveOperation): Promise<void> => {
    const { id, step, path: dir } = live.stored;
    if (step === "placing") {
        await putBack(dir, id);
    }
    await dropBefore(dir, id, true);
    goOn(deps);
    await deps.store.forget(live.stored);
    live.gone = true;
    wake(live);
    stacksChanged();
};

/** One another agent left, in its stack's turn: finished or undone, by how far its file says it had come. */
export const takeUp = async (deps: RunDeps, live: LiveOperation): Promise<void> => {
    const { id, deploy, step, state, undoing, wentBack, error } = live.stored;
    if (isOver(live.stored)) {
        await tidy(deps, live, wentBack?.ok === true || (state === "failed" && !reached(step, "placed"))).catch((cause: unknown) => deps.log(errorMessage(cause)));
        return;
    }
    await guarded(deps, live, async () => {
        await leftoverGone(live.stored.child);
        if (!(await stillOurs(live.stored))) {
            deps.log(`stack ${deploy.name}: its deploy ${id} was not finished, and another took its place since; it is left alone.`);
            await over(deps, live, { state: "failed", error: `${error === undefined ? "" : `${error} `}The agent on this computer stopped during this deploy, and another deploy of "${deploy.name}" took its place before it was taken up again.` }, false);
            return;
        }
        if (undoing !== undefined) {
            deps.log(`stack ${deploy.name}: going on with undoing its deploy ${id}.`);
            await undo(deps, live, undoing);
            return;
        }
        if (!reached(step, "placed")) {
            deps.log(`stack ${deploy.name}: its deploy ${id} had not put its files in place when the agent stopped; the stack is left as it was.`);
            await forget(deps, live);
            return;
        }
        deps.log(`stack ${deploy.name}: going on with its deploy ${id} from "${step}".`);
        live.secrets = await secretsIn(live.stored.path, live.stored.bringsEnv);
        // One that has only to be written down as having come up is not failed for the time that passed since.
        const inTime = (await dockerAnswers(deps, live.stored.deadlineAt)) && deps.seams.now() < live.stored.deadlineAt;
        if (!inTime && step !== "finishing") {
            throw outOfTime(live.stored, "the computer or its agent was stopped for the rest of them");
        }
        await carryOn(deps, live, step);
    });
};
