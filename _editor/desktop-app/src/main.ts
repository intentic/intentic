import { installUi } from "@intentic/ui";
import { startI18n } from "@intentic/ui/i18n";
import { createApp, h } from "vue";
import { readAsk } from "./ask/ask";
import AskCard from "./ask/AskCard.vue";
import { isCapture } from "./capture/capture";
import CaptureWindow from "./capture/CaptureWindow.vue";
import { registerDesktopCatalog } from "./i18n";
import LinkCard from "./link/LinkCard.vue";
import { readLink } from "./link/link";
import { asksAboutNewScreen } from "./newScreen/newScreen";
import NewScreen from "./newScreen/NewScreen.vue";
import FilePicker from "./picker/FilePicker.vue";
import { readPick } from "./picker/picker";
import QuitCard from "./quit/QuitCard.vue";
import { asksAboutRecording } from "./recording/recording";
import RecordingAsks from "./recording/RecordingAsks.vue";
import { readScreenNumber } from "./screenNumber/screenNumber";
import ScreenNumber from "./screenNumber/ScreenNumber.vue";
import "./styles.css";
import PinQuestion from "./systemSettings/PinQuestion.vue";
import SystemSettings from "./systemSettings/SystemSettings.vue";
import { asksForPin, isSystemSettings } from "./systemSettings/systemSettings";

// The app's own bundle (index.html) draws five cards: the quit card, every question a close or a quit asks
// (windows/quit_card.rs); on Intentic OS what the browser would be given of the computer (windows/ask_card.rs), the file
// picker, when the app hands this window a pick (windows/picker_card.rs), and System settings (windows/system_settings.rs),
// which also asks the first person at the screen for its PIN; and on Intentic OS's screen the link card's strip, over a web
// page a link opened there (windows/link_card.rs). It also draws what the Print Screen key does there (shell/capture.rs), and
// asks whether a screen just plugged in has a picture (shell/new_screen.rs) and whether a sandbox may have the microphone or
// the camera (shell/recording.rs), and says each screen's number on it (shell/identify.rs).
// Everything else the app shows is the editor, on this computer's folders (local/main.ts, the local face) or on the
// hosted workspace; This device, where the launcher's card used to be, is a page of the former.

// The reader's language, before a single component renders in the wrong one; `installUi` below installs `$t` itself.
// The shell's own words are registered first, so `startI18n` has them to fetch a language for.
await registerDesktopCatalog();
await startI18n();

// A card its window neither shades nor leaves room round is edged with a line instead (windows/close.rs
// `card_edge_script`, styles.css).
document.documentElement.toggleAttribute(`data-card-edge`, window.__INTENTIC_CARD_EDGE__ === true);

const asks = readAsk();
const pick = readPick();
const link = readLink();
const screenNumber = readScreenNumber();
const app = isCapture()
    ? createApp(CaptureWindow)
    : isSystemSettings()
      ? createApp(asksForPin() ? PinQuestion : SystemSettings)
      : asks !== undefined
        ? createApp({ render: () => h(AskCard, { asks }) })
        : pick !== undefined
          ? createApp({ render: () => h(FilePicker, { card: pick, framed: true }) })
          : link !== undefined
            ? createApp({ render: () => h(LinkCard, { initial: link }) })
            : screenNumber !== undefined
              ? createApp({ render: () => h(ScreenNumber, { number: screenNumber }) })
              : createApp(asksAboutNewScreen() ? NewScreen : asksAboutRecording() ? RecordingAsks : QuitCard);
app.config.errorHandler = (error, _instance, info) => {
    console.error(`[vue] ${info}:`, error);
};
installUi(app);
app.mount(`#app`);
