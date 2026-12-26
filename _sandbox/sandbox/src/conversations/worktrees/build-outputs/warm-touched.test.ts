import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type CrateDir, watchTouchedCrates } from "./warm-touched.js";

// Which Cargo workspaces of a checkout a turn's calls touch (warm-touched.ts): the ones whose target is worth copying.

const CRATES: readonly CrateDir[] = [
    { repo: "intentic", rel: "_editor/desktop-app/src-tauri" },
    { repo: "intentic", rel: "_hosts/ic" },
    { repo: "engine", rel: "" },
];

const ran = (target: string): AgentEvent => ({ kind: "tool_call", id: "1", name: "Bash", category: "execute", status: "in_progress", target });

const touchedBy = async (events: readonly AgentEvent[], crates = CRATES): Promise<{ readonly touched: string[]; readonly asked: number }> => {
    const touched: string[] = [];
    let asked = 0;
    const watch = watchTouchedCrates(
        () => {
            asked += 1;
            return Promise.resolve(crates);
        },
        ({ repo, rel }) => touched.push(`${repo}:${rel}`),
    );
    for (const event of events) {
        await watch(event);
    }
    return { touched, asked };
};

test("a call that names a workspace and something of Rust in it touches that workspace, once", async () => {
    const calls = [ran("sed -n 1,80p /work/intentic/_hosts/ic/src/main.rs"), ran("cd /work/intentic/_hosts/ic && cargo test"), ran("cargo check --manifest-path _hosts/ic/Cargo.toml")];
    expect(await touchedBy(calls)).toEqual({ touched: ["intentic:_hosts/ic"], asked: 1 });
});

test("a turn that never speaks of Rust reads no manifests and seeds nothing, whatever folders it names", async () => {
    expect(await touchedBy([ran("ls _hosts/ic"), ran("rg -n mount _editor/desktop-app/src-tauri/tauri.conf.json"), { kind: "delta", text: "cargo test in _hosts/ic" }])).toEqual({ touched: [], asked: 0 });
});

test("Rust elsewhere touches no workspace it does not name, one with a longer name included", async () => {
    expect((await touchedBy([ran("rg -n spawn -g '*.rs' /work"), ran("cat _hosts/ic-old/src/main.rs"), ran("cat my_hosts/ic/src/main.rs")])).touched).toEqual([]);
});

test("a workspace that is its repo's own folder is named by the repo", async () => {
    expect((await touchedBy([ran("cat /work/engine/src/lib.rs")])).touched).toEqual(["engine:"]);
    expect((await touchedBy([ran("cat src/lib.rs")], [{ repo: "root", rel: "" }])).touched).toEqual(["root:"]);
});

test("files a call only carries as locations, or as input that came late, count too", async () => {
    const edit: AgentEvent = { kind: "tool_call", id: "1", name: "Edit", category: "edit", status: "in_progress", locations: [{ path: "/work/intentic/_hosts/ic/src/a.rs" }] };
    const late: AgentEvent = { kind: "tool_call_update", id: "2", input: '{"command":"cargo build -p intentic","cwd":"/work/intentic/_editor/desktop-app/src-tauri"}' };
    expect((await touchedBy([edit, late])).touched).toEqual(["intentic:_hosts/ic", "intentic:_editor/desktop-app/src-tauri"]);
});
