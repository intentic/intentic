import "@intentic/testing/dom";
import { SANDBOX_SELF_ACCESS } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";

const track = jest.fn();
jest.doMock(`../../../app/analytics`, () => ({ track, replaySessionId: () => undefined, noteTurnCompleted: jest.fn() }));

const { failSignIn, holdModelsView, landSignIn } = await import("../run/signInOutcome");

test(`a chat sign-in refreshes the member's access even after Models closes`, () => {
    const leave = holdModelsView();
    leave();
    const key = SANDBOX_SELF_ACCESS.of();
    queryClient.setQueryData(key, {});
    landSignIn(`claude`);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    queryClient.removeQueries({ queryKey: key });
});

// What a sign-in's page said stays out: it can name the account.
test(`reports how a sign-in ended by provider and kind alone`, () => {
    track.mockClear();
    failSignIn(`devin`, `ada@example.com was refused`, `refused`);
    landSignIn(`devin`, { who: `ada@example.com` });
    const told = { provider: `devin`, way: `sign-in` };
    expect(track.mock.calls).toEqual([
        [`model_connect_failed`, { ...told, reason: `refused` }],
        [`model_connected`, told],
    ]);
});
