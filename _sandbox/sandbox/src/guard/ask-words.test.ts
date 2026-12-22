import { callWords, declinedWords, neverWords, nowhereWords, queuedWords, unansweredWords, waitingWords, wakeWords } from "./ask-words.js";

// What the agent reads of a call a person is asked about, whichever way it comes out: every gate's sentences are these.

const DEVICE = callWords({ gate: "device-command", device: "rog", program: "rm -rf ~/old-builds", how: "command" });

test("a card still up: nothing ran, nothing refused it, and how the answer is collected", () => {
    expect(waitingWords(DEVICE)).toBe(
        'Still waiting for the owner: a card asks them to allow running this on "rog". It has not run yet, and nothing failed or refused it. ' +
            "The card stays up until they answer: make exactly the same call again to wait for their answer, and if they allow it after this " +
            "turn ends you are woken to make it then. Do not run a different command to do the same thing.",
    );
});

test("a queued call: queued as a need, nothing ran, not to go around it, and that the turn may end", () => {
    expect(queuedWords("this turn took in outside content (a fetched web page)", DEVICE, "need-q1")).toBe(
        'Queued for the owner: this turn took in outside content (a fetched web page), so running this on "rog" waits for their yes. ' +
            "It has not run yet. It waits for them as a need (need-q1) with no time limit, and this turn may end while it does: if they " +
            "allow it, this conversation is woken to make this exact call again, and it goes through then, once. Nothing is broken and nothing " +
            "refused it, and the same call made again meanwhile gets this same answer. Do not run a different command to do the same thing. " +
            "Only the owner changes what their guardrails queue, on Sandbox ▸ Guardrails; `guardrails` prints them.",
    );
});

test("a no, bare or with a note, which may ask for the very other way a bare one leaves shut", () => {
    expect(declinedWords(DEVICE, undefined)).toBe('The owner declined running this on "rog", so it did not run. Do not run a different command to do the same thing.');
    expect(declinedWords(DEVICE, "Clear the cache instead.")).toBe(
        'The owner declined running this on "rog", so it did not run. Their note: Clear the cache instead. ' +
            "Do not run a different command to do the same thing, unless their note asks for it.",
    );
});

test("nobody answered, nobody could be asked, and the guardrails' own refusal", () => {
    expect(unansweredWords(DEVICE)).toBe('The turn ended before anyone answered about running this on "rog", so it did not run.');
    expect(nowhereWords(DEVICE)).toBe('There is nowhere to ask the owner about running this on "rog" from here, so it did not run.');
    expect(neverWords(DEVICE, "as set for the whole use case in the owner's guardrails")).toBe(
        "The owner's guardrails do not allow running this on \"rog\", as set for the whole use case in the owner's guardrails, so it did not run. " +
            "Do not run a different command to do the same thing.",
    );
});

test("a late answer's wake quotes the call, in a fence its own backticks cannot close, and words it for whoever answers", () => {
    expect(wakeWords({ ...DEVICE, call: "echo `done`" }, { yes: true })).toBe(
        'The owner allowed running this on "rog", which waited for their answer. It has not run yet:\n\n```\necho `done`\n```\n\n' +
            "Run it now with exactly the same call: the same tool, the same command and the same arguments. The yes is kept for that " +
            "exact call and used once; anything different is decided afresh.",
    );
    expect(wakeWords({ ...DEVICE, call: "a ``` b" }, { yes: true })).toContain("````\na ``` b\n````");
    const release = { who: "ada@example.com", doing: 'releasing "DATABASE_URL"', notYet: "It has not been used yet", again: "Make exactly the same call again now.", declinedSo: "it was not used" };
    expect(wakeWords(release, { yes: true })).toBe(
        'ada@example.com allowed releasing "DATABASE_URL", which waited for their answer. It has not been used yet.\n\n' +
            "Make exactly the same call again now. The yes is kept for that exact call and used once; anything different is decided afresh.",
    );
    expect(wakeWords(release, { yes: false, note: "Not tonight." })).toBe(
        'ada@example.com declined releasing "DATABASE_URL", which waited for their answer, so it was not used.\n\nTheir note: Not tonight.',
    );
});

test("a bare no wakes nobody", () => {
    expect(wakeWords(DEVICE, { yes: false, note: undefined })).toBeUndefined();
});

test("a device call's words name the folder and environment beside the command, so the same call can be made again", () => {
    const words = callWords({ gate: "device-command", device: "rog", program: "ls", how: "command", admin: true, cwd: "C:\\Users\\me", in: "windows" });
    expect(words.again).toBe(
        'Run it now with exactly the same call: the same tool, the same command and the same arguments, admin: true, cwd: "C:\\Users\\me" and in: "windows" included.',
    );
    expect(words.another).toBe("run a different command, or raise Windows' own prompt, to do the same thing");
});
