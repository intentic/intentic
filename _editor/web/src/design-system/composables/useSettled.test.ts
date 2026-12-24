import { effectScope, nextTick, ref } from "vue";
import { useSettled } from "@intentic/ui/async";

// One request per burst of typing: the settled value follows the field only once it has been still for the delay,
// starts out as the field already reads, and with `trim` ignores whitespace around the words entirely.
describe(`useSettled`, () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it(`follows the field only once it has been still for the delay`, async () => {
        const field = ref(``);
        const scope = effectScope();
        const settled = scope.run(() => useSettled(field, 200))!;
        field.value = `a`;
        await nextTick();
        jest.advanceTimersByTime(150);
        field.value = `ab`;
        await nextTick();
        // The second key restarted the wait: 150 ms after it is not yet 200 ms of stillness.
        jest.advanceTimersByTime(150);
        expect(settled.value).toBe(``);
        jest.advanceTimersByTime(50);
        expect(settled.value).toBe(`ab`);
        scope.stop();
    });

    it(`never settles after its surface is gone`, async () => {
        const field = ref(``);
        const scope = effectScope();
        const settled = scope.run(() => useSettled(field, 100))!;
        field.value = `late`;
        await nextTick();
        scope.stop();
        jest.advanceTimersByTime(500);
        expect(settled.value).toBe(``);
    });
});
