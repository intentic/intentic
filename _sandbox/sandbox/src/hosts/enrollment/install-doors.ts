import { queueOnFile } from "@intentic/base/fs";
import { orgTerminalRefusal } from "@intentic/sandbox-contract/policy/org-locks";
import { type SyncEnrollmentAnswer, SyncEnrollmentRequestSchema } from "@intentic/sandbox-contract/schemas/devices";
import { type PeerEnrollmentRequest, PeerEnrollmentRequestSchema } from "@intentic/sandbox-contract/schemas/hosts";
import type { Context } from "hono";
import { type AppEnv, personOfRequest } from "../../app-env.js";
import { ownerDenied, unavailableIfUnreadable } from "../../auth/owner-gates.js";
import type { Services } from "../../composition.js";
import { readBoundedJson } from "../../http/bounded-body.js";
import { opt } from "../../opt.js";
import type { FileGrant } from "../../peers/enrollment.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { sshdHostKey } from "../desktop-sync-ssh.js";
import { cardPerComputer } from "./card-per-computer.js";
import { cardsWithComputers, isFirstOf } from "./first-meeting.js";
import { grantFiles, identityLearned, isValidAuthorizedKey } from "./file-access.js";
import { revokeSuperseded } from "../host-dedupe.js";
import { nameOf, otherSyncHolder } from "./install-records.js";
import { syncFileProblem } from "./older-sync-file.js";
import { pairedByProblem } from "./paired-by.js";

/* THE TWO DOORS AN AGENT ENROLLS THROUGH, both onto its install's one record (install-records.ts), each redeemed with a one-time
   pairing the handler checks itself. */

type Files = Pick<FileGrant, "key" | "mode" | "mintedBy">;
type Doors = Pick<Services, "auth" | "config" | "hosts" | "hostHub" | "logger" | "members" | "orgPolicy" | "ownerEmail" | "syncPairings">;

// Facts about a computer and one public key.
const SAID_BYTES = 256 * 1024;

// What the agent said: a body that says who it is in words this build cannot read still enrolls the key it came with, and
// one that is not JSON at all is an agent from before the request had one.
const saidBy = async (c: Context<AppEnv>): Promise<PeerEnrollmentRequest> => {
    // No body is an agent that said nothing, and one no agent sends is not read to its end: its pairing is still to be checked.
    const sent = await readBoundedJson(c.req.raw, SAID_BYTES);
    const raw = sent.kind === "ok" ? sent.value : undefined;
    return PeerEnrollmentRequestSchema.safeParse(raw).data ?? SyncEnrollmentRequestSchema.pick({ key: true }).safeParse(raw).data ?? {};
};

// What a pairing is good for from this key: nothing once whoever minted it does not hold that access any more (paired-by.ts).
const pairedFor = async (services: Doors, pair: string, key: string): Promise<Omit<Files, "key"> | undefined> => {
    const paired = services.syncPairings.pairedFor(pair, key.trim());
    return paired === undefined || (await pairedByProblem(services, paired)) !== undefined ? undefined : paired;
};

// Why these files are not granted, asked before any pairing is spent, so the same one can be presented again: a key sshd
// could not read, a file this build cannot (thrown, answered 503), or a sandbox whose files another computer syncs (423).
const refusal = async (c: Context<AppEnv>, { hosts, config }: Doors, files: Files, said: PeerEnrollmentRequest): Promise<Response | undefined> => {
    if (!isValidAuthorizedKey(files.key)) {
        return c.json({ error: "invalid key" }, 400);
    }
    const problem = await syncFileProblem(config.historyRoot);
    if (problem !== undefined) {
        throw problem;
    }
    const takeover = c.req.header("x-intentic-sync-takeover") === "1";
    const holder = files.mode === "sync" && !takeover ? otherSyncHolder((await hosts.records()).value, { ...said, key: files.key }) : undefined;
    return holder === undefined ? undefined : c.json({ error: "sync already active", machine: nameOf(holder) }, 423);
};

// Spends the pairing files were just granted by: only then, so a transient failure leaves it usable for a retry, and still
// good for this key. What the agent is told beside its token: the mode the pairing gave, and the key this sandbox's sshd
// presents, so it pins that instead of trusting the first one it is shown. An unreadable one costs the pin, never the
// enrollment that already happened.
const filesGranted = async (services: Doors, pair: string, files: Files): Promise<Pick<SyncEnrollmentAnswer, "mode" | "hostKey">> => {
    await services.syncPairings.spend(pair, files);
    publishRuntimeChange("hosts");
    const hostKey = await sshdHostKey(services.config.historyRoot).catch((err: unknown) => {
        services.logger.warn({ err }, "sync enrollment: the sshd host key could not be read, the machine will trust it on first use");
        return undefined;
    });
    return { mode: files.mode, ...opt("hostKey", hostKey) };
};

// POST /system/hosts/enroll: one pairing, and whatever it is good for. Setup's carries both of an install's grants, a card's
// Connect the device door alone, and Enable sync the files alone, which an agent asks for by sending its key.
export const enrollInstall = async (c: Context<AppEnv>, services: Services, expired: string): Promise<Response> => {
    const presented = c.req.header("x-intentic-pair") ?? "";
    const said = await saidBy(c);
    const standing = await services.standingKeys.find(presented);
    if (standing === undefined) {
        return await redeemed(c, services, presented, said, expired);
    }
    // A standing key is not spent: it becomes a pairing for its card, here and now, and that is what is redeemed. One at a
    // time, since a card is a computer's only once its enrollment is written.
    return await queueOnFile("standing-key enrollments", async () => {
        const card = standing.several ? await cardPerComputer(services, standing.card, said.machineId) : standing.card;
        if (card === undefined) {
            return c.json({ error: `as many computers as one key file brings in have used the one of "${standing.card}": save a new one` }, 429);
        }
        if (services.hostHub.online(card)) {
            return c.json({ error: `"${card}" is connected already: its standing key is for when it is not` }, 409);
        }
        services.logger.info({ card }, "hosts: a computer connects with its standing key");
        return await redeemed(c, services, services.hosts.mintPairing(card).token, said, expired);
    });
};

const redeemed = async (
    c: Context<AppEnv>,
    services: Doors,
    pair: string,
    { key, ...said }: PeerEnrollmentRequest,
    expired: string,
): Promise<Response> => {
    const { hosts, logger } = services;
    const paired = key === undefined ? undefined : await pairedFor(services, pair, key);
    const files = key === undefined || paired === undefined ? undefined : { ...paired, key: key.trim() };
    const refused = files === undefined ? undefined : await refusal(c, services, files, said);
    if (refused !== undefined) {
        return refused;
    }
    const known = await cardsWithComputers(services);
    // The record is written with the machine id its agent said, so it is that computer's from its first write.
    const device = await hosts.enroll(pair, (pairing) => ({ ...identityLearned(said, pairing), ...opt("files", files) }));
    const enrolled = device ?? (files === undefined ? undefined : await grantFiles(services, files, said));
    if (enrolled === undefined) {
        return c.json({ error: expired }, 401);
    }
    if (device !== undefined) {
        if (!known.has(device.card)) {
            isFirstOf(device.id);
        }
        // And the records that computer's install held before it go at once, as they do when it connects. The pairing is
        // spent by now, so the token is answered whatever becomes of them.
        await revokeSuperseded(services, device.id).catch((err: Error) => {
            logger.warn({ err, id: device.id }, "hosts: enrolled a device, but what follows its enrollment failed");
        });
    }
    const { files: _files, ...record }: { readonly id: string; readonly token: string; readonly files?: FileGrant | undefined } = enrolled;
    return c.json({ ...record, ...(files === undefined ? {} : await filesGranted(services, pair, files)) });
};

// POST /system/authorized-key: how an agent released before 1.468.0 asks for this sandbox's files, by a pairing or, as a
// fallback, the bearer of a maintainer or the owner (the operating gate, `ownerDenied`). An agent updates itself later than
// its sandbox and has no oldest release still served, so this door stays: the same grant on the same record, no device door.
export const enrollKey = async (c: Context<AppEnv>, services: Doors): Promise<Response> => {
    const pair = c.req.header("x-intentic-pair");
    const { key, ...said } = await saidBy(c);
    const paired = pair === undefined ? undefined : await pairedFor(services, pair, key ?? "");
    const person = personOfRequest(c)?.email;
    if (paired === undefined) {
        const denied = await ownerDenied(services, c);
        if (denied !== undefined) {
            return denied;
        }
        const held = orgTerminalRefusal(await services.orgPolicy.current(), person);
        if (held !== undefined) {
            return c.json({ error: held }, 403);
        }
    }
    if (key === undefined) {
        return c.json({ error: "invalid key" }, 400);
    }
    const files: Files = { ...(paired ?? { mode: "sync", ...opt("mintedBy", person?.toLowerCase()) }), key: key.trim() };
    return unavailableIfUnreadable(c, async () => {
        const refused = await refusal(c, services, files, said);
        if (refused !== undefined) {
            return refused;
        }
        const { token } = await grantFiles(services, files, said);
        return c.json({ ok: true, syncToken: token, ...(await filesGranted(services, pair ?? "", files)) } satisfies SyncEnrollmentAnswer);
    });
};
