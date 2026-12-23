export { describeRef, pressKeyOnPage, readPageText, type RefDescription, scrollPage } from "./describing.js";
export {
    dropStaged,
    type FileInputFound,
    findFileInput,
    pinFileInput,
    mediaOfRef,
    type MediaTarget,
    putFile,
    readStaged,
    receiveFileSlice,
    type Slice,
    type Staged,
    stageMedia,
} from "./media.js";
export { type ActionResult, clickRef, collectPage, type DriverSnapshot, selectRef, type SelectResult } from "./page-actions.js";
export { type FocusedField, pinFocusedField, typeSecretInto } from "./secret.js";
export { checkField, focusField, type FocusedForFill, pressEnterInField, typeRich, typeValue } from "./typing.js";
