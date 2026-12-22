import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { childReportPrompt, peerMessagePrompt, unspokenPromptRow } from "@intentic/sandbox-contract/events/agent-words";
import { needWakePrompt } from "@intentic/sandbox-contract/events/need-wake";
import { asSandboxWords, sandboxFollowUpPrompt, sandboxTaskPrompt } from "@intentic/sandbox-contract/events/arrivals/sandbox-words";
import { noticeCode } from "@intentic/sandbox-contract/events/sandbox-notice";
import { RESUME_NOTES, type ResumeReason, resumeDisclosure, resumeNoticeRow, withResumeNote } from "@intentic/sandbox-contract/events/resume";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { timeUpPrompt, watchWakePrompt } from "@intentic/sandbox-contract/events/watch-wake";
import { contextTrimNotice, contextTrimWords } from "@intentic/sandbox-contract/schemas/context-trim";
import { foldTurn, userRow } from "@intentic/sandbox-contract/transcript-fold";
import { type TurnTime, turnTimeSentence } from "@intentic/sandbox-contract/time/turn-time";
import { accountMovedRow } from "@intentic/sandbox-contract/text/notice-rows";
import { setLocale } from "@intentic/ui/i18n";
import { harnessSubject, noticeFailure, noticeLine, refusalWords, timeSpentWords } from "./sandboxNotice";

// The sandbox writes its notices in English with a code beside them; the chat says them in the reader's language and
// words. The rows here come from the sandbox's own fold and prompt readers, never typed by hand, so a sentence the
// sandbox rewords fails the English case below instead of drifting apart from its translation.

const GIB = 1024 ** 3;
// The coded notices a turn folds to; a provider's own uncoded words have nothing to translate.
const turn = (events: readonly AgentEvent[], ending: `settled` | `stopped` = `settled`): TranscriptRow[] =>
    foldTurn([userRow(`go`, 0, [])], events, ending).filter((row) => row.role === `notice` && row.noticeCode !== undefined);
const conflicts = [
    { repo: `root`, paths: [{ path: `a.ts`, reason: `diverged` as const }], clean: 0 },
    { repo: `web`, paths: [{ path: `b.ts`, reason: `diverged` as const }, { path: `c.ts`, reason: `diverged` as const }], clean: 0 },
];
const refused: AgentEvent = { kind: `error`, code: `claude-token-refused`, message: `Token refused.`, autoResume: `scheduled` };
const BROKEN = `This conversation's copy of the workspace could not be set up, and setting it up again did not help. (namespace setup exited 1: bwrap: Invalid argument)`;

// Every notice the fold codes, as a live turn and a stored one both draw it.
const FOLDED: readonly TranscriptRow[] = [
    ...turn([{ kind: `worktree`, branch: `agent/x`, base: `abc1234`, sync: { commits: 1, blocked: [] } }]),
    ...turn([{ kind: `worktree`, branch: `agent/x`, base: `abc1234`, sync: { commits: 3, blocked: [`web`, `api`] } }]),
    // A catch-up between two tool calls (the shinobi-society audit, 2026-11-17), which the agent never waited for.
    ...turn([{ kind: `worktree`, branch: `agent/x`, base: `abc1234`, sync: { commits: 2, blocked: [], cause: `between-tools` } }]),
    ...turn([{ kind: `compact`, trigger: `auto` }], `stopped`),
    ...turn([{ kind: `landed`, landed: true }]),
    ...turn([{ kind: `landed`, landed: true, deps: { missing: 1, started: [`deps-1`], deferred: false } }]),
    ...turn([{ kind: `landed`, landed: true, deps: { missing: 3, started: [], deferred: true } }]),
    ...turn([{ kind: `landed`, landed: true, held: true }]),
    ...turn([{ kind: `landed`, landed: false, conflicts }]),
    ...turn([{ kind: `landed`, landed: true, into: `p1` }]),
    ...turn([{ kind: `landed`, landed: false, into: `p1`, conflicts }]),
    ...turn([{ kind: `error`, code: `provider-outage`, message: `Anthropic is down.`, autoResume: `scheduled`, retries: { made: 1, max: 6 } }]),
    ...turn([{ kind: `error`, message: `Timed out.`, autoResume: `available`, retries: { made: 3, max: 3 } }]),
    ...turn([{ kind: `error`, code: `provider-outage`, message: `Anthropic is down.`, autoResume: `available` }]),
    ...turn([refused]),
    ...turn([refused, { kind: `error`, message: `401.` }]),
    ...turn([{ kind: `error`, code: `claude-token-refused`, message: `Token refused.` }]),
    // A refusal at the door is the sandbox's own sentence (stream-agent's refusalFrame), so it is its own line.
    ...turn([{ kind: `error`, code: `context-window-too-small`, message: `This model accepts 16,384 tokens.`, own: true }]),
    ...turn([{ kind: `error`, code: `context-window-too-small`, message: `This model accepts 16,384 tokens.`, own: true, unattended: true }]),
    ...turn([{ kind: `error`, code: `context-window-too-small`, message: `This model accepts 16,384 tokens.`, own: true, held: { ran: false } }]),
    ...turn([{ kind: `error`, code: `agent-busy`, message: `This agent is already running a turn, wait for it to finish.`, own: true }]),
    // A broken copy of the workspace, refused at the door with the holder's own error after the sandbox's sentence.
    ...turn([{ kind: `error`, code: `workspace-broken`, message: BROKEN, own: true, held: { ran: false } }]),
    // The same door refusals, once the turn had already run a tool: stopped partway, nothing held.
    ...turn([
        { kind: `tool_call`, id: `t1`, name: `Edit`, category: `edit`, status: `completed` },
        { kind: `error`, code: `trial-exhausted`, message: `The free trial has ended. Connect your own plan to keep going.`, own: true },
    ]),
    ...turn([
        { kind: `tool_call`, id: `t1`, name: `Edit`, category: `edit`, status: `completed` },
        { kind: `error`, code: `sandbox-disk-low`, message: `The disk is full.`, own: true },
    ]),
    ...turn([{ kind: `prompt_cache`, readTokens: 305_000, writtenTokens: 2_000, kept: { forMs: 125 * 60_000, refreshes: 1 } }]),
    ...turn([{ kind: `prompt_cache`, readTokens: 0, writtenTokens: 310_000, kept: { forMs: 7 * 60_000, refreshes: 3 } }]),
    ...turn([{ kind: `context_trim`, window: 16_384, omitted: [`Working in this sandbox`, `Skills`], base: true }]),
    ...turn([{ kind: `context_trim`, window: 32_768, omitted: [], base: false }]),
    // A turn on a harness profile with a declared window.
    ...turn([{ kind: `context_trim`, window: 40_000, omitted: [`Working in this sandbox`], base: true, profile: `lean` }]),
    ...turn([{ kind: `install`, reach: `own-copy`, projects: [`video`] }]),
    ...turn([{ kind: `install`, reach: `own-copy`, projects: [] }]),
    ...turn([{ kind: `install`, reach: `main-tree`, projects: [``] }]),
    ...turn([{ kind: `install`, reach: `main-tree`, projects: [`a`, ``, `b`, `c`, `d`] }]),
    ...turn([{ kind: `handoff`, mode: `carry`, tokens: 431_000 }]),
    ...turn([{ kind: `handoff`, mode: `carry` }]),
    ...turn([{ kind: `handoff`, mode: `trim`, tokens: 112_000, from: 431_000, cleared: 180 }]),
    ...turn([{ kind: `handoff`, mode: `trim`, tokens: 112_000, cleared: 1 }]),
    ...turn([{ kind: `handoff`, mode: `trim`, cleared: 4 }]),
    ...turn([{ kind: `handoff`, mode: `trim`, fellBack: true }]),
    ...turn([{ kind: `handoff`, mode: `summary`, model: `claude-haiku-5-5`, from: 431_000 }]),
    ...turn([{ kind: `handoff`, mode: `summary` }]),
    ...turn([{ kind: `handoff`, mode: `summary`, fellBack: true }]),
    ...turn([{ kind: `handoff`, mode: `summary`, fellBack: true, reason: `All summary models refused` }]),
    // A home conversation's memory starting over, for each reason and each way the fresh session opened (handoff.ts).
    ...turn([{ kind: `fresh_start`, why: `budget`, from: 182_000, model: `claude-haiku-5-5`, summarized: true }]),
    ...turn([{ kind: `fresh_start`, why: `budget`, summarized: true }]),
    ...turn([{ kind: `fresh_start`, why: `cold`, from: 91_000, summarized: false }]),
    ...turn([{ kind: `fresh_start`, why: `cold`, model: `claude-haiku-5-5`, summarized: true }]),
    ...turn([{ kind: `fresh_start`, why: `asked`, summarized: true }]),
    ...turn([{ kind: `fresh_start`, why: `cleared`, summarized: false }]),
    // A turn that switched what it runs on since the one before it, each part that can change and both ways the session
    // can go (switched.ts).
    ...turn([{ kind: `switched`, segment: `provider`, provider: `codex`, model: `gpt-5-codex`, loop: `Codex`, fresh: true }]),
    ...turn([{ kind: `switched`, segment: `account`, provider: `claude`, account: `Work`, loop: `Claude Code`, fresh: true }]),
    ...turn([{ kind: `switched`, segment: `account`, provider: `codex`, loop: `Codex`, fresh: true }]),
    ...turn([{ kind: `switched`, segment: `loop`, provider: `kimi`, loop: `OpenCode`, fresh: true }]),
    ...turn([{ kind: `switched`, segment: `model`, provider: `claude`, model: `claude-sonnet-5`, loop: `Claude Code`, fresh: false }]),
    ...turn([{ kind: `switched`, segment: `model`, provider: `claude`, model: `claude-sonnet-5`, loop: `Claude Code`, fresh: true }]),
    // The conversation's copy of the workspace set up again before the turn went on, with nothing set aside, one layer, more.
    ...turn([{ kind: `workspace_repaired`, layers: 0 }]),
    ...turn([{ kind: `workspace_repaired`, layers: 1 }]),
    ...turn([{ kind: `workspace_repaired`, layers: 3 }]),
];

// The notice can name a profile alone. The streamed context_trim event requires a window.
const standardTrim = contextTrimNotice({ omitted: [], base: false, profile: `standard` });
const PROFILE_ONLY: TranscriptRow = { role: `notice`, text: contextTrimWords(standardTrim.params), noticeCode: noticeCode(standardTrim) };

// How the chat renders both harness notices.
const HARNESS_LINES = {
    lean:
        `Ran as Lean for the 40,000 window: short instructions, core tools only. No subagents or plan mode. Only the browsers and accounts its role names. ` +
        `Tools: files, the shell and questions; the rest through shell commands. Not sent: Working in this sandbox. Workspace rules kept.`,
    standard: `Ran as Standard: shorter instructions. No tool search: every tool is offered up front. Workspace rules kept.`,
} as const;

// Where a long turn's time went, as the daemon's turn-settlement.ts writes it at the turn's end.
const timeSpentRow = (time: Pick<TurnTime, `wallMs` | `parts`>): TranscriptRow => ({
    role: `notice`,
    text: turnTimeSentence(time),
    noticeCode: noticeCode({ code: `timeSpent`, params: { ...time.parts, wallMs: time.wallMs } }),
});
const LONG_TURN = { wallMs: 1_440_000, parts: { model: 1_040_000, delegated: 245_000, commands: 115_000, memory: 30_000, sandbox: 10_000 } };

// What the daemon writes outside the fold, each as it writes it.
const DAEMON: readonly TranscriptRow[] = [
    { role: `notice`, text: `Question dismissed.`, noticeCode: noticeCode({ code: `questionDismissed` }) },
    { role: `notice`, text: `Plan approved.`, noticeCode: noticeCode({ code: `planApproved` }) },
    { role: `notice`, text: `Kept planning.`, noticeCode: noticeCode({ code: `keptPlanning` }) },
    {
        role: `notice`,
        text: `Watching for the deploy to go green, checked every 5m.`,
        noticeCode: noticeCode({ code: `watching`, params: { note: `the deploy to go green`, every: `5m` } }),
    },
    {
        role: `notice`,
        text: `The sandbox restarted mid-turn; its background jobs ended. Continue picks it up.`,
        noticeCode: noticeCode({ code: `restartInterrupted` }),
    },
    {
        role: `notice`,
        text: `A Continue scheduled 41h 3m ago went out by itself.`,
        noticeCode: noticeCode({ code: `scheduledContinue`, params: { waited: `41h 3m` } }),
    },
    // A turn moved onto another account before it ran (turn-plan.ts), for each reason a move has.
    accountMovedRow({ why: `refused`, from: `Work`, to: `radarsu@gmail.com`, said: `Your organization has disabled Claude Code.` }),
    accountMovedRow({ why: `reach`, from: `Owner's`, to: `Team` }),
    accountMovedRow({ why: `cold`, from: `Work`, to: `Home` }),
    timeSpentRow(LONG_TURN),
    // A turn of an hour and more, every part under a twentieth but one, and one where nothing was measured apart.
    timeSpentRow({ wallMs: 3_900_000, parts: { model: 3_800_000, provider: 60_000, person: 40_000 } }),
    timeSpentRow({ wallMs: 75_000, parts: {} }),
];

// A re-run's row for every reason that has one, read off the prompt the re-run was sent with.
// SAFETY: RESUME_NOTES is a literal keyed by exactly the ResumeReason names (ResumeReason is its keyof).
const RESUMED: readonly TranscriptRow[] = (Object.keys(RESUME_NOTES) as ResumeReason[]).flatMap((reason) => {
    const disclosure = resumeDisclosure(withResumeNote(`ship it`, RESUME_NOTES[reason]));
    return disclosure?.kind === `notice` ? [resumeNoticeRow(disclosure)] : [];
});

// Rows whose facts are fields of their own: a watch, an answered need, another agent's words.
const UNSPOKEN: readonly TranscriptRow[] = [
    watchWakePrompt({ outcome: `met`, id: `w1`, note: `CI run 316`, elapsed: `43m`, command: `gh run view`, exitCode: 0, output: `ok` }),
    watchWakePrompt({ outcome: `timeout`, id: `w2`, note: `CI run 316`, elapsed: `2h`, command: `gh run view`, exitCode: 1, output: `` }),
    watchWakePrompt({ outcome: `broken`, id: `w3`, note: `CI run 316`, elapsed: `5m`, command: `gh run view`, exitCode: 127, output: `` }),
    watchWakePrompt({ outcome: `restart-expired`, id: `w4`, note: `CI run 316`, elapsed: `1h`, command: `gh run view`, exitCode: undefined, output: `` }),
    timeUpPrompt({ note: `Ask how it went`, elapsed: `20m`, assistant: true }),
    needWakePrompt({ outcome: `met`, id: `n1`, title: `Connect GitHub`, why: undefined, result: `Connected.`, use: [] }),
    needWakePrompt({ outcome: `declined`, id: `n2`, title: `Connect GitHub`, why: undefined, result: `Declined.`, use: [] }),
    peerMessagePrompt({ from: `sharp-shale-htw8`, title: `Bun migration`, message: `done` }),
    peerMessagePrompt({ from: `sharp-shale-htw8`, title: undefined, message: `done` }),
    childReportPrompt({ child: `sub-x7`, title: `Port the parser`, failed: false, report: `ported`, verification: undefined }),
    childReportPrompt({ child: `sub-x7`, title: undefined, failed: true, report: `broke`, verification: undefined }),
].flatMap((prompt) => unspokenPromptRow(prompt) ?? []);

// Another sandbox's words, which only a reader draws as a notice.
const CONTACT = { label: `research-desk`, address: `lab.example.com` };
const FROM_SANDBOX: readonly TranscriptRow[] = [sandboxTaskPrompt({ ...CONTACT, task: `Cut the film.`, hops: 0 }), sandboxFollowUpPrompt(CONTACT, `Carry on.`)].map(
    (text) => asSandboxWords({ role: `user`, text }),
);

describe(`a sandbox notice, as the chat says it`, () => {
    afterAll(async () => {
        await setLocale(`en`);
    });

    // The one promise English makes: the code changes nothing a developer reads of the sandbox's own words. A provider's
    // words are the one thing swapped, for the line of their kind, and kept behind the row's press (failureView.ts).
    it(`says in English, for a developer, exactly what the sandbox's own words say, a provider's swapped for their kind's line`, () => {
        const rows = [...FOLDED, PROFILE_ONLY, ...DAEMON, ...RESUMED, ...UNSPOKEN, ...FROM_SANDBOX];
        expect(rows.map((row) => noticeLine(row, `developer`))).toEqual(
            rows.map((row) => {
                const failure = noticeFailure(row);
                const said = failure?.said === undefined ? row.text : row.text.replace(failure.said, failure.line);
                // Another: a child's report names it by its title alone, without its id, and where it ran.
                const words = row.agentWords;
                // And the last: a turn's harness profile is the chat's own account of it (harnessLine), led by the one line
                // its row shows, where the sandbox's sentence is the window's with the profile's name in it.
                if (row.noticeCode?.code === `contextTrim` && row.noticeCode.params?.[`profile`] !== undefined) {
                    return row.noticeCode.params[`profile`] === `lean` ? HARNESS_LINES.lean : HARNESS_LINES.standard;
                }
                return words?.kind === `child` && words.title !== undefined ? said.replace(` (${words.from})`, ``) : said;
            }),
        );
        // Nothing slipped through uncoded: every row above is worded by the chat, none falls back to its text.
        expect(RESUMED).toHaveLength(15);
        expect(rows.filter((row) => row.noticeCode === undefined && row.watchWake === undefined && row.needWake === undefined && row.agentWords === undefined)).toEqual([]);
    });

    it(`says the land outcomes in a maker's words: accept and draft, never land and branch`, () => {
        const landing = FOLDED.filter((row) => row.noticeCode?.code === `landed` || row.noticeCode?.code === `landHeld` || row.noticeCode?.code === `landConflict`);
        expect(landing.map((row) => noticeLine(row, `maker`))).toEqual([
            `Accepted into your files.`,
            `Accepted into your files. Installing 1 changed dependency, then checks.`,
            `Accepted into your files. 3 changed dependencies queued to install.`,
            `Finished: the draft is ready to accept once you've looked.`,
            `3 files couldn't be accepted in root, web: see the assistant's changes.`,
        ]);
    });

    // A home's land is committed by itself as well, so the Changes panel the plain sentence points to holds none of it.
    it(`says a catch-up between two tool calls as one the agent never waited for, naming the base to a developer only`, () => {
        const between = FOLDED.find((row) => row.noticeCode?.code === `synced` && row.noticeCode.params?.[`cause`] === `between-tools`);
        expect(between === undefined ? undefined : noticeLine(between, `developer`)).toBe(
            `Rebased mid-turn onto 2 new commits, none of its files touched (base abc1234).`,
        );
        expect(between === undefined ? undefined : noticeLine(between, `maker`)).toBe(
            `The draft caught up with 2 newer changes mid-turn; its files untouched.`,
        );
    });

    it(`says a home's land was committed too, and keeps its dependency clause`, () => {
        const [plain, withDeps] = [
            ...turn([{ kind: `landed`, landed: true, land: `land-1` }]),
            ...turn([{ kind: `landed`, landed: true, land: `land-2`, deps: { missing: 1, started: [`deps-1`], deferred: false } }]),
        ];
        expect(noticeLine(plain!, `developer`, { home: true })).toBe(`Landed and committed.`);
        expect(noticeLine(plain!, `maker`, { home: true })).toBe(`Accepted into your files and saved as a version.`);
        expect(noticeLine(withDeps!, `developer`, { home: true })).toBe(`Landed and committed. Installing 1 changed dependency, then checks.`);
        // Only a home's land is named, so the row reads the same drawn anywhere, and as the sandbox's own sentence.
        expect(noticeLine(plain!, `developer`)).toBe(plain!.text);
        expect(plain!.text).toBe(`Landed and committed.`);
    });

    it(`says where a home's memory starts over in a maker's words: no token counts, no model names`, () => {
        const fresh = FOLDED.filter((row) => row.noticeCode?.code === `freshStart`);
        expect(fresh.map((row) => noticeLine(row, `maker`))).toEqual([
            `Memory full, so it started fresh, from a summary.`,
            `Memory full, so it started fresh, from a summary.`,
            `Quiet for a while, so it started fresh, from its latest messages.`,
            `Quiet for a while, so it started fresh, from a summary.`,
            `Started fresh, as you asked, from a summary.`,
            `History cleared: started fresh, from its latest messages.`,
        ]);
    });

    it(`says the sandbox's notices in Polish, with Polish plurals and the provider's own words kept as said`, async () => {
        await setLocale(`pl`);
        const line = (row: TranscriptRow | undefined): string | undefined => (row === undefined ? undefined : noticeLine(row, `developer`));
        const coded = (code: string): TranscriptRow | undefined => FOLDED.find((row) => row.noticeCode?.code === code);

        expect(line(coded(`landHeld`))).toBe(`Gotowe: do scalenia z przeglądu tego agenta.`);
        expect(line(coded(`landConflict`))).toBe(`Nie udało się scalić 3 plików w root, web: rozwiąż w przeglądzie agenta.`);
        expect(line(FOLDED.find((row) => row.noticeCode?.code === `synced` && row.noticeCode.params?.[`blocked`] !== undefined))).toBe(
            `Przeniesiono na Twoje ostatnie 3 commity, gdy ten agent czekał. Nie udało się przenieść gałęzi w web, api; scalenie może wymagać rozwiązania konfliktów.`,
        );
        expect(line(coded(`retrying`))).toBe(`Dostawca nie odpowiedział. Ponawia: próba 2 z 6.`);
        expect(line(FOLDED.find((row) => row.noticeCode?.code === `installing` && row.noticeCode.params?.[`more`] !== undefined))).toBe(
            `Instalacja pakietów w katalogu głównym przestrzeni roboczej, a/, b/ i jeszcze 2 w głównym drzewie.`,
        );
        expect(line(coded(`renewalWithdrawn`))).toBe(
            `Dostawca nie akceptuje już logowania tego konta. Odnowienie nie wznowiło tury: naciśnij Kontynuuj, żeby ją podjąć.`,
        );
        expect(line(coded(`undelivered`))).toBe(
            `This model accepts 16,384 tokens. Nie dostarczono: czeka, aż wyślesz ją ponownie.`,
        );
        const partway = FOLDED.filter((row) => row.noticeCode?.code === `stoppedPartway`).map(line);
        expect(partway).toEqual([
            `Darmowa wersja próbna się skończyła. Podłącz własny plan, żeby kontynuować.`,
            `The disk is full. Zatrzymano w połowie, zmiany zostały: wyślij wiadomość, żeby kontynuować.`,
        ]);
        // A failure the sandbox worded itself, and this build knows, is said in Polish whole; one nobody named, as such.
        expect(line(FOLDED.find((row) => row.noticeCode?.params?.[`error`] === `agent-busy`))).toBe(`Ten agent już wykonuje turę, poczekaj, aż skończy.`);
        expect(line(coded(`failed`))).toBe(`Agent zatrzymał się na błędzie, którego ta aplikacja nie rozpoznaje.`);
        expect(DAEMON.map(line).slice(0, 3)).toEqual([`Pytanie odrzucone.`, `Plan zatwierdzony.`, `Planowanie trwa dalej.`]);
        expect(line(RESUMED.find((row) => row.noticeCode?.params?.[`reason`] === `restart`))).toBe(
            `Sandbox znów działa; tura wróciła tam, gdzie przerwała. Jej zadania w tle się zakończyły.`,
        );
        expect(UNSPOKEN.slice(0, 1).map(line)).toEqual([`CI run 316 — obserwacja zadziałała po 43m.`]);
        expect(line(UNSPOKEN.at(-2))).toBe(`Podagent „Port the parser” skończył.`);
        expect(noticeLine(coded(`landed`)!, `maker`)).toBe(`Przyjęto do Twoich plików.`);
        expect(line(coded(`freshStart`))).toBe(
            `Pamięć pełna przy ~182k tokenów: nowa sesja, od streszczenia napisanego przez claude-haiku-5-5.`,
        );
        // A turn already running, as an older sandbox refused a message and as this one refuses a re-run.
        expect(refusalWords(`a turn is already running for this conversation`)).toBe(`W tej rozmowie trwa już tura.`);
        expect(refusalWords(`a turn is already running in that conversation`)).toBe(`W tej rozmowie trwa już tura.`);
        expect(refusalWords(`The free allowance is spent.`)).toBe(`The free allowance is spent.`);
        // A kept-warm pick-up and a thin send, with the figures as the sandbox wrote them and Polish's three plurals.
        expect(line(coded(`keptWarm`))).toBe(`Wznowiono na ciepło: 305k tokenów z pamięci podręcznej podtrzymywanej 2h 5m (1 odświeżenie).`);
        expect(line(coded(`keptCold`))).toBe(
            `Wznowiono na zimno po 7m podtrzymywania: 310k tokenów wysłano ponownie, prompt się zmienił.`,
        );
        expect(line(coded(`contextTrim`))).toBe(
            `Wysłano odchudzone dla okna 16k, bez: Working in this sandbox, Skills; skrócono podstawowy prompt; reguły przestrzeni roboczej zachowane.`,
        );
        await setLocale(`en`);
    });

    // Which harness a turn ran as: one line for its row (harnessSubject), and behind it how the profile differs from a full
    // turn, read off the contract's table, with the notes it was not sent; a base prompt the profile swaps anyway is not
    // said twice.
    it(`says which harness profile a turn ran on, in one line and the account behind it`, async () => {
        const profiled = [...FOLDED, PROFILE_ONLY].filter(
            (row) => row.noticeCode?.code === `contextTrim` && row.noticeCode.params?.[`profile`] !== undefined,
        );
        expect(profiled.map((row) => noticeLine(row, `developer`))).toEqual([HARNESS_LINES.lean, HARNESS_LINES.standard]);
        expect(profiled.map(harnessSubject)).toEqual([`Ran as Lean for the 40,000 window: short instructions, core tools only`, `Ran as Standard: shorter instructions`]);
        // A turn only its window thinned has no profile to name.
        expect(harnessSubject(FOLDED.find((row) => row.noticeCode?.code === `contextTrim`)!)).toBeUndefined();
        await setLocale(`pl`);
        expect(profiled.map(harnessSubject)).toEqual([
            `Działało jako Lekki dla okna 40,000: krótkie instrukcje, tylko podstawowe narzędzia`,
            `Działało jako Standardowy: krótsze instrukcje`,
        ]);
        expect(noticeLine(profiled[1]!, `developer`)).toBe(
            `Działało jako Standardowy: krótsze instrukcje. Bez wyszukiwania narzędzi: każde narzędzie jest dostępne od początku. Reguły przestrzeni roboczej zachowane.`,
        );
        await setLocale(`en`);
    });

    // What a turn switched to is said in the reader's language, naming the part that changed and whether the session went.
    it(`says a turn's switch in German, by the part that changed and whether the session went with it`, async () => {
        const switched = FOLDED.filter((row) => row.noticeCode?.code === `switched`);
        expect(switched.map((row) => row.text)).toEqual([
            `Switched to Codex: fresh session, conversation carried over.`,
            `Switched to the Work account: fresh session, conversation carried over.`,
            `Switched to another ChatGPT account: fresh session, conversation carried over.`,
            `Switched to running through OpenCode: fresh session, conversation carried over.`,
            `Switched to Claude Sonnet 5: same session, re-read once.`,
            `Switched to Claude Sonnet 5: fresh session, conversation carried over.`,
        ]);
        await setLocale(`de`);
        expect(switched.map((row) => noticeLine(row, `developer`))).toEqual([
            `Zu Codex gewechselt: neue Sitzung, Unterhaltung übernommen.`,
            `Zum Konto Work gewechselt: neue Sitzung, Unterhaltung übernommen.`,
            `Zu einem anderen ChatGPT-Konto gewechselt: neue Sitzung, Unterhaltung übernommen.`,
            `Zur Ausführung über OpenCode gewechselt: neue Sitzung, Unterhaltung übernommen.`,
            `Zu Claude Sonnet 5 gewechselt: gleiche Sitzung, einmal neu eingelesen.`,
            `Zu Claude Sonnet 5 gewechselt: neue Sitzung, Unterhaltung übernommen.`,
        ]);
        await setLocale(`en`);
    });

    // The sandbox's one repair of a copy that would not come up: said by what it set aside, in each language's plurals.
    it(`says a repaired copy of the workspace by the layers it set aside, in Polish with its three plurals`, async () => {
        const repaired = FOLDED.filter((row) => row.noticeCode?.code === `workspaceRepaired`);
        expect(repaired.map((row) => noticeLine(row, `developer`))).toEqual([
            `This conversation's workspace copy failed to start, so it was rebuilt.`,
            `Workspace copy rebuilt; 1 dependency layer set aside, reinstall if needed.`,
            `Workspace copy rebuilt; 3 dependency layers set aside, reinstall if needed.`,
        ]);
        await setLocale(`pl`);
        expect(repaired.map((row) => noticeLine(row, `developer`))).toEqual([
            `Kopia przestrzeni roboczej tej rozmowy nie ruszyła, więc ją odbudowano.`,
            `Kopię odbudowano; odłożono 1 warstwę zależności, zainstaluj ponownie w razie potrzeby.`,
            `Kopię odbudowano; odłożono 3 warstwy zależności, zainstaluj ponownie w razie potrzeby.`,
        ]);
        await setLocale(`en`);
    });

    // A broken copy's row leads with this build's line and keeps the sandbox's sentence and the holder's error as details.
    it(`says a broken copy of the workspace in this build's line, the holder's error behind the row's details`, () => {
        const broken = FOLDED.find((row) => row.noticeCode?.params?.[`error`] === `workspace-broken`)!;
        expect(noticeLine(broken, `developer`)).toBe(
            `The workspace copy can't be set up; sending again fails the same way. Nothing ran; the message above is kept to send again.`,
        );
        expect(noticeFailure(broken)?.said).toBe(BROKEN);
    });

    // An unattended memory hold is the one coded failure drawn on the generic line: its figures stay, its words translate.
    it(`says an unattended memory hold with the sandbox's figures, in the reader's words`, async () => {
        const [held] = turn([
            {
                kind: `error`,
                code: `sandbox-memory-low`,
                message: `Sandbox memory is low: 15.9 GiB of 16.0 GiB used.`,
                memory: { limitBytes: 16 * GIB, residentBytes: 15.9 * GIB, swapBytes: 0 },
                unattended: true,
            },
        ]);
        expect(noticeLine(held!, `developer`)).toBe(
            `Sandbox memory is low (15.9/16.0 GiB). Nothing ran; this run started on its own.`,
        );
        await setLocale(`pl`);
        expect(noticeLine(held!, `developer`)).toBe(
            `Pamięć sandboxa się kończy (15,9/16,0 GiB). Nic nie ruszyło; ten przebieg zaczął się sam.`,
        );
        await setLocale(`en`);
    });

    // A provider's words, short or six paragraphs, are never the row's line: the kind's line leads, the sandbox's clause
    // follows, and the words are the row's details (2026-10-06, 10-19: long raw text "fixed", then back on another path).
    it(`leads a provider's words with their kind's line, and keeps them whole as the row's details`, () => {
        const said = `API Error: 500 Internal server error. This is a server-side issue, usually temporary — try again in a moment. If it persists, check https://status.claude.com.`;
        const [retrying] = turn([{ kind: `error`, code: `provider-outage`, message: said, autoResume: `scheduled`, retries: { made: 1, max: 6 } }]);
        expect(noticeLine(retrying!, `developer`)).toBe(`The provider failed to answer. Retrying: attempt 2 of 6.`);
        expect(noticeFailure(retrying!)).toEqual({ line: `The provider failed to answer.`, said, ends: true });
        // A failure the sandbox worded itself is its own line, with nothing behind it to open.
        expect(noticeFailure(FOLDED.find((row) => row.noticeCode?.params?.[`error`] === `agent-busy`)!)?.said).toBeUndefined();
        // One nobody named says what its words say, and is unclassified, its words behind the press, only where they say
        // nothing (a describe of its own below).
        const [unnamed] = turn([{ kind: `error`, message: `fetch failed` }]);
        expect([noticeLine(unnamed!, `developer`), noticeFailure(unnamed!)?.said]).toEqual([`fetch failed`, undefined]);
        // Every other notice is not a failure at all.
        expect(noticeFailure(DAEMON[0]!)).toBeUndefined();
        expect(noticeFailure(UNSPOKEN[0]!)).toBeUndefined();
    });

    // Where a long turn's time went: its length, then each part of a twentieth or more, largest first, in the reader's words.
    it(`says where a long turn's time went in Polish and German, the parts by name and share`, async () => {
        const row = DAEMON.find((each) => each.noticeCode?.code === `timeSpent`)!;
        expect(row.text).toBe(`Took 24m: model 72%, waiting on subagents 17%, commands 8%`);
        await setLocale(`pl`);
        expect(noticeLine(row, `developer`)).toBe(`Trwało 24m: model 72%, czekanie na podagentów 17%, polecenia 8%`);
        await setLocale(`de`);
        expect(noticeLine(row, `developer`)).toBe(`Dauerte 24m: Modell 72 %, Warten auf Subagenten 17 %, Befehle 8 %`);
        // The receipt says the same sentence for a turn's runs added up.
        expect(timeSpentWords({ wallMs: 120_000, parts: { commands: 90_000, memory: 30_000 } })).toBe(`Dauerte 2m: Befehle 75 %, Warten auf Speicher 25 %`);
        await setLocale(`en`);
    });

    // A sandbox older than this app sends no code, and a newer one may send one this build has never heard of.
    it(`leaves a row with no code, or a code it does not know, to its own words`, () => {
        expect(noticeLine({ noticeCode: undefined }, `developer`)).toBeUndefined();
        expect(noticeLine({ noticeCode: { code: `somethingNew` } }, `developer`)).toBeUndefined();
        expect(noticeLine({ noticeCode: { code: `landConflict`, params: { files: `three`, repos: `root` } } }, `developer`)).toBeUndefined();
    });
});

// A FAILURE NOTHING CODED SAYS WHAT ITS WORDS SAY. A row stored before failures were coded, or one a runtime left uncoded
// (Cursor's "Connect your Cursor account again", a thrown "Claude Code returned an error result: …"), was drawn only as
// "The agent stopped on an error this app does not recognize." with what it said behind Details (2026-10-21): a spent
// allowance, a revoked sign-in and a safeguard flag among them, each recognised before.
describe(`a failure nothing coded`, () => {
    const UNRECOGNIZED = `The agent stopped on an error this app does not recognize.`;
    const lastRow = (events: readonly AgentEvent[]): TranscriptRow => foldTurn([userRow(`go`, 0, [])], events).at(-1)!;

    it(`says a row written before failures were coded by what it says, never as unrecognized`, () => {
        const said = (text: string): string | undefined => noticeLine({ text }, `developer`);
        expect(
            said(
                `Failed to authenticate. API Error: 403 You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends. To continue now, purchase extra usage or upgrade your plan: https://www.kimi.com/membership/subscription?tab=quota`,
            ),
        ).toBe(`You've reached your 5-hour usage limit.`);
        expect(
            said(`Claude Code returned an error result: Failed to authenticate: OAuth token revoked. Please log in again or contact your administrator.`),
        ).toBe(`Failed to authenticate: OAuth token revoked.`);
        expect(
            said(
                `API Error: Opus 5.5's safeguards flagged this session (https://www.anthropic.com/legal/aup). You may be seeing this for the first time.`,
            ),
        ).toBe(`The model's safeguards flagged this turn.`);
        // What it said whole is still a press away.
        expect(noticeFailure({ text: `Claude Code returned an error result: Failed to authenticate: OAuth token revoked. Please log in again.` })?.said).toBe(
            `Claude Code returned an error result: Failed to authenticate: OAuth token revoked. Please log in again.`,
        );
    });

    it(`draws the sandbox's own sentence a runtime left uncoded as the line, and only words that say nothing as unrecognized`, () => {
        expect(noticeLine(lastRow([{ kind: `error`, message: `Invalid API key. Connect your Cursor account again in Sandbox ▸ Agent.` }]), `developer`)).toContain(
            `Connect your Cursor account again`,
        );
        expect(noticeLine(lastRow([{ kind: `error`, message: `API Error: 500 {"type":"error"}` }]), `developer`)).toBe(UNRECOGNIZED);
    });
});

describe(`a warning the runtime went on past`, () => {
    const lastRow = (events: readonly AgentEvent[]): TranscriptRow => foldTurn([userRow(`go`, 0, [])], events).at(-1)!;

    // A warning the runtime went on past is said in its own words while the turn goes on (2026-10-21: "The agent finished
    // with a warning." over a turn still working, the warning itself behind Details).
    it(`says an advisory in its own words, never as the turn having finished`, () => {
        const said = `Codex moved this turn from gpt-5.5 to gpt-5.4 because it read as high-risk security work.`;
        const rows = foldTurn(
            [userRow(`go`, 0, [])],
            [
                { kind: `init`, model: `gpt-5.4` },
                { kind: `error`, code: `codex-advisory`, message: said },
                { kind: `delta`, text: `Working on it…` },
            ],
        );
        const advisory = rows.find((row) => row.role === `notice` && row.noticeCode !== undefined)!;
        expect([noticeLine(advisory, `developer`), noticeFailure(advisory)?.ends]).toEqual([said, false]);
        const muse = `Muse Code's approval stage could not be answered: the approval socket closed.`;
        expect(noticeLine(lastRow([{ kind: `error`, code: `codex-advisory`, message: muse }]), `developer`)).toBe(muse);
    });
});
