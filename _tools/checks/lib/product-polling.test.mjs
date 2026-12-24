// Pins what counts as polling in product code, since a rule that names a deadline or an event loop as a poll teaches
// people to paste a pragma rather than read it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isProductPath, languageOf, pollingIn } from "./product-polling.mjs";

const rules = (path, text) => pollingIn(path, text).map(({ rule, line }) => `${rule}@${line}`);
const js = (...lines) => rules("_sandbox/sandbox/src/a.ts", lines.join("\n"));
const rust = (...lines) => rules("_editor/desktop-app/src-tauri/src/a.rs", lines.join("\n"));
const shell = (...lines) => rules("_hosts/scripts-kit/a.sh", lines.join("\n"));

test("a repeating timer counts, a single deadline does not", () => {
    assert.deepEqual(js("const timer = setInterval(() => refresh(), 5_000);", "window.setInterval(tick, 1000);"), ["interval@1", "interval@2"]);
    assert.deepEqual(js("const timer = setTimeout(() => controller.abort(), 30_000);", "clearInterval(timer);", "let t: ReturnType<typeof setInterval>;"), []);
    assert.deepEqual(js("const poll = usePoll({ everyMs: 2_000, check });", "usePollWhile(open, { everyMs, check });", "export const usePoll = ({ everyMs }: PollOptions): Poll => {"), ["interval@1", "interval@2"]);
    assert.deepEqual(rust("let mut tick = tokio::time::interval(POLL);", "let t = tokio::time::timeout(LIMIT, read()).await;"), ["interval@1"]);
    assert.deepEqual(rust("use tokio::time::{interval, Duration};", "let mut every = interval(Duration::from_secs(5));"), ["interval@2"]);
});

test("a loop that sleeps between looks counts once, anchored to the loop", () => {
    assert.deepEqual(js("while (!ready()) {", "    await sleep(500);", "    await Bun.sleep(20);", "}"), ["sleep-loop@1"]);
    assert.deepEqual(js("for (;;) {", "    if (done()) {", "        break;", "    }", "    await new Promise((resolve) => setTimeout(resolve, POLL_MS));", "}"), ["sleep-loop@1"]);
    assert.deepEqual(js("do {", "    await new Promise((r) => {", "        setTimeout(r, 100);", "    });", "} while (!ok());"), ["sleep-loop@1"]);
    assert.deepEqual(js("while (!ok()) await delay(100);"), ["sleep-loop@1"]);
    assert.deepEqual(js("for (const item of items) {", "    await check(item);", "}"), []);
});

test("a wait outside the loop's own step is not its poll: a callback, a race, a for await, a lone sleep", () => {
    assert.deepEqual(js("for (const id of ids) {", "    queue.push(async () => {", "        await sleep(100);", "    });", "}"), []);
    assert.deepEqual(js("while (open) {", "    await Promise.race([next(), sleep(IDLE_MS)]);", "}"), []);
    assert.deepEqual(js("for await (const chunk of stream) {", "    await sleep(10);", "}"), []);
    assert.deepEqual(js("await sleep(250);", "await wait(child);"), []);
    assert.deepEqual(js("while (busy()) {", "    await new Promise((r) => setTimeout(r, 0));", "}"), []);
});

test("a loop over a collection paces its work; a counted loop is a retry", () => {
    assert.deepEqual(js("for (const path of paths) {", "    await remove(path);", "    await sleep(PACE_MS);", "}"), []);
    assert.deepEqual(js("for (let attempt = 0; attempt < TRIES; attempt++) {", "    await sleep(backoff(attempt));", "}"), ["sleep-loop@1"]);
    assert.deepEqual(rust("for unit in units {", "    sleep(PACE);", "}", "for _ in 0..25 {", "    std::thread::sleep(STEP);", "}"), ["sleep-loop@4"]);
});

test("a function that hands itself to setTimeout counts, a debounce does not", () => {
    const text = [
        "const tick = async () => {",
        "    try {",
        "        await refresh();",
        "    } finally {",
        "        timer = setTimeout(tick, 5_000);",
        "    }",
        "};",
        "class Watcher {",
        "    private poll(): void {",
        "        this.timer = setTimeout(() => void this.poll(), this.every);",
        "    }",
        "}",
        "function schedule() {",
        "    clearTimeout(timer);",
        "    timer = setTimeout(flush, 50);",
        "}",
    ];
    assert.deepEqual(js(...text), ["rearming-timeout@5", "rearming-timeout@10"]);
});

test("a re-arm to the next deadline, or into the function's other step, is not a poll", () => {
    const text = [
        "const check = () => {",
        "    quiet = setTimeout(check, Math.max(0, lastChange + QUIET_MS - Date.now()));",
        "};",
        "const markCopied = (code) => {",
        "    timer = setTimeout(() => markCopied(undefined), COPIED_MS);",
        "};",
        "const look = () => {",
        "    timer = setTimeout(look, remaining);",
        "};",
    ];
    assert.deepEqual(js(...text), []);
});

test("a query refetched on a number counts; a function or computed deciding per state does not", () => {
    assert.deepEqual(
        js(
            "useQuery({ queryKey, refetchInterval: POLL_MS });",
            "useQuery({ refetchInterval: 5_000 });",
            "useQuery({ refetchInterval: open ? FAST_MS : false });",
            "useQuery({ refetchInterval: (query) => (query.state.data?.running ? 2_000 : false) });",
            "useQuery({ refetchInterval: computed(() => pollMs(run.value)) });",
            "useQuery({ refetchInterval: false });",
            "    readonly pollingInterval?: number;",
        ),
        ["refetch-interval@1", "refetch-interval@2", "refetch-interval@3"],
    );
});

test("code quoted in a string, a template or a comment is not code", () => {
    assert.deepEqual(js("// setInterval(poll, 1000);", "const doc = `while (x) {", "  await sleep(10);", "}`;", 'const s = "setInterval(f, 1)";'), []);
});

test("a Vue file is read in its script only", () => {
    const text = ["<template>", "  <p>setInterval(x, 1)</p>", "</template>", '<script setup lang="ts">', "const t = setInterval(load, 1000);", "</script>"].join("\n");
    assert.deepEqual(rules("_editor/web/src/A.vue", text), ["interval@5"]);
});

test("a Rust loop that sleeps counts; a sleep in a select!, a spawned task, an event loop or a test does not", () => {
    assert.deepEqual(rust("loop {", "    if ready() {", "        break;", "    }", "    tokio::time::sleep(POLL).await;", "}"), ["sleep-loop@1"]);
    assert.deepEqual(rust("while !path.exists() {", "    std::thread::sleep(Duration::from_millis(100));", "}"), ["sleep-loop@1"]);
    assert.deepEqual(rust("loop {", "    let next = events.next().await;", "    events = loop {", "        tokio::time::sleep(RETRY).await;", "        if let Ok(e) = reopen() {", "            break e;", "        }", "    };", "}"), ["sleep-loop@3"]);
    assert.deepEqual(rust("let reopened = loop {", "    sleep(RETRY).await;", "};"), ["sleep-loop@1"]);
    assert.deepEqual(rust("loop {", "    tokio::select! {", "        () = tokio::time::sleep(IDLE) => break,", "        msg = rx.recv() => handle(msg),", "    }", "}"), []);
    assert.deepEqual(rust("loop {", "    let conn = listener.accept().await?;", "    tokio::spawn(async move {", "        sleep(GRACE).await;", "    });", "}"), []);
    assert.deepEqual(rust("while let Some(event) = rx.recv().await {", "    sleep(DEBOUNCE).await;", "}"), []);
    assert.deepEqual(rust("#[cfg(test)]", "mod tests {", "    fn waits() {", "        loop {", "            sleep(Duration::from_millis(5));", "        }", "    }", "}"), []);
    assert.deepEqual(rust('const SCRIPT: &str = r#"', "while true; do sleep 1; done", '"#;', "let c = '{';", "fn f<'a>(x: &'a str) {}"), []);
});

test("a Blood loop that sleeps counts; a collection's, an event loop's, a closure's and a lone sleep do not", () => {
    const at = (source) => pollingIn("_hosts/ic/src/a.blood", source).map(({ rule, line }) => `${rule}:${line}`);
    assert.deepEqual(at("fn wait() {\n    while !up() {\n        std.sys.Clock.sleep(std.time.seconds(3))\n    }\n}\n"), ["sleep-loop:2"]);
    assert.deepEqual(at("let end = loop {\n    if done() is .Some(over) { break over }\n    std.time.sleep(AGAIN)\n}\n"), ["sleep-loop:1"]);
    assert.deepEqual(at("for attempt in 0..TRIES { std.time.sleep(AGAIN) }\n"), ["sleep-loop:1"]);
    assert.deepEqual(at("for one in found {\n    std.time.sleep(AGAIN)\n}\n"), []);
    assert.deepEqual(at("while (try told.recv()) is .Ok(one) {\n    std.time.sleep(SETTLE)\n}\n"), []);
    assert.deepEqual(at("loop {\n    s.spawn({ mut job =>\n        std.time.sleep(LATER)\n    })\n}\n"), []);
    assert.deepEqual(at("std.time.sleep(ONCE)\n// loop { std.time.sleep(ONCE) }\n"), []);
});

test("a shell loop that sleeps counts, at the loop's line, one-liner or not", () => {
    assert.deepEqual(shell("until curl -fs http://127.0.0.1:8080/health; do", "    sleep 1", "done"), ["sleep-loop@1"]);
    assert.deepEqual(shell("while true; do check || sleep 5; done"), ["sleep-loop@1"]);
    assert.deepEqual(shell("for i in $(seq 1 30)", "do", "  sleep 2", "done"), ["sleep-loop@1"]);
    assert.deepEqual(shell("sleep 2", "echo done sleeping", "# while true; do sleep 1; done"), []);
    assert.deepEqual(shell("while read -r line; do", "  sleep 0.1", "done < input"), []);
    assert.deepEqual(shell("cat <<'EOF'", "while true; do sleep 1; done", "EOF"), []);
});

test("product scope leaves out tests, harnesses, build scripts and output; shell is known by its shebang", () => {
    assert.equal(isProductPath("_sandbox/sandbox/src/a.ts"), true);
    assert.equal(isProductPath("_devices/webext/src/background/scripts/runtime.ts"), true);
    assert.equal(isProductPath("_hosts/os-image/rootfs/usr/libexec/intentic-os/tpm-enroll"), true);
    assert.equal(isProductPath("_sandbox/sandbox/bin/tmux-run"), true);
    assert.equal(isProductPath("_sandbox/sandbox/docker-entrypoint.sh"), true);
    assert.equal(isProductPath("_sandbox/sandbox/src/agent/run/harness/plan.ts"), true);
    assert.equal(isProductPath("_platform/api/src/sandbox/hosted/build/hosted-build.ts"), true);
    for (const path of [
        "_sandbox/sandbox/src/a.test.ts",
        "_sandbox/sandbox/src/a.testing.ts",
        "_sandbox/sandbox/src/tests/a.ts",
        "_editor/web/e2e/a.ts",
        "_sandbox/sandbox/src/harness/e2e-harness.ts",
        "_sandbox/sandbox/scripts/dev-sandbox.mjs",
        "_editor/web/vite.config.ts",
        "_editor/web/dist/a.js",
        "_tools/checks/a.mjs",
        "_site/site/src/a.ts",
        "_devices/remoted/src/camera/choose_tests.blood",
        "_editor/web/vite.shared.ts",
        "_editor/desktop-app/local/devDesktop.ts",
        "_hosts/os-image/view.sh",
        "_hosts/ic/engine/build.sh",
    ]) {
        assert.equal(isProductPath(path), false, path);
    }
    assert.equal(languageOf("_hosts/bin/ic-up", "#!/usr/bin/env bash\nset -e"), "shell");
    assert.equal(languageOf("_hosts/bin/README", "# Hosts"), undefined);
});
