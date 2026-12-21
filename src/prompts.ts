// Order matters: the server sends an index (PROMPT_COUNT = 8 and TEAM_PROMPTS in server/index.js).
// Every prompt is a scored round: play, a 3-2-1 countdown, a freeze, then both scores (src/rounds.ts).
export const PROMPTS = [
  'Wave hello 👋',
  'High-five across the line ✋',
  'Copy my pose',
  'Dance-off 🕺',
  'Make a heart with your arms',
  'Strike a superhero pose',
  'Be each other\'s mirror',
  'Reach for the sky 🙌',
];
/** Rounds the two players score together (one team score) instead of against each other. */
export const TEAM_PROMPTS = new Set([1, 2, 6]);
