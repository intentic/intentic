import { EventEmitter } from "node:events";
import { access, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import * as workloadOriginal from "../../../workload/workload-class.js";

/* The wait for the page Devin's CLI signs an account in on, which looks again whenever the CLI prints, its opener writes,
   or it ends. */

// The CLI under `script` as the login sees it: pipes the test writes into, an exit and close the test says when, and the
// attempt's directory, where the opener writes the page it was handed.
class FakeCli extends EventEmitter {
    readonly stdin = new PassThrough();
    readonly stdout = new PassThrough();
    readonly stderr = new PassThrough();
    readonly pid = undefined;
    readonly signals: string[] = [];
    constructor(readonly dir: string) {
        super();
    }
    kill(signal: string): boolean {
        this.signals.push(signal);
        return true;
    }
    exit(code: number): void {
        this.emit("exit", code, null);
    }
    close(code: number): void {
        this.stdout.end();
        this.stderr.end();
        this.emit("close", code, null);
    }
}

let spawned: (cli: FakeCli) => void = () => {};
// The next CLI the login starts, once it is running and the login waits on it.
const nextCli = (): Promise<FakeCli> =>
    new Promise((resolve) => {
        spawned = resolve;
    });

jest.doMock("../../../workload/workload-class.js", () => ({
    ...workloadOriginal,
    spawnAs: (_workload: unknown, _command: string, _args: readonly string[], options: { readonly cwd: string }) => {
        const cli = new FakeCli(options.cwd);
        spawned(cli);
        return cli;
    },
}));

// Loaded after the mock: a static import would have already evaluated the graph.
const { cancelDevinLogin, startDevinLogin } = await import("./devin-login.js");

// As the CLI prints it under `script`: the link wrapped in an OSC 8 hyperlink, lines ended by the terminal's CR LF.
const PROMPT =
    "Visit \u001b]8;;https://app.devin.ai/auth/cli/continue?state=s1&code_challenge=c1\u001b\\https://app.devin.ai/auth/cli/continue?state=s1&code_challenge=c1\u001b]8;;\u001b\\ to sign in, then copy the code and paste it below.\r\n\r\n";

describe("the sign-in page", () => {
    const BROWSER_PAGE = "https://app.devin.ai/auth/cli/continue?redirect_uri=http%3A%2F%2F127.0.0.1%3A45267%2Fcallback&state=s1&code_challenge=c1";
    const gone = (dir: string): Promise<boolean> =>
        access(dir).then(
            () => false,
            () => true,
        );
    afterEach(() => {
        jest.useRealTimers();
    });

    test("is offered as soon as the manual flow prints it", async () => {
        const running = nextCli();
        const started = startDevinLogin("devin", "manual");
        const cli = await running;
        cli.stdout.write(PROMPT);
        const page = await started;
        expect(page.url).toBe("https://app.devin.ai/auth/cli/continue?state=s1&code_challenge=c1");
        expect(page.landing).toBeUndefined();
        cancelDevinLogin(page.handshake);
    });

    test("is offered once the opener has written it down", async () => {
        const running = nextCli();
        const started = startDevinLogin("devin", "browser");
        const cli = await running;
        // Beside its file, then renamed into place, as the opener does (devin-login.integration.test.ts runs the opener itself).
        await writeFile(join(cli.dir, "browser-url.1"), `${BROWSER_PAGE}\n`);
        await rename(join(cli.dir, "browser-url.1"), join(cli.dir, "browser-url"));
        const page = await started;
        expect(page.url).toBe(BROWSER_PAGE);
        expect(page.landing).toEqual({ host: "127.0.0.1", port: 45267, path: "/callback", state: "s1" });
        cancelDevinLogin(page.handshake);
    });

    // The landing is replayed to the CLI's own listener with the sign-in's code on it, so only this machine's loopback is one.
    test("that sends the browser anywhere but this machine's loopback is refused", async () => {
        const running = nextCli();
        const started = startDevinLogin("devin", "browser");
        const cli = await running;
        cli.stdout.write("https://app.devin.ai/x?redirect_uri=https%3A%2F%2Fevil.example%2Fcallback&state=s1\r\n");
        await expect(started).rejects.toThrow("does not come back to it");
        expect(await gone(cli.dir)).toBe(true);
    });

    test("opened by a CLI that then exits still counts, though the exit is heard before the output", async () => {
        const running = nextCli();
        const started = startDevinLogin("devin", "manual");
        const cli = await running;
        cli.exit(0);
        cli.stdout.write(PROMPT);
        cli.close(0);
        const page = await started;
        expect(page.url).toBe("https://app.devin.ai/auth/cli/continue?state=s1&code_challenge=c1");
        cancelDevinLogin(page.handshake);
    });

    test("half written down by the opener is no page: a CLI that ends there fails with its last words, and the attempt goes", async () => {
        const running = nextCli();
        const started = startDevinLogin("devin", "browser");
        const cli = await running;
        await writeFile(join(cli.dir, "browser-url"), BROWSER_PAGE.slice(0, 40));
        cli.stdout.write("Error: could not open a browser\r\n");
        cli.exit(1);
        cli.close(1);
        await expect(started).rejects.toThrow("Devin's CLI ended before it offered a sign-in page: Error: could not open a browser");
        expect(cli.signals).toEqual(["SIGTERM"]);
        expect(await gone(cli.dir)).toBe(true);
    });

    test("never offered by a CLI whose pipes outlive its exit fails once the short grace for its last words passes", async () => {
        jest.useFakeTimers();
        const running = nextCli();
        const started = startDevinLogin("devin", "browser");
        const cli = await running;
        const refused = started.then(
            () => "offered",
            (error: Error) => error.message,
        );
        cli.exit(1);
        await advanceTimersByTimeAsync(500);
        expect(await refused).toBe("Devin's CLI ended before it offered a sign-in page.");
        expect(await gone(cli.dir)).toBe(true);
    });

    test("not offered in time ends the CLI", async () => {
        jest.useFakeTimers();
        const running = nextCli();
        const started = startDevinLogin("devin", "browser");
        const cli = await running;
        const refused = started.then(
            () => "offered",
            (error: Error) => error.message,
        );
        cli.stdout.write("How would you like to log in?\r\n");
        await advanceTimersByTimeAsync(30_000);
        expect(await refused).toBe("Devin's CLI did not offer a sign-in page in time.");
        expect(cli.signals).toEqual(["SIGTERM"]);
        expect(await gone(cli.dir)).toBe(true);
    });
});
