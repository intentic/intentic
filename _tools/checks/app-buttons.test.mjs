// Pins what app-buttons takes for the same button on both sides: the word, the tier, and the amber.
import assert from "node:assert/strict";
import { test } from "node:test";
import { appButtons, rules, webButtons } from "./app-buttons.mjs";
import { findSites } from "./lib/file-rules.mjs";

const [rule] = rules;
const APP = "_editor/android-app/app/src/main/kotlin/dev/intentic/app/board/AgentCard.kt";
const WEB = "_editor/web/src/Card.vue";
const treeOf = (files) => ({ paths: () => Object.keys(files), read: (path) => files[path], load: () => {} });
const found = (kotlin, template) => {
    const tree = treeOf({ [APP]: kotlin, [WEB]: `<template>${template}</template>`, "_editor/android-app/strings.keys": "# Words.\nchat.queue.sendNow\nui.action.dismiss\n" });
    return findSites(rule, APP, kotlin, tree).sites.map(({ line, why }) => `${line} ${why}`);
};
const sendNow = (look) => `val send = ui.button(context.getString(R.string.chat_queue_send_now), ${look}) { acts.send(Ui.Tier.ACCENT) }`;

test("a tier the web gives no button of that word is found, and any one it does give is right", () => {
    const quiet = "<Button tier=\"quiet\">{{ t(`chat.queue.sendNow`) }}</Button>";
    assert.deepEqual(found(sendNow("Ui.Tier.BORING"), quiet), [`1 chat.queue.sendNow is boring here and quiet in ${WEB}`]);
    assert.deepEqual(found(sendNow("Ui.Tier.QUIET"), quiet), []);
    assert.deepEqual(found(sendNow("Ui.Tier.BORING"), quiet + "<Button :tier=\"one ? `accent` : `boring`\" :label=\"t(`chat.queue.sendNow`)\" />"), []);
});

test("amber is part of the look", () => {
    const amber = "<Button tier=\"accent\" tone=\"warning\">{{ t(`chat.queue.sendNow`) }}</Button>";
    assert.equal(found(sendNow("Ui.Tier.ACCENT"), amber).length, 1);
    assert.deepEqual(found(sendNow("Ui.Tier.ACCENT, warns = true"), amber), []);
});

test("a word on no web button, a look worked out in script and a label worked out in Kotlin are not judged", () => {
    assert.deepEqual(found(sendNow("Ui.Tier.BORING"), "<span>{{ t(`chat.queue.sendNow`) }}</span><Button v-bind=\"look\">{{ t(`chat.queue.sendNow`) }}</Button>"), []);
    assert.deepEqual(appButtons("ui.button(label, Ui.Tier.BORING) {}\nui.button(context.getString(R.string.a_b), tier) {}"), []);
});

test("a reason above it excuses a button, and one that excuses nothing is found", () => {
    const quiet = "<Button tier=\"quiet\">{{ t(`chat.queue.sendNow`) }}</Button>";
    const why = "// allow(app-buttons): the one step of its sheet\n";
    assert.deepEqual(found(why + sendNow("Ui.Tier.BORING"), quiet), []);
    assert.deepEqual(findSites(rule, APP, why, treeOf({})).idle, [1]);
});

test("the kit's words are read under ui., a decision button and a text button by the tier they draw", () => {
    assert.deepEqual(webButtons("_editor/ui/src/Bar.vue", "<template><Button tier=\"quiet\" :label=\"t(`action.dismiss`)\" /></template>"), [{ key: "ui.action.dismiss", look: "quiet" }]);
    assert.deepEqual(
        webButtons(WEB, "<template><ChatDecisionButton tone=\"secondary\">{{ t(`a.b`) }}</ChatDecisionButton><button :class=\"ui.textButton()\">{{ t(`a.c`) }}</button></template>"),
        [
            { key: "a.b", look: "boring" },
            { key: "a.c", look: "quiet" },
        ],
    );
});

test("a changed template asks about the app's files with a button of its words, and no other", () => {
    const other = APP.replace("AgentCard", "Other");
    const tree = treeOf({ [WEB]: "<template><Button tier=\"quiet\">{{ t(`chat.queue.sendNow`) }}</Button></template>", [APP]: sendNow("Ui.Tier.QUIET"), [other]: "ui.button(context.getString(R.string.ui_action_dismiss), Ui.Tier.QUIET) {}" });
    assert.deepEqual(rule.brings(WEB, tree), [APP]);
});
