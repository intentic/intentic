import "@intentic/testing/dom";
import { nextTick } from "vue";
import { mounting } from "../../testing/mounting";
import AwayMinutes from "./AwayMinutes.vue";

const mount = mounting();

// How long nobody is at the editor before the owner counts as away: a number is taken to the nearest the sandbox accepts,
// and a cleared or unchanged box says nothing and shows the kept one.
it.each<[string, number | undefined, string]>([
    [`90`, 90, `90`],
    [`12.4`, 12, `12`],
    [`1`, 5, `5`],
    [`99999`, 1440, `1440`],
    [``, undefined, `30`],
    [`30`, undefined, `30`],
])(`takes %j as %p minutes`, async (typed, said, shown) => {
    const onChange = jest.fn();
    const box = mount(AwayMinutes, { minutes: 30, onChange }).querySelector(`input`)!;
    box.value = typed;
    box.dispatchEvent(new Event(`change`));
    await nextTick();
    expect(onChange.mock.calls).toEqual(said === undefined ? [] : [[said]]);
    expect(box.value).toBe(shown);
});
