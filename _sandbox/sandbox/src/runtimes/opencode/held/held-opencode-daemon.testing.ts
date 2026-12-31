import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { serve } from "@hono/node-server";
import pino from "pino";
import { recoverCutTurns } from "../../../agent/run/turn/recovery/cut-turns.js";
import { restartResume } from "../../../agent/run/turn/recovery/restart-resume-policy.js";
import { createApp } from "../../../app.js";
import { createServices, type Services } from "../../../composition.js";
import { testConfig } from "../../../env.config.testing.js";
import { NO_LOG_FILES } from "../../../logger.js";
import type { ConversationTurn } from "../../../seams/turn-starter.js";
import type { JournalledTurn } from "../../../store/journals/turn-journal.js";

/* One daemon of held-opencode.integration.test.ts, as a process of its own so a test can kill it with -9: `bun
 * held-opencode-daemon.testing.ts <dir>`. It is the daemon's own composition over the folders of `dir`, without its boot (whose
 * sweeps are the machine's): it serves the loopback its agents ask it over, at the port `port` names, recovers the turns the
 * one before it was cut in, as the boot does, or starts those of `turns.json`, and does what the test leaves in `do/`, a file
 * each. What it logs is `daemon.log`,
 * and a conversation's rows are `rows-<id>.json` once its turn is over. */

/** What a test has the daemon do. */
export type Order =
    | { readonly kind: "steer"; readonly conversationId: string; readonly text: string }
    | { readonly kind: "reply"; readonly reply: AgentReply }
    | { readonly kind: "start"; readonly turn: ConversationTurn }
    | { readonly kind: "stop" };

/** What a daemon says of itself in `state.json`, over and over. */
export interface State {
    readonly pid: number;
    readonly recovered: boolean;
    // The conversations with a turn running, each with the cards it has up that an answer reaches.
    readonly running: Readonly<Record<string, readonly { readonly kind: string; readonly requestId: string }[]>>;
}

const [dir = ""] = import.meta.main ? process.argv.slice(2) : [];

const doAs = async (services: Services, order: Order): Promise<unknown> => {
    switch (order.kind) {
        case "steer":
            return services.turns.steerIn(order.conversationId, { text: order.text });
        case "reply":
            return services.cards.resolve(order.reply);
        case "start":
            return services.turns.start(order.turn);
        case "stop":
            await services.openCode.stop();
            process.exit(0);
    }
};

const put = (name: string, value: unknown): void => {
    writeFileSync(join(dir, `${name}.part`), JSON.stringify(value));
    renameSync(join(dir, `${name}.part`), join(dir, name));
};

const daemon = async (): Promise<void> => {
    for (const name of ["work", "history", "home", "do"]) {
        mkdirSync(join(dir, name), { recursive: true });
    }
    const logger = pino({ level: "debug" }, { write: (line: string) => appendFileSync(join(dir, "daemon.log"), line) });
    const port = Number(readFileSync(join(dir, "port"), "utf8"));
    const services = createServices(
        { ...testConfig, workspaceRoot: join(dir, "work"), historyRoot: join(dir, "history"), sandbox: { ...testConfig.sandbox, port, host: "127.0.0.1" } },
        logger,
        NO_LOG_FILES,
    );
    // The model's requests and the sandbox's tools go through the daemon, at the address the one before it had.
    serve({ fetch: createApp(services).fetch, port, hostname: "127.0.0.1" });
    const left = (await services.turnJournal.list()).filter((entry): entry is JournalledTurn => entry.kind === "turn");
    const given = new Set(left.map(({ turn }) => turn.conversationId));
    let recovered = false;
    // With a turn that ran, whose rows are not told yet.
    const ran = new Set(given);
    const tell = async (): Promise<void> => {
        const parked = new Map((await services.turnJournal.list()).flatMap((entry) => (entry.kind === "turn" ? [[entry.turn.conversationId, entry.parked ?? []] as const] : [])));
        const running = [...given]
            .filter((id) => services.conversations.state(id)?.phase.kind === "running")
            .map((id) => [id, (parked.get(id) ?? []).filter(({ requestId }) => services.cards.conversationOf(requestId) === id).map(({ kind, requestId }) => ({ kind, requestId }))] as const);
        const state: State = { pid: process.pid, recovered, running: Object.fromEntries(running) };
        for (const id of recovered ? given : []) {
            if (state.running[id] !== undefined) {
                ran.add(id);
            } else if (!parked.has(id) && ran.delete(id)) {
                // What the record holds once a turn is over and out of the journal, as a chat that opens reads it.
                put(`rows-${id}.json`, await services.transcripts.read({ id }));
            }
        }
        put("state.json", state);
    };
    if (left.length > 0) {
        await recoverCutTurns(services, left, restartResume({ ownerAsked: true, storm: false, autoResumeOnRestart: true }));
        await (await services.openCode.left?.())?.recovered();
    } else if (existsSync(join(dir, "turns.json"))) {
        const turns = JSON.parse(readFileSync(join(dir, "turns.json"), "utf8")) as readonly ConversationTurn[];
        rmSync(join(dir, "turns.json"));
        for (const turn of turns) {
            given.add(turn.conversationId);
            logger.info({ started: await services.turns.start(turn).then((started) => (typeof started === "string" ? started : started.id)) }, "test: started");
        }
    }
    recovered = true;
    for (;;) {
        for (const name of readdirSync(join(dir, "do")).toSorted()) {
            const path = join(dir, "do", name);
            if (!name.endsWith(".json")) {
                continue;
            }
            const order = JSON.parse(readFileSync(path, "utf8")) as Order;
            rmSync(path);
            if (order.kind === "start") {
                given.add(order.turn.conversationId);
            }
            logger.info({ order, answer: await doAs(services, order).then((answer) => (typeof answer === "object" ? "done" : answer), String) }, "test: did");
        }
        await tell();
        await sleep(50);
    }
};

if (import.meta.main) {
    await daemon();
}
