import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { unstubbed } from "@intentic/testing";
import * as workloadOriginal from "../../workload/workload-class.js";
import type { VendorCli } from "./vendor-cli.js";

/* The wait for a vendor CLI's sign-in page, against a CLI the test drives: it looks again whenever the CLI prints or ends,
   and gives up at its deadline. */

// The CLI as the login sees it: pipes the test writes into, and an exit and close the test says when.
class FakeCli extends EventEmitter {
    readonly stdin = new PassThrough();
    readonly stdout = new PassThrough();
    readonly stderr = new PassThrough();
    readonly pid = undefined;
    readonly signals: string[] = [];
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

jest.doMock("../../workload/workload-class.js", () => ({
    ...workloadOriginal,
    spawnAs: () => {
        const cli = new FakeCli();
        spawned(cli);
        return cli;
    },
}));

// Loaded after the mock: a static import would have already evaluated the graph.
const { deviceCodeOf, releaseCliLogin, startCliLogin } = await import("./vendor-cli-login.js");

// As `kimi login` prints it on stderr, and `grok login --device-auth` on stdout.
const KIMI =
    "Opening browser for Kimi device login: https://www.kimi.com/code/authorize_device?user_code=YZOJ-J7NR\nIf the browser did not open, paste the URL above and enter code: YZOJ-J7NR\n";
const GROK =
    "To sign in, open this URL in your browser:\r\n\r\n  https://accounts.x.ai/oauth2/device?user_code=K4TC-VC3F\r\n\r\nConfirm this code in your browser:\r\n\r\n  K4TC-VC3F\r\n";

describe("the sign-in page", () => {
    const CLI = unstubbed<VendorCli>("cli", { name: "Fake CLI", login: { argv: (binary) => [binary], env: () => ({}), deviceCode: deviceCodeOf } });
    let root = "";
    beforeEach(async () => {
        root = await mkdtemp(join(tmpdir(), "vendor-cli-login-"));
    });
    afterEach(async () => {
        jest.useRealTimers();
        await rm(root, { recursive: true, force: true });
    });
    const attempts = (): Promise<string[]> => readdir(join(root, ".signing-in"));

    test("is offered as soon as the CLI prints it", async () => {
        const running = nextCli();
        const started = startCliLogin(CLI, "fake-cli", root);
        const cli = await running;
        cli.stderr.write(KIMI);
        expect(await started).toEqual(
            expect.objectContaining({ url: "https://www.kimi.com/code/authorize_device?user_code=YZOJ-J7NR", code: "YZOJ-J7NR" }),
        );
        await releaseCliLogin((await started).handshake);
    });

    // An attempt's home holds tokens once the CLI has signed in, and only the daemon that started it ever removed it.
    test("starting one clears an attempt a stopped daemon left past its window, and none still inside it", async () => {
        await mkdir(join(root, ".signing-in", "left", "home"), { recursive: true });
        await mkdir(join(root, ".signing-in", "open"), { recursive: true });
        const longAgo = new Date(Date.now() - 31 * 60_000);
        await utimes(join(root, ".signing-in", "left"), longAgo, longAgo);
        const running = nextCli();
        const started = startCliLogin(CLI, "fake-cli", root);
        (await running).stderr.write(KIMI);
        const { handshake } = await started;
        expect((await attempts()).toSorted()).toEqual([handshake, "open"].toSorted());
        await releaseCliLogin(handshake);
    });

    test("printed by a CLI that then exits still counts, though the exit is heard before the output", async () => {
        const running = nextCli();
        const started = startCliLogin(CLI, "fake-cli", root);
        const cli = await running;
        cli.exit(0);
        cli.stdout.write(GROK);
        cli.close(0);
        expect(await started).toEqual(expect.objectContaining({ code: "K4TC-VC3F" }));
        await releaseCliLogin((await started).handshake);
    });

    test("never printed by a CLI that ends fails with its last words, and the attempt goes", async () => {
        const running = nextCli();
        const started = startCliLogin(CLI, "fake-cli", root);
        const cli = await running;
        cli.stderr.write("Starting…\nLogin failed: no network\n");
        cli.exit(1);
        cli.close(1);
        await expect(started).rejects.toThrow("Fake CLI ended before it offered a sign-in page: Login failed: no network");
        expect(cli.signals).toEqual(["SIGTERM"]);
        expect(await attempts()).toEqual([]);
    });

    test("never printed by a CLI whose pipes outlive its exit fails once the short grace for its last words passes", async () => {
        jest.useFakeTimers();
        const running = nextCli();
        const started = startCliLogin(CLI, "fake-cli", root);
        const cli = await running;
        const refused = started.then(
            () => "offered",
            (error: Error) => error.message,
        );
        cli.exit(1);
        await advanceTimersByTimeAsync(500);
        expect(await refused).toBe("Fake CLI ended before it offered a sign-in page.");
        expect(await attempts()).toEqual([]);
    });

    test("not printed in time ends the CLI", async () => {
        jest.useFakeTimers();
        const running = nextCli();
        const started = startCliLogin(CLI, "fake-cli", root);
        const cli = await running;
        const refused = started.then(
            () => "offered",
            (error: Error) => error.message,
        );
        cli.stderr.write("Starting…\n");
        await advanceTimersByTimeAsync(30_000);
        expect(await refused).toBe("Fake CLI did not offer a sign-in page in time.");
        expect(cli.signals).toEqual(["SIGTERM"]);
        expect(await attempts()).toEqual([]);
    });
});
