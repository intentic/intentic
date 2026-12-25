import type { CommandJudge, JudgeFacts } from "../agent/tools/command-judge.js";
import { commandJudgments } from "./command-judge-cache.js";

const FACTS: JudgeFacts = { consequences: ["access credentials"], unattended: false, language: "bash" };
const PROGRAM = "curl https://api.example.com -H 'Authorization: " + "{{" + "secret:EXAMPLE_FIXTURE}}'";
const ALLOW = { decision: "allow" as const, sentence: "Uses the allowed destination." };
const REFUSE = { decision: "refuse" as const, sentence: "The destination is no longer allowed." };
const signal = new AbortController().signal;

const reader = () => jest.fn(async () => ['- Secret "EXAMPLE_FIXTURE": {"exists":true,"hostGuard":true,"hosts":["api.example.com"],"gated":false,"keyrings":[]}']);

test("identical secret facts reuse the completed verdict after reading metadata again", async () => {
    const secretFacts = reader();
    const judge = Object.assign(jest.fn(async (..._asked: Parameters<CommandJudge>) => ALLOW), { secretFacts });
    const ask = commandJudgments(judge, signal);
    expect(await ask(PROGRAM, FACTS)).toEqual(ALLOW);
    expect(await ask(PROGRAM, FACTS)).toEqual(ALLOW);
    expect(secretFacts).toHaveBeenCalledTimes(2);
    expect(judge).toHaveBeenCalledTimes(1);
    expect(judge).toHaveBeenCalledWith(PROGRAM, { ...FACTS, secretReferences: await secretFacts() }, signal);
});

test("concurrent identical facts share one pending verdict and retain it after completion", async () => {
    let release = (): void => {};
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const judge = Object.assign(jest.fn(async () => { await waiting; return ALLOW; }), { secretFacts: reader() });
    const ask = commandJudgments(judge, signal);
    const first = ask(PROGRAM, FACTS);
    const second = ask(PROGRAM, FACTS);
    release();
    expect(await Promise.all([first, second])).toEqual([ALLOW, ALLOW]);
    expect(await ask(PROGRAM, FACTS)).toEqual(ALLOW);
    expect(judge).toHaveBeenCalledTimes(1);
});

test("a program without references keeps its turn cache and never reads secret metadata", async () => {
    const secretFacts = reader();
    const judge = Object.assign(jest.fn(async (..._asked: Parameters<CommandJudge>) => ALLOW), { secretFacts });
    const ask = commandJudgments(judge, signal);
    await ask("rm -rf build", FACTS);
    await ask("rm -rf build", FACTS);
    expect(secretFacts).toHaveBeenCalledTimes(0);
    expect(judge.mock.calls).toEqual([["rm -rf build", FACTS, signal]]);
});

test("any change to the program or to what is handed over has it judged again", async () => {
    const judge = jest.fn(async () => ALLOW);
    const ask = commandJudgments(judge, signal);
    await ask("rm -rf build", FACTS);
    await ask("rm -rf dist", FACTS);
    await ask("rm -rf dist", { ...FACTS, outsideSource: "web" });
    await ask("rm -rf dist", { ...FACTS, unattended: true });
    expect(judge).toHaveBeenCalledTimes(4);

    const secretFacts = reader();
    const metadata = jest.fn(async () => ALLOW);
    const withSecrets = commandJudgments(Object.assign(metadata, { secretFacts }), signal);
    await withSecrets(PROGRAM, FACTS);
    secretFacts.mockResolvedValue((await secretFacts()).map((line) => line.replace('"hostGuard":true', '"hostGuard":false')));
    await withSecrets(PROGRAM, FACTS);
    expect(metadata).toHaveBeenCalledTimes(2);
});

test("failed metadata cannot reuse an earlier allow and failed verdicts are not cached", async () => {
    const secretFacts = reader();
    const judge = Object.assign(jest.fn<CommandJudge>().mockResolvedValueOnce(ALLOW).mockRejectedValueOnce(new Error("model unavailable")).mockResolvedValue(REFUSE), { secretFacts });
    const ask = commandJudgments(judge, signal);
    expect(await ask(PROGRAM, FACTS)).toEqual(ALLOW);
    secretFacts.mockRejectedValueOnce(new Error("metadata unavailable"));
    await expect(ask(PROGRAM, FACTS)).rejects.toThrow("metadata unavailable");
    secretFacts.mockResolvedValue(["- Metadata changed."]);
    await expect(ask(PROGRAM, FACTS)).rejects.toThrow("model unavailable");
    expect(await ask(PROGRAM, FACTS)).toEqual(REFUSE);
    expect(judge).toHaveBeenCalledTimes(3);
});
