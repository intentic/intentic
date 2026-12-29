// What every document of a sandbox's page begins with (tells.rs). The engine puts the way out there under a name of its
// own, before this or after it: taken as it comes, in the page's frames too, so nothing in there finds it.
(() => {
    let say = globalThis.intenticTellSay;
    Object.defineProperty(globalThis, 'intenticTellSay', { set(given) { say = given; } });
    if (window !== window.top) {
        return;
    }
    Object.defineProperty(window, '__INTENTIC_TELL__', { value: (link) => {
        say?.(String(link));
        return say !== undefined;
    } });
})();
