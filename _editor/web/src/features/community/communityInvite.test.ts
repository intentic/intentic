import { dotShown, finishedAsks, type InviteFacts, type InviteRecord, markAnswered, markAsked, noteEngagement, noteShown } from "./communityInvite";

// When the editor asks somebody to join the community: never on the day they learn the loop, once on a later day, and
// never again once it has been seen and left, or answered either way.

const MONDAY_10AM = new Date(2026, 9, 12, 10).getTime();
const MONDAY_6PM = new Date(2026, 9, 12, 18).getTime();
const TUESDAY_9AM = new Date(2026, 9, 13, 9).getTime();
const HOUR = 3_600_000;

const landed: InviteFacts = { canShip: true, landed: true, established: false };
const NONE: InviteRecord = {};

it(`asks once on a later day than the first land, for that visit only`, () => {
    const engaged = noteEngagement(NONE, landed, MONDAY_10AM);
    expect(noteEngagement(engaged, landed, TUESDAY_9AM)).toBe(engaged);
    expect(dotShown(engaged, landed, MONDAY_6PM)).toBe(false);
    expect(dotShown(engaged, landed, TUESDAY_9AM)).toBe(true);

    const asked = markAsked(engaged, TUESDAY_9AM + 1000);
    expect(dotShown(asked, landed, TUESDAY_9AM + 2000)).toBe(false);
    expect(noteShown(asked, landed, TUESDAY_9AM + 2000, TUESDAY_9AM)).toBe(true);
    expect(noteShown(asked, landed, TUESDAY_9AM + HOUR, TUESDAY_9AM + HOUR)).toBe(false);
});

it(`asks a long-standing user without waiting a day, and nobody who only watches or has landed nothing`, () => {
    expect(dotShown(NONE, { canShip: true, landed: false, established: true }, MONDAY_10AM)).toBe(true);
    expect(noteEngagement(NONE, { ...landed, canShip: false }, MONDAY_10AM)).toBe(NONE);
    expect(noteEngagement(NONE, { ...landed, landed: false }, MONDAY_10AM)).toBe(NONE);
    expect(dotShown({ engagedAt: MONDAY_10AM }, { ...landed, canShip: false }, TUESDAY_9AM)).toBe(false);
});

it.each([`joined`, `declined`] as const)(`puts the ask away everywhere once %s, and keeps that first answer`, (answer) => {
    const answered = markAnswered({ engagedAt: MONDAY_10AM }, answer, TUESDAY_9AM);
    expect(dotShown(answered, landed, TUESDAY_9AM) || noteShown(answered, landed, TUESDAY_9AM, TUESDAY_9AM) || finishedAsks(answered)).toBe(false);
    expect(markAnswered(answered, `declined`, TUESDAY_9AM)).toBe(answered);
});
