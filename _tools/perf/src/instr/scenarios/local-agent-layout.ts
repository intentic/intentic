import { createHash } from "node:crypto";
import { asLabel, createUi, estimate, explain, humanDuration, truncate, wrap, type Footnote, type Item } from "@intentic/local-agent";
import type { Scenario } from "../scenario.js";

const screen = (written: string): string[] => written.split("\n").map((line) => line.split("\r").at(-1) ?? "");
const digest = (value: string): string => createHash("sha256").update(value).digest("hex");

export const scenario: Scenario = {
    what: "render a rich-mode CLI run (100 items, 50 fields, 20 wrapped rows/notes/warnings, 200 live updates with 2 KiB mixed ASCII/CJK/emoji/ANSI details, 100 wraps, 200 truncations, finished and stop blocks)",
    covers: [
        "_devices/local-agent/src/layout.ts#inTable",
        "_devices/local-agent/src/layout.ts#charWidth",
        "_devices/local-agent/src/layout.ts#escapeEnd",
        "_devices/local-agent/src/layout.ts#displayWidth",
        "_devices/local-agent/src/layout.ts#padBy",
        "_devices/local-agent/src/layout.ts#clean",
        "_devices/local-agent/src/layout.ts#truncateWithWidth",
        "_devices/local-agent/src/layout.ts#truncateLiveDetail",
        "_devices/local-agent/src/layout.ts#truncate",
        "_devices/local-agent/src/layout.ts#splitLines",
        "_devices/local-agent/src/layout.ts#paint",
        "_devices/local-agent/src/layout.ts#glyph",
        "_devices/local-agent/src/layout.ts#plainWord",
        "_devices/local-agent/src/layout.ts#isWhitespace",
        "_devices/local-agent/src/layout.ts#inlineEscapeEnd",
        "_devices/local-agent/src/layout.ts#wrap",
        "_devices/local-agent/src/layout.ts#gap",
        "_devices/local-agent/src/layout.ts#headingLines",
        "_devices/local-agent/src/layout.ts#planSummary",
        "_devices/local-agent/src/layout.ts#settledLine",
        "_devices/local-agent/src/layout.ts#liveLine",
        "_devices/local-agent/src/layout.ts#verdictLines",
        "_devices/local-agent/src/layout.ts#footnoteLines",
        "_devices/local-agent/src/layout.ts#rowLines",
        "_devices/local-agent/src/layout.ts#plainRowLine",
        "_devices/local-agent/src/layout.ts#itemLines",
        "_devices/local-agent/src/layout.ts#plainItemLines",
        "_devices/local-agent/src/layout.ts#sectionLines",
        "_devices/local-agent/src/layout.ts#plainSectionLines",
        "_devices/local-agent/src/layout.ts#fieldLines",
        "_devices/local-agent/src/layout.ts#plainFieldLines",
        "_devices/local-agent/src/layout.ts#quietLine",
        "_devices/local-agent/src/layout.ts#explain",
        "_devices/local-agent/src/layout.ts#stopLines",
        "_devices/local-agent/src/ui.ts#humanDuration",
        "_devices/local-agent/src/ui.ts#widthFrom",
        "_devices/local-agent/src/ui.ts#unicodeSafe",
        "_devices/local-agent/src/ui.ts#estimate",
        "_devices/local-agent/src/ui.ts#asLabel",
        "_devices/local-agent/src/ui.ts#asNarration",
        "_devices/local-agent/src/ui.ts#toneOf",
        "_devices/local-agent/src/ui.ts#detectMode",
        "_devices/local-agent/src/ui.ts#createUi",
    ],
    setup: () => {
        const items: Item[] = Array.from({ length: 100 }, (_, i) => ({
            tone: i % 4 === 0 ? "warn" : i % 7 === 0 ? "skip" : "ok",
            name: i % 5 === 0 ? `沙箱-${i}-😀` : `sandbox-${String(i).padStart(3, "0")}`,
            meta: i % 10 === 0 ? undefined : `running · ${i}m`,
        }));
        const fields: Footnote[] = Array.from({ length: 50 }, (_, i) => [i % 4 === 0 ? `名前-${i}` : `Setting-${i}`, `value-${i} on this host`]);
        const footnotes: Footnote[] = [
            ["status", "intentic-machine status"],
            ["stop", "intentic-machine run --stop"],
        ];
        const longDetail = "layer 3 of 7 downloading sha256:abcdef0123456789\twith\ncontrols ".repeat(32);
        const longAnsi = `\u001b[2m${"正在复制项目文件夹中的所有文件和目录😀e\u0301 ".repeat(32)}\u001b[0m`;
        const paragraph =
            "The sync transport synchronizes every workspace change between this device and the sandbox while keeping URLs like https://sandbox-40ebeea77f90.intentic.dev/path intact across narrow terminals and CJK labels 同步文件夹到沙箱 ".repeat(
                4,
            );
        const stopText = explain(
            "One check could not complete.",
            "the local container daemon did not respond within the timeout window.",
            "start Docker Desktop and run the same command again.",
        );

        return () => {
            const stdout: string[] = [];
            const stderr: string[] = [];
            const plainOut: string[] = [];
            const ui = createUi(
                {
                    stdout: { write: (chunk: string) => stdout.push(chunk), isTTY: true, columns: 80 },
                    stderr: { write: (chunk: string) => stderr.push(chunk) },
                    env: { FORCE_COLOR: "1", LANG: "en_US.UTF-8" },
                    platform: "linux",
                },
                { stamp: "intentic-machine 1.0.0" },
            );
            ui.begin("intentic · status", [
                { phase: "check", label: "Check this device", weight: 10 },
                { phase: "sync", label: "Check sync pairings", weight: 10 },
            ]);
            ui.step("check", "checking this device…");
            ui.items(items);
            ui.section("details");
            ui.fields(fields);
            for (let i = 0; i < 20; i += 1) {
                ui.row("pass", `Check ${i}`, "verified every setting across the host and container runtime without errors");
                ui.note(`Note ${i}: this long narration wraps across two terminal lines inside the eighty-column viewport`);
                ui.warn(`Warning ${i} first line wraps comfortably across the terminal width\nSecond line of warning ${i}`);
            }
            for (let i = 0; i < 200; i += 1) {
                ui.detail(`${i} ${i % 2 === 0 ? longDetail : longAnsi}`);
            }
            ui.step("extra", "finishing up extra checks… . ");
            ui.quiet("No stale entries left.");
            ui.finished("Everything is healthy.", "https://sandbox-40ebeea77f90.intentic.dev", "Return to your browser to keep working.", footnotes);
            ui.fail(stopText);
            ui.close();

            const plain = createUi({
                stdout: { write: (chunk: string) => plainOut.push(chunk), isTTY: false },
                stderr: { write: () => undefined },
                env: {},
                platform: "linux",
            });
            plain.act("Stopping sandbox-x");
            plain.items(items.slice(0, 10));
            plain.section("plain");
            plain.fields(fields.slice(0, 10));
            plain.row("warn", "Disk", "low");
            plain.done("Stopped sandbox-x.");

            const wrapped: string[] = [];
            for (let i = 0; i < 100; i += 1) {
                wrapped.push(...wrap(paragraph, 64));
            }
            const truncated: string[] = [];
            for (let i = 0; i < 200; i += 1) {
                truncated.push(truncate(i % 2 === 0 ? longDetail : longAnsi, 40));
            }
            const label = asLabel("enrolling this machine… . ");
            const dur = humanDuration(92_400);
            const est = estimate(400, 100, 100);
            if (label !== "Enrolling this machine" || dur !== "2m" || est !== "5m" || wrapped.length === 0 || truncated.length !== 200) {
                throw new Error("unexpected layout helper output");
            }
            const renderedScreen = screen(stdout.join("")).join("\n");
            if (!renderedScreen.includes("Everything is healthy.")) {
                throw new Error("missing verdict line in rendered screen");
            }
            return {
                screenHash: digest(renderedScreen),
                stderrHash: digest(stderr.join("")),
                plainHash: digest(plainOut.join("")),
                wrappedHash: digest(wrapped.join("\n")),
                truncatedHash: digest(truncated.join("\n")),
                wrappedLines: wrapped.length,
            };
        };
    },
};
