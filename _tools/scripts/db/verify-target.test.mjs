// Pins what the guard between db:up's container and its migration concludes from the answers it gathers. No Docker: the
// outputs are canned from real runs (pnpm 12, Prisma 7.10), with the checkout's path shortened.
import assert from "node:assert/strict";
import { test } from "node:test";
import { composeIdentity, probeRefusal, sameClusterSql, targetOf } from "./verify-target.mjs";

// The compose service's identifier on the machine this was written on: past 2^53, so a Number would round it.
const IDENTIFIER = "7663961090417463335";
const LOCAL = { host: "localhost", port: "5440" };
const BOX = '\nError: ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL\n\n  × "pnpm recursive exec" failed in /checkout/_platform/prisma\n';
const failed = (stderr) => ({ code: 1, stdout: "", stderr });
const raised = (answer) => failed(`Loaded Prisma config from prisma.config.ts.\n\nError: ERROR: verify-target: ${answer}\n\n${BOX}`);

test("DATABASE_URL is quoted by host and port only, and one that names no host is refused before anything is asked", () => {
    assert.deepEqual(targetOf("postgresql://app:***@localhost:5440/app"), { target: LOCAL });
    assert.deepEqual(targetOf("postgresql://app:***@[::1]:5440/app"), { target: { host: "[::1]", port: "5440" } });
    assert.deepEqual(targetOf("postgresql://app:***@db.example.com/app"), { target: { host: "db.example.com", port: "5432" } });
    for (const url of [undefined, "", "not a url", "localhost:5440"]) {
        assert.ok(targetOf(url).refusal, String(url));
    }
});

test("the compose service's identity is an integer kept in digits; anything else it said is a refusal quoting it", () => {
    assert.deepEqual(composeIdentity({ code: 0, stdout: `${IDENTIFIER}\n`, stderr: "" }), { identifier: IDENTIFIER });
    assert.deepEqual(composeIdentity({ code: 0, stdout: "-1234567890123456789\n", stderr: "" }), { identifier: "-1234567890123456789" });
    for (const [outcome, said] of [
        [{ code: 0, stdout: "app\n", stderr: "" }, /"app"/],
        [{ code: 0, stdout: "", stderr: "" }, /""/],
        [failed('service "postgres" is not running\n'), /is not running/],
        [failed(""), /exit 1/],
    ]) {
        assert.match(composeIdentity(outcome).refusal, said);
    }
});

test("nothing but an integer is spliced into the probe's SQL", () => {
    assert.match(sameClusterSql(IDENTIFIER), new RegExp(`= ${IDENTIFIER} THEN`));
    assert.throws(() => sameClusterSql("1; DROP TABLE users"), /is not a system identifier/);
    assert.throws(() => sameClusterSql(""), /is not a system identifier/);
});

test("the migration goes on only when the probe answered from the compose cluster itself", () => {
    assert.equal(probeRefusal(raised("same cluster"), LOCAL), undefined);
    assert.match(probeRefusal(raised("different cluster"), LOCAL), /reaches a different Postgres .*ss -ltnp \| grep :5440/);
    assert.doesNotMatch(probeRefusal(raised("different cluster"), { host: "db.example.com", port: "5432" }), /ss -ltnp/);
    // A script that never reached Prisma runs as an empty one, which exits 0: no answer, so no pass.
    assert.match(probeRefusal({ code: 0, stdout: "Script executed successfully.\n", stderr: "" }, LOCAL), /exited 0 without either answer/);
    assert.match(probeRefusal(failed(`Loaded Prisma config from prisma.config.ts.\n\nError: P1001\n${BOX}`), LOCAL), /"postgres": Error: P1001$/);
    assert.match(probeRefusal(failed(BOX), LOCAL), /exit 1$/);
});
