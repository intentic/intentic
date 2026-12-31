import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import type { TranscriptJobNews, TranscriptRow } from "../transcript.js";
import { asJobNews, jobNewsOf, jobNewsPrompt } from "./job-news.js";

const job = { job: "a982c301-e2a1-4c52", label: "Start building the kernel", elapsed: "3m" };
const printed = (lines: readonly string[], skipped = 0) => ({ lines, skipped, file: "/tmp/run/out" });

const GOLDEN = JSON.parse(readFileSync(join(packageRoot(import.meta.url), "golden", "job-news.json"), "utf8")) as {
    cases: { prompt: string; news: TranscriptJobNews | null }[];
};

describe("a background job's news", () => {
    it("reads what the phone's reader is held to", () => {
        for (const { prompt, news } of GOLDEN.cases) {
            expect(jobNewsOf(prompt) ?? null).toEqual(news);
        }
    });

    // Composer and parser must stay one piece of knowledge.
    it("reads back the job, how long it had run and what it printed", () => {
        const prompt = jobNewsPrompt({ ...job, printed: printed(["app", "", "  linux-7.3.11"], 57), waiting: "npx create-thing" });
        expect(jobNewsOf(prompt)).toEqual({ ...job, output: "app\n\n  linux-7.3.11", skipped: 57, waiting: "npx create-thing", sent: prompt });
    });

    it("says nothing of output for a job that printed none, or whose capture could not be read", () => {
        for (const prompt of [jobNewsPrompt({ ...job, printed: printed([]) }), jobNewsPrompt(job)]) {
            expect(jobNewsOf(prompt)).toEqual({ ...job, sent: prompt });
        }
    });

    // Records hold these words as the daemon wrote them before this file composed them.
    it("reads the words records already hold, a job with no name called by its command", () => {
        const label = `sleep 5) & (cd "a b"; echo ("x") still running after 2m; done`;
        const prompt = `[sandbox: background job j1 ("${label}") still running after 47s; automatic progress, not the user's words]\n… 3 earlier new lines in /tmp/intentic-run-x/out\n37 pass`;
        expect(jobNewsOf(prompt)).toEqual({ job: "j1", label, elapsed: "47s", skipped: 3, output: "37 pass", sent: prompt });
        expect(jobNewsPrompt({ job: "j1", label, elapsed: "47s", printed: { lines: ["37 pass"], skipped: 3, file: "/tmp/intentic-run-x/out" } })).toBe(prompt);
        expect(jobNewsOf("[sandbox: background job ended]")).toBeUndefined();
    });

    it("reads only the sandbox's own row as news, keeping its place and moment", () => {
        const text = jobNewsPrompt({ ...job, printed: printed(["app"]) });
        const row: TranscriptRow = { role: "user", text, sentAt: 5, run: "r1", rowId: "n1", speaker: { kind: "sandbox" } };
        expect(asJobNews(row)).toMatchObject({ role: "notice", openedAt: 5, run: "r1", rowId: "n1", jobNews: { job: job.job, output: "app" } });
        expect(asJobNews(row)).not.toHaveProperty("speaker");
        const quoted: TranscriptRow = { ...row, speaker: { kind: "person", email: "a@b.c" } };
        expect(asJobNews(quoted)).toBe(quoted);
    });
});
