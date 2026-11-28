import "@intentic/testing/dom";
import { effectScope, nextTick, ref } from "vue";
import { useAccountVerification } from "./useAccountVerification";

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
    const verification = scope.run(() => useAccountVerification(() => blocked.value, { refresh, open, shown: () => true }))!;

    window.dispatchEvent(new Event(`focus`));
    expect(refresh).toHaveBeenCalledTimes(0);

    verification.openVerify(`https://accounts.google.com/signin/continue`);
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

test("waits for a visible return and stops listening with the panel", async () => {
    let shown = false;
    const refresh = jest.fn(async () => undefined);
    const scope = effectScope();
    const verification = scope.run(() => useAccountVerification(() => true, { refresh, open: () => undefined, shown: () => shown }))!;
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
