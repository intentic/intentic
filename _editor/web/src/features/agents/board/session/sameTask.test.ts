import { fleetAgent } from "../../../../testing/fleetAgent";
import { sameTaskModels } from "./sameTask";

it(`names the model of the cards that share a title on different models, and of no other`, () => {
    const cards = [
        fleetAgent(`a`, { title: `Fix the login test`, model: `opus` }),
        fleetAgent(`b`, { title: `Fix the login test`, model: `gpt` }),
        fleetAgent(`c`, { title: `Fix the login test`, model: `gpt` }),
        // One title on one model: nothing its model would tell apart.
        fleetAgent(`d`, { title: `Update the docs`, model: `opus` }),
        fleetAgent(`e`, { title: `Update the docs`, model: `opus` }),
        fleetAgent(`f`, { title: `Rename the route`, model: `opus` }),
        // One that does not say what it runs on, a private chat's.
        fleetAgent(`g`, { title: `Rename the route`, model: undefined }),
    ];
    expect([...sameTaskModels(cards, ({ model }) => model)]).toEqual([
        [`a`, `opus`],
        [`b`, `gpt`],
        [`c`, `gpt`],
    ]);
});
