// Pure adaptive-difficulty rules (no database access, unit tested).
const WINDOW = 10;      // rolling window of recent answers
const MIN_ANSWERS = 5;  // never move a level on fewer answers than this
const LEVEL_NAMES = ['Beginner', 'Intermediate', 'Advanced', 'Expert'];
const LEVEL_MIX = {
  1: { easy: 1 },
  2: { easy: 0.5, medium: 0.5 },
  3: { medium: 0.5, hard: 0.5 },
  4: { hard: 0.5, advanced: 0.5 },
};

/** state = { level, window }; answers = booleans, oldest first. */
function updateLevel(state, answers) {
  let level = state.level || 1;
  let window = [...(state.window || [])];
  for (const ok of answers) {
    window.push(!!ok);
    window = window.slice(-WINDOW);
    if (window.length < MIN_ANSWERS) continue;
    const acc = window.filter(Boolean).length / window.length;
    // evaluate only on a full window, or at the end of this batch
    if (window.length < WINDOW) continue;
    if (acc >= 0.8 && level < 4) { level++; window = []; }
    else if (acc < 0.5 && level > 1) { level--; window = []; }
  }
  if (window.length >= MIN_ANSWERS && window.length < WINDOW) {
    const acc = window.filter(Boolean).length / window.length;
    if (acc >= 0.8 && level < 4) { level++; window = []; }
    else if (acc < 0.5 && level > 1) { level--; window = []; }
  }
  return { level, window };
}

const shuffle = (a, rnd = Math.random) => {
  const x = [...a];
  for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; }
  return x;
};

/** Pick `count` questions favouring the level's mix; tops up from the nearest difficulties if short. */
function pickForLevel(pool, level, count, rnd = Math.random) {
  const order = ['easy', 'medium', 'hard', 'advanced'];
  const by = Object.fromEntries(order.map(d => [d, shuffle(pool.filter(q => q.difficulty === d), rnd)]));
  const mix = LEVEL_MIX[level] || LEVEL_MIX[1];
  const picked = [];
  for (const [d, share] of Object.entries(mix)) picked.push(...by[d].splice(0, Math.min(Math.round(count * share), count - picked.length)));
  const wanted = Object.keys(mix);
  const distance = d => Math.min(...wanted.map(w => Math.abs(order.indexOf(w) - order.indexOf(d))));
  const rest = [...order].sort((a, b) => distance(a) - distance(b)).flatMap(d => by[d]);
  picked.push(...rest.slice(0, count - picked.length));
  return picked;
}

module.exports = { updateLevel, pickForLevel, shuffle, LEVEL_NAMES, LEVEL_MIX, WINDOW, MIN_ANSWERS };
