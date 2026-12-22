import type { IcEvent, Requirement, RequirementState } from "@intentic/sandbox-run/ic-events";
import {
    EXIT_NEEDS_CONSENT,
    EXIT_NEEDS_RESTART,
    claimExpired,
    expectedStop,
    parseCommandFailure,
    readMarker,
} from "./desktop";

// What a real failed Windows install (no WSL2, no Docker, no docker-users, no running engine) said it needed.
const asked = (id: string, action: string, over: Partial<Requirement> = {}): IcEvent => ({
    event: `requirement`,
    id,
    action,
    title: `Title of ${id}`,
    problem: `what is wrong`,
    remedy: `what fixes it`,
    detail: null,
    admin: false,
    ours: true,
    ...over,
});
const going = (id: string, state: string, over: Partial<RequirementState> = {}): IcEvent => ({ event: `requirementState`, id, state, detail: null, ...over });

describe(`what a run says this computer needs`, () => {
    it(`is a requirement, keyed by its id, its long form only where it has one`, () => {
        const requirement = { id: `wsl-features`, action: `fixElevated` as const, title: `Title of wsl-features`, problem: `what is wrong`, remedy: `what fixes it` };
        // `"detail":null` means no long form; it must not render as the string "null".
        expect(readMarker(asked(`wsl-features`, `fixElevated`))).toEqual({ kind: `requirement`, requirement });
        expect(readMarker(asked(`wsl-features`, `fixElevated`, { detail: `1. Restart` }))).toEqual({
            kind: `requirement`,
            requirement: { ...requirement, detail: `1. Restart` },
        });
        // One an older script named by id alone.
        expect(readMarker(asked(`x`, ``, { title: `` }))).toMatchObject({ requirement: { title: `x`, action: `user` } });
    });

    it(`is nothing it cannot key or draw, and no other event`, () => {
        for (const event of [undefined, asked(``, `fix`), going(``, `running`), going(`x`, `sideways`), { event: `step`, phase: `preflight`, said: `` } as const]) {
            expect(readMarker(event)).toBeUndefined();
        }
    });
});

describe(`how one requirement is going`, () => {
    it(`reads a row's state, the measurement under it, the bar to fill and whether the wait is on the person`, () => {
        const row = (id: string, state: string, over?: Partial<RequirementState>) => {
            const marker = readMarker(going(id, state, over));
            return marker?.kind === `state` ? marker.state : undefined;
        };
        expect(row(`docker-desktop`, `running`, { detail: `212 of 598 MB`, percent: 35 })).toEqual({
            id: `docker-desktop`,
            state: `running`,
            detail: `212 of 598 MB`,
            percent: 35,
        });
        expect(row(`wsl-features`, `done`)).toEqual({ id: `wsl-features`, state: `done` });
        expect(row(`docker-desktop`, `running`, { needs: `you` })?.needsYou).toBe(true);
        // Anything else in those fields is ignored rather than drawn: a bar past its end, a needs nobody defined.
        expect(row(`x`, `running`, { percent: 140, needs: `them` })).toEqual({ id: `x`, state: `running`, percent: 100 });
    });
});

describe(`which non-zero exits are failures`, () => {
    // Every Windows install's first pass exits non-zero by design (it reports what it would change and stops, with no
    // way to ask the user yet); treating that as a crash misreads the design.
    it(`treats the two designed stops as stops and everything else as a failure`, () => {
        expect(expectedStop(EXIT_NEEDS_CONSENT)).toBe(true);
        expect(expectedStop(EXIT_NEEDS_RESTART)).toBe(true);
        expect(expectedStop(1)).toBe(false);
        expect(expectedStop(0)).toBe(false);
        // A process that was killed rather than exiting reports no code at all.
        expect(expectedStop(null)).toBe(false);
    });

    it(`keeps the codes as they are, because a shim passes them through unread`, () => {
        // connect.ps1 does `exit $LASTEXITCODE`; codes are ic's (prepare/mod.rs), released separately.
        expect([EXIT_NEEDS_CONSENT, EXIT_NEEDS_RESTART]).toEqual([3, 4]);
    });
});

describe(`a child command reporting terminal failure`, () => {
    const reported = `Command failed, intentic-launch.exe did not answer within 10000ms. Details: C:\\Users\\radar\\.intentic\\machine\\machine.log`;

    it(`reads the reason from the reported Windows failure`, () => {
        expect(parseCommandFailure({ kind: `line`, run: `setup`, stream: `stderr`, text: reported })).toBe(
            `intentic-launch.exe did not answer within 10000ms. Details: C:\\Users\\radar\\.intentic\\machine\\machine.log`,
        );
    });

    it(`does not turn warnings, stdout, or an exit event into early failures`, () => {
        expect(parseCommandFailure({ kind: `line`, run: `setup`, stream: `stderr`, text: `enrolling: retrying (1/5)` })).toBeUndefined();
        expect(parseCommandFailure({ kind: `line`, run: `setup`, stream: `stdout`, text: reported })).toBeUndefined();
        expect(parseCommandFailure({ kind: `exit`, run: `setup`, code: 1, ok: false })).toBeUndefined();
    });
});

describe(`a claim the platform refused`, () => {
    // ic's own words for a 404 at the claim (its platform.rs), as `error:` prints them when piped.
    const refused = `error: the setup code is invalid or expired — refresh the platform's setup page and copy a fresh command.`;

    it(`is told from every other failure by ic's own sentence`, () => {
        expect(claimExpired([`intentic: [claiming-code] redeeming the setup code...`, refused])).toBe(true);
        expect(claimExpired([`error: could not reach the platform at https://api.intentic.dev to redeem the setup code.`])).toBe(false);
        // Another machine holding the code is a refusal no fresh code would change.
        expect(claimExpired([`error: this setup code was already used on another machine`])).toBe(false);
        expect(claimExpired([])).toBe(false);
    });
});
