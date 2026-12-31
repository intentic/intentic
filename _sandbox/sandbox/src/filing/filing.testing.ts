import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DownloadOrigin } from "@intentic/sandbox-contract/schemas/sends";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { DecisionAnswer, DecisionAnswers } from "../engines/decision.js";
import { readRoleAnswer } from "../engines/role-answer.js";
import { silentLogger } from "../git/git.testing.js";
import { landedFiles } from "../sends/downloads-list.js";
import { diskTree } from "../workspace/disk-tree.testing.js";
import { landDownload, placeArrivalsBy } from "../workspace/downloads/landing.js";
import { fileFilingStore } from "./filing-store.js";
import { createFiling, type FilingModels } from "./filing.js";

// A real workspace with a few folders in it, filed into by a model that answers what a test says. Whoever uses it takes the
// placer away again after each test.

export const web = (host: string): DownloadOrigin => ({ kind: "web", host });
type Answers = Readonly<Record<string, DecisionAnswer | Promise<DecisionAnswer>>>;

interface Bench {
    readonly choices?: DecisionAnswers;
    readonly on?: boolean;
    readonly reply?: string;
    readonly patienceMs?: number;
    /** This sandbox's own decision model; `missing` is a job done by the others. */
    readonly own?: Awaited<ReturnType<FilingModels["state"]>>["state"];
    /** Whether its download has come, which a test sets as it goes. */
    readonly comes?: { is: boolean };
}

export const bench = async (
    answers: Answers,
    { choices = {}, on = true, reply = "", patienceMs = 30_000, own = "ready", comes = { is: true } }: Bench = {},
) => {
    const root = await diskTree({
        "money/invoices/2026-10.pdf": "october",
        "health/blood.pdf": "x",
        "site/public/images/hero.png": "x",
        "site/public/images/team.png": "x",
    });
    const asked: string[] = [];
    const models: FilingModels = {
        state: async () => ({ id: "d1", label: "d1 2B", bytes: 1, state: own }),
        isComing: async () => !comes.is,
        wake: () => undefined,
        runsOn: async () => [{ provider: "endpoint/d1", model: "d1" }],
        decide: async ({ decision }) => {
            const name = /^FILE: (.*)$/mu.exec(decision!.request.state)![1]!;
            asked.push(name);
            return decision!.read({ ...choices, folder: await (answers[name] ?? { choice: "downloads", probability: 0.9 }) });
        },
        writes: async () => true,
        write: async (ask) => readRoleAnswer(ask.answer, reply),
    };
    const store = fileFilingStore(root);
    const filing = createFiling({ root, store, models, logger: silentLogger, patienceMs });
    placeArrivalsBy(filing);
    if (on) {
        await filing.set({ on: true });
    }
    const land = async (name: string, from: DownloadOrigin, content: string | Buffer = `the bytes of ${name}`) => {
        const file = join(root, `incoming-${name}`);
        await writeFile(file, content);
        return landDownload(root, { file, name, size: Buffer.byteLength(content), from });
    };
    const listed = async () => (await landedFiles(root)).files.map(({ path, folder, suggested, sure }) => ({ path, folder, suggested, sure }));
    const settled = (check: () => Promise<boolean>) => waitFor(async () => expect(await check()).toBe(true), { ...SETTLES, interval: 5 });
    return { root, store, filing, land, listed, asked, settled };
};
export const sure = (choice: string): DecisionAnswer => ({ choice, probability: 0.95 });
