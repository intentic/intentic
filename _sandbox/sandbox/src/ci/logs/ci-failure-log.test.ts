import { type Logger, pino } from "pino";
import { createCiFailureLog } from "./ci-failure-log.js";
import { refusedFetchError } from "@intentic/testing/real-failures";
import { CiRateLimited, CiRefused } from "../../forge/refusals.js";

const logging = () => {
    const lines: Record<string, unknown>[] = [];
    const logger: Logger = pino({ level: "debug", messageKey: "message" }, { write: (line: string) => lines.push(JSON.parse(line)) });
    const clock = { at: 0 };
    return { lines, clock, log: createCiFailureLog(logger, "failed", "works again", () => clock.at) };
};

const refused = (): Error => new CiRefused("list runs of acme/web", 401, "Bad credentials");

test("one failure is one line per repo however often it is met, a new way of failing is news, and recovery counts what it folded", () => {
    const { lines, clock, log } = logging();
    for (let pass = 0; pass < 5; pass += 1) {
        log.failed("web", refused());
        clock.at += 60 * 60_000;
    }
    log.failed("api", refused());
    log.failed("web", new CiRefused("list runs of acme/web", 502, "Bad gateway"));
    log.failed("web", new CiRefused("list runs of acme/web", 502, "Bad gateway"));
    log.succeeded("web");
    log.succeeded("web");
    expect(lines).toMatchObject([
        { repo: "web", status: 401, message: "failed" },
        { repo: "api", status: 401 },
        { repo: "web", status: 502 },
        { repo: "web", after: "502", message: "works again" },
    ]);
});

test("a loop that asks first backs off a network failure, and a 401 waits for the token to change", async () => {
    const { clock, log } = logging();
    log.failed("registry", await refusedFetchError(), "t1");
    expect(log.due("registry", "t1")).toBe(false);
    clock.at += 2 * 60 * 60_000;
    expect(log.due("registry", "t1")).toBe(true);
    log.failed("registry", refused(), "t1");
    clock.at += 24 * 60 * 60_000;
    expect(log.due("registry", "t1")).toBe(false);
    expect(log.due("registry", "t2")).toBe(true);
});

test("only an unexpected error keeps its stack: a forge's answer, a network failure and a spent limit are said in words", async () => {
    const { lines, log } = logging();
    log.failed("a", refused());
    log.failed("b", await refusedFetchError());
    log.failed("c", new CiRateLimited("api.github.com", 0));
    log.failed("d", new TypeError("Cannot read properties of undefined (reading 'id')"));
    expect(lines.map((line) => line["err"] !== undefined)).toEqual([false, false, false, true]);
});
