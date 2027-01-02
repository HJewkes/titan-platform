import { tour, type BeatSpec } from "./voice-flow-fixtures.test-helpers.js";

// Synthetic garden lines: 16 words each, every one opening on its own three words, so no hallmark fires on them.
const OPENERS = ["Rain", "Soil", "Seeds", "Roots", "Weeds", "Mulch", "Compost", "Sunlight", "Frost", "Worms"];
export const FILLER = OPENERS.map((opener) => `${opener} in the garden change slowly over a season, and a patient grower learns to read them well.`);

export const NAMING = ["That little whistle is called the vent note.", "That metal plate is called the base.", "That narrow gap is called the spout."];

/** A script/v1 tour of these beats, its thesis refs pointed at the first three. */
export const tourOf = (specs: BeatSpec[]) => tour(specs, { thesis_refs: specs.slice(0, 3).map(([id]) => id) });
