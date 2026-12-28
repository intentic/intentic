import { readFileSync } from "node:fs";
import { createAppLink, EVENTS_ROUTE, FILES_SCOPE, slackAppManifest } from "./app-manifest.js";

// The Socket Mode app is written out in app-manifest.json, where people read it, and in the card's guide link; both are
// held equal to the code here, so a scope added to one cannot be forgotten in the others.
const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), `utf8`));

test(`app-manifest.json and the card's guide link are the Socket Mode app the code writes`, () => {
    const { capabilities } = json(`../intentic-extension.json`).contributes;
    expect(json(`../app-manifest.json`)).toEqual(slackAppManifest());
    expect(capabilities.find(({ id }: { id: string }) => id === `slack`).catalog.guide.url).toBe(createAppLink(slackAppManifest()));
});

test(`the app asks to read files, and the card lists every bot scope it asks for`, () => {
    const { bot } = slackAppManifest().oauth_config.scopes;
    expect(bot).toContain(FILES_SCOPE);
    const { capabilities } = json(`../intentic-extension.json`).contributes;
    const listed: string = capabilities.find(({ id }: { id: string }) => id === `slack`).catalog.guide.scopes;
    expect(listed.split(` · `)[0]).toBe(`Bot ${bot.map((scope) => `\`${scope}\``).join(`, `)}`);
});

test(`a hosted sandbox's app sends events and button presses to its wake URL, a declared route that wakes it, with Socket Mode off`, () => {
    const url = `https://sandbox.example/door/intentic.slack/events?wake=s3cret`;
    const socket = slackAppManifest();
    expect(slackAppManifest(url)).toEqual({
        ...socket,
        settings: {
            event_subscriptions: { request_url: url, bot_events: socket.settings.event_subscriptions.bot_events },
            interactivity: { is_enabled: true, request_url: url },
            socket_mode_enabled: false,
        },
    });
    expect(json(`../intentic-extension.json`).contributes.publicRoutes).toContainEqual(expect.objectContaining({ path: EVENTS_ROUTE, methods: [`POST`], wakes: true }));
});
