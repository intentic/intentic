import { resetSandboxScope, sandboxRef, sandboxScopeGuard } from "@intentic/extension-api";

/* The extensions' state scope (extension-api/src/scope.ts), tested from here because the SDK ships no test harness of its own. */

// Every registration is permanent by design (a module registers once, at import), so the suite shares one
// registry and simply resets between cases.
beforeEach(() => {
    resetSandboxScope();
});

it(`every ref goes back to a fresh initial value when the scope closes`, () => {
    const documents = sandboxRef(() => new Map<string, string>());
    const badge = sandboxRef(() => 0);
    const first = documents.value;
    first.set(`acp-bridge`, `the ACP bridge`);
    badge.value = 21;

    resetSandboxScope();

    expect(documents.value).not.toBe(first);
    expect(documents.value.size).toBe(0);
    expect(badge.value).toBe(0);
});

it(`hands the outgoing value to its disposer: the door for state that owns something the GC will not take`, () => {
    const revoked: string[] = [];
    const previews = sandboxRef<Record<string, string>>(
        () => ({}),
        (previous) => revoked.push(...Object.values(previous)),
    );
    previews.value = { "a.png": `blob:one`, "b.png": `blob:two` };

    resetSandboxScope();

    expect(revoked).toEqual([`blob:one`, `blob:two`]);
    expect(previews.value).toEqual({});
});

it(`a guard answers true only while the scope it was taken in is open, however often it closes after`, () => {
    const current = sandboxScopeGuard();
    expect(current()).toBe(true);
    resetSandboxScope();
    expect(current()).toBe(false);
    resetSandboxScope();
    expect(current()).toBe(false);
});
