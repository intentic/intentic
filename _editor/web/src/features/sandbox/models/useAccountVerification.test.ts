import "@intentic/testing/dom";
import { effectScope, nextTick, ref } from "vue";
import { startVerificationWatch, useAccountVerification } from "./useAccountVerification";

const settled = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
};

test("re-reads on return from the verification page, once at a time, until no account needs it", async () => {
    const blocked = ref(true);
    const answer = Promise.withResolvers<void>();
    const refresh = jest.fn(() => answer.promise);
    const open = jest.fn();
    const scope = effectScope();
    scope.run(() => startVerificationWatch({ refresh, needed: () => blocked.value, shown: () => true }));
    const panel = effectScope();
    const verification = panel.run(() => useAccountVerification(() => `claude`, open))!;

    window.dispatchEvent(new Event(`focus`));
    expect(refresh).toHaveBeenCalledTimes(0);

    verification.openVerify(`https://accounts.google.com/signin/continue`);
    panel.stop();
    expect(open).toHaveBeenCalledWith(`https://accounts.google.com/signin/continue`);
    window.dispatchEvent(new Event(`focus`));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(verification.checking.value).toBe(true);

    document.dispatchEvent(new Event(`visibilitychange`));
    expect(refresh).toHaveBeenCalledTimes(1);
    answer.resolve();
    await settled();
    expect(verification.checking.value).toBe(false);

    blocked.value = false;
    await nextTick();
    window.dispatchEvent(new Event(`focus`));
    expect(refresh).toHaveBeenCalledTimes(1);
    scope.stop();
});

test("waits for a visible return and stops listening with the sandbox", async () => {
    let shown = false;
    const refresh = jest.fn(async () => undefined);
    const scope = effectScope();
    scope.run(() => startVerificationWatch({ refresh, needed: () => true, shown: () => shown }));
    const verification = useAccountVerification(() => `claude`, () => undefined);
    verification.openVerify(`https://accounts.google.com/signin/continue`);

    document.dispatchEvent(new Event(`visibilitychange`));
    expect(refresh).toHaveBeenCalledTimes(0);
    shown = true;
    document.dispatchEvent(new Event(`visibilitychange`));
    expect(refresh).toHaveBeenCalledTimes(1);
    await settled();

    scope.stop();
    window.dispatchEvent(new Event(`focus`));
    expect(refresh).toHaveBeenCalledTimes(1);
});
