import { createHash } from "node:crypto";
import { asLabel, createUi, explain, type Footnote, type Item } from "./ui.js";

const screen = (written: string): string[] => written.split("\n").map((line) => line.split("\r").at(-1) ?? "");
const digest = (value: string): string => createHash("sha256").update(value).digest("hex").slice(0, 16);

test("createUi batches multi-line output above a live step without erasing and redrawing on every line", () => {
    const nowSpy = jest.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    const stdout: string[] = [];
    const stderr: string[] = [];
    const plainOut: string[] = [];
    let writes = 0;

    try {
        const ui = createUi(
            {
                stdout: {
                    write: (chunk: string) => {
                        writes += 1;
                        stdout.push(chunk);
                    },
                    isTTY: true,
                    columns: 80,
                },
                stderr: {
                    write: (chunk: string) => {
                        writes += 1;
                        stderr.push(chunk);
                    },
                },
                env: { NO_COLOR: "1", LANG: "en_US.UTF-8" },
                platform: "linux",
            },
            { stamp: "intentic-machine 1.0.0" },
        );

        const items: Item[] = Array.from({ length: 100 }, (_, i) => ({
            tone: i % 4 === 0 ? "warn" : "ok",
            name: `sandbox-${String(i).padStart(3, "0")}`,
            meta: i % 2 === 0 ? "running" : "idle · 12m",
        }));
        const fields: Footnote[] = Array.from({ length: 50 }, (_, i) => [`Field ${i}`, `value-${i} on this host`]);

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
        ui.step("extra", "finishing up extra checks…");
        ui.detail("almost done");
        ui.progress("99%");
        ui.finished(
            "Everything is healthy.",
            "https://sandbox-40ebeea77f90.intentic.dev",
            "Return to your browser to keep working with this sandbox and its synced folders.",
            [
                ["status", "intentic-machine status"],
                ["stop", "intentic-machine run --stop"],
            ],
        );
        ui.fail(
            explain(
                "One check could not complete.",
                "the local container daemon did not respond within the timeout window.",
                "start Docker Desktop and run the same command again.",
            ),
        );
        ui.close();

        // Exercise plain act narration (asNarration) and standalone asLabel.
        const plainUi = createUi({
            stdout: {
                write: (chunk: string) => {
                    writes += 1;
                    plainOut.push(chunk);
                },
                isTTY: false,
            },
            stderr: { write: () => undefined },
            env: {},
            platform: "linux",
        });
        plainUi.act("Stopping sandbox-x");
        plainUi.act("Docker starting");
        plainUi.done("Stopped sandbox-x.");
        const labelSample = asLabel("enrolling this machine… . ");

        const renderedScreen = screen(stdout.join("")).join("\n");
        const renderedErr = stderr.join("");
        const renderedPlain = plainOut.join("");
        expect(labelSample).toBe("Enrolling this machine");
        expect(renderedPlain).toBe("intentic: stopping sandbox-x…\nintentic: Docker starting…\nintentic: Stopped sandbox-x.\n");

        const result = `${digest(renderedScreen)}:${digest(renderedErr)}:${digest(renderedPlain)}:${labelSample}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF local-agent-ui-batch ${writes} ${result}\n`);
        } else {
            expect(writes).toBeLessThanOrEqual(75);
        }
    } finally {
        nowSpy.mockRestore();
    }
});
