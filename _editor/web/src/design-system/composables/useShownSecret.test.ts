import "@intentic/testing/dom";
import { effectScope, ref } from "vue";
import { useShownSecret } from "@intentic/ui";

// A page says that a secret can be read for exactly as long as one can: what keeps the screen's last minutes keeps nothing
// while it does, and would keep nothing ever again if a field that is gone went on saying it.

const says = (): boolean => document.documentElement.hasAttribute(`data-shows-secret`);

it(`is said while any secret is shown, and no longer than what shows it is there`, () => {
    const [one, other] = [ref(false), ref(true)];
    const first = effectScope();
    first.run(() => useShownSecret(() => one.value));
    expect(says()).toBe(false);

    const second = effectScope();
    second.run(() => useShownSecret(() => other.value));
    expect(says()).toBe(true);

    one.value = true;
    other.value = false;
    expect(says()).toBe(true);
    one.value = false;
    expect(says()).toBe(false);

    one.value = true;
    first.stop();
    second.stop();
    expect(says()).toBe(false);
});
