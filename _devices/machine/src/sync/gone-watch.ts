import type { Log } from "@intentic/local-agent";
import { SANDBOX_CONTAINER_PREFIX } from "@intentic/sandbox-run";
import { type ContainerAway, type GoneWitness, moveSandboxToSsh, type Pairing, readState, setContainerAway, setIcSlug, setSandboxGone, pairingSlugs } from "./config.js";
import { containerState } from "./endpoint.js";
import { type ContainerState, dockerStep, keptHere, type LocalVerdict, localVerdict, retiresAt } from "./gone.js";
import { type LocalSandboxes, readLocalSandboxes } from "./local-sandboxes.js";

// WHAT THE WATCHER DOES ABOUT A SANDBOX'S FATE (2026-10-05), the side-effecting half of gone.ts's rules: marking a
// sandbox gone, clearing the mark when it answers again, asking this machine's ic whether a sandbox kept here still
// exists, and following a docker pairing whose container went away. mirror.ts calls these at their cadences; each
// only keeps its fact: the file sync a mark or an away container holds still is held and let go by holds.ts, off it.

/** What these actions need from the watcher that runs them. */
export interface FateSeams {
    // Takes the sandbox's forwarded ports off localhost (mirror.ts retirePairingMirror).
    readonly releaseForwards: (sandboxId: string) => Promise<unknown>;
    readonly say: Log;
}

const utcDay = (at: number): string => new Date(at).toISOString().slice(0, 10);

// The sandbox's pairing as it is on disk now, not as a pass read it: two witnesses in one pass (the poll and the report)
// must find the first one's mark rather than mark it twice.
const pairingOf = async (sandboxId: string): Promise<Pairing | undefined> => (await readState()).pairings.find((pairing) => pairing.sandboxId === sandboxId);

// A WITNESS SAID THIS SANDBOX IS GONE. The first time: the mark goes on its pairing (which holds its file sync still),
// its ports come off localhost, and one line says what happened and when the pairing is retired. A recheck that still
// hears it only moves `goneCheckedAt`, quietly.
export const sandboxSaidGone = async (seams: FateSeams, sandboxId: string, by: GoneWitness, now: number = Date.now()): Promise<void> => {
    const pairing = await pairingOf(sandboxId);
    if (pairing === undefined) {
        return;
    }
    if (pairing.goneSince !== undefined) {
        await setSandboxGone(sandboxId, { since: pairing.goneSince, checkedAt: now, by: pairing.goneBy ?? by });
        return;
    }
    await setSandboxGone(sandboxId, { since: now, checkedAt: now, by });
    await seams.releaseForwards(sandboxId);
    seams.say(
        `${sandboxId}: ${by === "edge" ? "the platform says this sandbox no longer exists" : "this machine's ic no longer holds this sandbox, in its listing or in its trash"}. Its file sync holds still, its ports are off localhost, and stopped dialling and reporting to it; it is asked again every hour. Unless it answers, its pairing is retired on ${utcDay(retiresAt(now))}${pairing.localDir === undefined ? "" : `, keeping ${pairing.localDir} and its restore points`}.`,
    );
};

// THE SANDBOX ANSWERED, so whatever said it was gone was wrong or is over (restored from the trash, set up again under
// the same address): the mark comes off its pairing, and with it the hold on its file sync.
export const sandboxAnswered = async (seams: FateSeams, sandboxId: string): Promise<void> => {
    if ((await pairingOf(sandboxId))?.goneSince === undefined) {
        return;
    }
    await setSandboxGone(sandboxId, undefined);
    seams.say(`${sandboxId}: answers again, so it is not gone after all; its file sync carries on and its ports come back with this pass.`);
};

// The slugs this machine's ic may list a pairing's sandbox under: the two its URL carries (config.ts `pairingSlugs`), the one ic
// listed it under before, and the one its container's name carries.
export const localSlugsOf = (pairing: Pick<Pairing, "sandboxUrl" | "icSlug" | "container">): string[] => [
    ...new Set([
        ...pairingSlugs(pairing.sandboxUrl),
        ...(pairing.icSlug === undefined ? [] : [pairing.icSlug]),
        ...(pairing.container?.startsWith(SANDBOX_CONTAINER_PREFIX) === true ? [pairing.container.slice(SANDBOX_CONTAINER_PREFIX.length)] : []),
    ]),
];

// ASKING THIS MACHINE'S ic about the sandboxes that may be kept here: one it reaches through Docker, one ic listed
// before, or one whose daemon answered on this machine's loopback this pass (`local`). Only those: for any other, ic's
// silence says nothing. A sandbox ic lists is recorded as kept here (`icSlug`), which is what lets its later absence
// count; one kept here that ic's listing and trash both lack is gone, unless it still answers at its address
// (`answering`, its own poll): then it lives on another computer now, and its answer is the better witness (2026-10-06:
// marked gone on ic's word, it was unmarked by that answer each hour and marked again, for ever). Nothing when no
// pairing qualifies, so a machine syncing only hosted sandboxes never runs ic for this.
export const checkKeptHere = async (
    seams: FateSeams,
    pairings: readonly Pairing[],
    local: ReadonlySet<string>,
    answering: (sandboxId: string) => boolean,
    read: () => Promise<LocalSandboxes> = readLocalSandboxes,
): Promise<void> => {
    const asked = pairings.filter((pairing) => local.has(pairing.sandboxId) || keptHere(pairing));
    if (asked.length === 0) {
        return;
    }
    const answer = await read();
    if (answer.listed === undefined) {
        return;
    }
    const listedSet = new Set(answer.listed);
    let trashed: readonly string[] | undefined = answer.trashed;
    let trashedLoaded = answer.readTrashed === undefined;
    const trashedNow = async (): Promise<readonly string[] | undefined> => {
        if (!trashedLoaded) {
            trashedLoaded = true;
            trashed = await answer.readTrashed?.();
        }
        return trashed;
    };
    for (const pairing of asked) {
        const { sandboxId } = pairing;
        const slugs = localSlugsOf(pairing);
        const hereSlug = slugs.find((candidate) => listedSet.has(candidate));
        const verdict = hereSlug !== undefined ? "here" : localVerdict(slugs, answer.listed, await trashedNow());
        if (verdict === "here") {
            const slug = hereSlug;
            if (slug !== undefined && pairing.icSlug !== slug) {
                // state is a single file; serial keeps the writes ordered
                await setIcSlug(sandboxId, slug);
            }
            // Back in ic's listing (restored from its trash): what ic itself said is withdrawn by ic. The edge's verdict
            // is the platform's, and only the sandbox answering withdraws that.
            if (pairing.goneBy === "local") {
                // ditto
                await sandboxAnswered(seams, sandboxId);
            }
        } else if (verdict === "gone" && keptHere(pairing) && !answering(sandboxId)) {
            // ditto
            await sandboxSaidGone(seams, sandboxId, "local");
        }
    }
};

// FOLLOWING A DOCKER PAIRING'S CONTAINER (gone.ts `dockerStep`), for each sandbox reached through Docker. `answering` is
// whether the sandbox's own poll has been answering, which is what says a sandbox whose container left this machine
// still lives somewhere. ic is asked only once a container is actually missing, and once per call.
export const checkContainers = async (
    seams: FateSeams,
    pairings: readonly Pairing[],
    answering: (sandboxId: string) => boolean,
    {
        state = containerState,
        read = readLocalSandboxes,
    }: { readonly state?: typeof containerState; readonly read?: () => Promise<LocalSandboxes> } = {},
): Promise<void> => {
    // ic is asked once per call, and only once some container is actually missing.
    let local: Promise<LocalSandboxes> | undefined;
    const askIc = async (): Promise<LocalSandboxes> => await (local ??= read());
    const dockerPairings = pairings.filter(
        (pairing): pairing is Pairing & { readonly container: string } =>
            pairing.transport === "docker" && pairing.container !== undefined && pairing.goneSince === undefined,
    );
    // Inspect all Docker pairings' containers concurrently, then apply any state transitions in pairing order.
    const states = await Promise.all(dockerPairings.map(async (pairing) => await state(pairing.container, pairing.sandboxUrl)));
    for (const [index, pairing] of dockerPairings.entries()) {
        const current = states[index];
        if (current !== undefined) {
            await followContainer(seams, pairing, current, {
                answering: answering(pairing.sandboxId),
                askIc,
            });
        }
    }
};

// One sandbox's step (gone.ts `dockerStep`), carried out.
const followContainer = async (
    seams: FateSeams,
    pairing: Pairing & { readonly container: string },
    container: ContainerState,
    { answering, askIc }: { readonly answering: boolean; readonly askIc: () => Promise<LocalSandboxes> },
): Promise<void> => {
    const { sandboxId } = pairing;
    if (container === "serves") {
        if (pairing.containerAway !== undefined) {
            await setContainerAway(sandboxId, undefined);
            seams.say(`${sandboxId}: ${pairing.container} runs as this sandbox again; its file sync carries on.`);
        }
        return;
    }
    const local = container === "missing" ? await askIc() : undefined;
    const slugs = localSlugsOf(pairing);
    let verdict: LocalVerdict = "unknown";
    if (local !== undefined && local.listed !== undefined) {
        if (slugs.some((slug) => local.listed?.includes(slug))) {
            verdict = "here";
        } else {
            const trashed = local.readTrashed === undefined ? local.trashed : await local.readTrashed();
            verdict = localVerdict(slugs, local.listed, trashed);
        }
    }
    const step = dockerStep({ container, local: verdict, enrolled: pairing.syncToken !== undefined, answering });
    if (step === "gone") {
        await sandboxSaidGone(seams, sandboxId, "local");
    } else if (step === "ssh") {
        await moveSandboxToSsh(sandboxId);
        seams.say(
            `${sandboxId}: ${pairing.container} is no longer on this machine's Docker engine, but the sandbox still answers at ${pairing.sandboxUrl}: its file sync moves to ssh, through the sandbox's own address.`,
        );
    } else if (step === "pause-missing" || step === "pause-trashed") {
        await containerAway(seams, pairing, step === "pause-trashed" ? "trashed" : "missing");
    }
};

// The pairing held still for its container, said once when that is news.
const containerAway = async (seams: FateSeams, pairing: Pairing & { readonly container: string }, away: ContainerAway): Promise<void> => {
    if (pairing.containerAway === away) {
        return;
    }
    await setContainerAway(pairing.sandboxId, away);
    seams.say(
        away === "trashed"
            ? `${pairing.sandboxId}: was removed from this machine and sits in ic's trash, so its file sync holds still. \`ic sandbox restore\` brings it back, and its file sync with it.`
            : `${pairing.sandboxId}: ${pairing.container} is no longer on this machine's Docker engine and the sandbox is not answering, so its file sync holds still until it is back.`,
    );
};
