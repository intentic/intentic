// Shared motion: choice.ts follows the OS's reduce-motion switch and owns lessMotion(), which script animations check before starting.
// loops.ts answers whether less motion was asked for and whether the screen is a touch one; fold/reveal/flash handle layout, row arrival and target feedback.
// swipe.ts resolves gestures; spring.ts carries release velocity into compositor easing without per-frame script.
// rest.ts holds every endless loop still while nobody watches the window, since one running loop redraws every frame.
// stage.ts changes one view for the next (<Stage>, which every page, section and tab stands on), and arrival.ts says when the next is whole.
// turn.ts carries one thing across a change (a panel into its edge, a card into its page) as a view transition; plate.ts has a list's pick glide to the next one.
// ../styles/motion.css owns duration/curve tokens, CSS recipes and the data-motion="reduced" transition switch.

export { lessMotion, REDUCE_MOTION_QUERY, useMotion } from "./choice.js";
export { useReducedMotion, useTouchMotion } from "./loops.js";
export { IDLE_MS, installMotionRest, LOOP_ATTRIBUTE, REST_ATTRIBUTE, SWEEP_MS, UNWATCHED_MS } from "./rest.js";
export { canAnimate, FOLD_EASE, FOLD_MS, FOLD_PICTURE, FOLDS_TO, foldingBy, layoutTop, slideFrom, stopSlide, trayFold, useFoldFlip } from "./fold.js";
export { FLASH_MS, flashElement } from "./flash.js";
export {
    ARRIVE,
    FLING,
    SETTLE,
    type Spring,
    springAt,
    springPoints,
    springReaches,
    springSettles,
    type SpringTiming,
    springTiming,
    travelsPerSecond,
} from "./spring.js";
export { type Axis, AXIS_SLOP_PX, commits, lockAxis, type Release, rubberBand, tick, velocityTracker, type VelocityTracker } from "./swipe.js";
export {
    DISMISS_MS,
    DISMISS_STEP_MS,
    dismissRows,
    REVEAL_MS,
    REVEAL_RISE_PX,
    REVEAL_ROWS,
    REVEAL_STEP_MS,
    revealRows,
    type RowRevealOptions,
    rowsUnder,
    settleDismissed,
    useRowReveal,
} from "./reveal.js";
export { usePlateGlide } from "./plate.js";
export { type Seen, useSeen } from "./scene.js";
export { isStaged, withoutStage } from "./stage.js";
export { LEAVES, leaveLook, LEFT } from "./still.js";
export { type Box, type Boxes, canTurn, type Cut, endTurn, isOpening, isTurning, type Move, type Parts, turn, TURN_AFTER, TURN_AS, TURN_LIVE, TURN_PANEL, turnDone, type TurnOptions, turnPressed } from "./turn.js";
