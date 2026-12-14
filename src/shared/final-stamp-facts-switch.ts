// The one switch for the fact chips a sub's work carries: commits, files changed,
// uncommitted, last test, reviewer (and merged / pushed). Hidden for now
// (2026-12-09, Joe: not used for a long time): the strip under a final-stamp
// question card's title row, and the chips under a sub's finish card and the
// "all finished" card in its main chat. Flip "shown" in the JSON file to bring
// them back. The daemon still reads the facts and a sub's `final_stamp` call
// works as before; only the drawing is off.
//
// An object, so the specs that cover the chips can turn it on.
// The import attribute keeps a Playwright spec that imports this module (Node's own loader) from refusing the JSON.
import config from "./final-stamp-facts-switch.json" with { type: "json" };

export const finalStampFactsSwitch = { shown: config.shown };
