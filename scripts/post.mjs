// The Dam Chan Fam League bot. GitHub runs this every hour; it only writes when something is due.
//
// Schedule (Eastern time):
//   Wednesday 7am  -> Weekly Recap (~1000 words) of last week's games, Canes PK (last week's heartbreak),
//                     Charmander's Pick, Psyduck's Blessing and the match-history write-ups for the new week.
//   Wednesday 7am after the final week -> Season Recap + Champion post (~1000 words each), then everything
//                     pauses until the next season's league is in season on Sleeper.
// Every post is kept in posts.json forever (the site only shows the newest 10 on the Live tab), and the
// bot reads that archive as "league lore" so new writing can call back to earlier seasons and storylines.
// Pictures: Weekly Recaps and Champion posts get an AI picture made with OpenAI's image model, using the
// managers' photos in the photos/ folder (photos/dambro.jpg, photos/mom.jpg ...). Needs the OPENAI_API_KEY secret;
// without it (or without photos) the posts still go up, just without a picture.
// Needs the ANTHROPIC_API_KEY secret. Run it by hand with "force" ticked to post whatever is due right now.
import fs from 'node:fs';

const START_LEAGUE = '1397094931515863040';
const COMMISH = '868007722128429056'; // Dambro's Sleeper user id, used to find next year's renewed league
const FILE = 'posts.json';
const WHO = { dambrochris04: 'Dambro', handamchan: 'Hannah', jdambro89: 'Mom', depressedasian: 'Martin', itsbethe: 'Beth', hiandiorio: 'Hailey' };
// Team names to use when a manager hasn't named their team on Sleeper
const TEAMNAME = { handamchan: 'Team HanDamChan', itsbethe: 'Team itsbethe' };
// Fun facts about each manager, for callbacks and jokes in posts (keep it light and kind)
const NOTES = {
  Martin: 'married to Hannah; Chicago Bears fan; Pokémon fan; Carolina Hurricanes fan',
  Hannah: 'married to Martin; Dambro\'s sister; Josh Allen and Buffalo Bills fan; Carolina Hurricanes fan',
  Mom: 'first name Julianne, but always call her Mom; Dambro and Hannah\'s mom; massive Carolina Hurricanes fan; Chicago Bears fan; knows nothing about football (be kind about it, and explain things for her)',
  Dambro: 'the commissioner who built this site; married to Hailey; New Orleans Saints fan and Los Angeles Rams fan; Hannah\'s brother; Mom is his mom',
  Hailey: 'married to Dambro; Los Angeles Rams fan who typically drafts all Rams players; Carolina Hurricanes fan',
  Beth: 'Hannah\'s friend; huge Carolina Hurricanes fan; knows nothing about football (be kind about it, and explain things for her)',
};
const KEY = (process.env.ANTHROPIC_API_KEY || '').trim();
const FORCE = process.env.FORCE === 'true';
const OPENAI = (process.env.OPENAI_API_KEY || '').trim();
const IMAGE_MODEL = (process.env.IMAGE_MODEL || 'gpt-image-2.5-sunburst').trim();
if (!KEY) { console.error('Missing ANTHROPIC_API_KEY secret'); process.exit(1); }

const get = async (u) => {
  const r = await fetch('https://api.sleeper.app/v1/' + u);
  if (!r.ok) throw new Error('Sleeper ' + u + ' ' + r.status);
  return r.json();
};
const posts = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : [];
const startLen = JSON.stringify(posts);
const save = () => { if (JSON.stringify(posts) !== startLen) fs.writeFileSync(FILE, JSON.stringify(posts, null, 2) + '\n'); };

// ---- Eastern time ----
const now = new Date();
const etParts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(now).map((p) => [p.type, p.value]));
const etDay = etParts.weekday, etHour = +etParts.hour;
const wednesdayDue = FORCE || (etDay === 'Wed' && etHour >= 7);
const nowText = now.toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'full', timeStyle: 'short' });
console.log(`Run at ${nowText} ET${FORCE ? ' (forced)' : ''}`);

// ---- One-time fix: this league's title game is Week 16, not Week 17 ----
if (!fs.existsSync('.fix-week16')) {
  for (const p of posts) if (String(p.season || '2026') === '2026' && p.body) { p.body = p.body.replace(/\bWeek 17\b/g, 'Week 16').replace(/\bweek 17\b/g, 'week 16'); if (p.title) p.title = p.title.replace(/\bWeek 17\b/g, 'Week 16'); }
  fs.writeFileSync('.fix-week16', 'done\n');
}

// ---- Find the league: follow Sleeper's yearly renewal once the new one is in season ----
const state = await get('state/nfl');
let lid = START_LEAGUE, league = await get('league/' + lid);
for (let i = 0; i < 10; i++) {
  if (!(+state.season > +league.season)) break;
  const mine = await get(`user/${COMMISH}/leagues/nfl/${state.season}`).catch(() => []);
  const next = (mine || []).find((l) => l.previous_league_id === lid);
  if (!next || !['in_season', 'post_season', 'complete'].includes(next.status)) break;
  lid = next.league_id; league = await get('league/' + lid);
}
const active = ['in_season', 'post_season', 'complete'].includes(league.status);
if (!active) { console.log('League not in season yet, nothing to do.'); keepAlive(); save(); process.exit(0); }

const st = league.settings || {};
const [users, rosters, bracket, losers] = await Promise.all([
  get('league/' + lid + '/users'), get('league/' + lid + '/rosters'),
  get('league/' + lid + '/winners_bracket').catch(() => []), get('league/' + lid + '/losers_bracket').catch(() => []),
]);
const start = +st.playoff_week_start || 15;
const pTeams = +st.playoff_teams || 4;
const rounds = Math.ceil(Math.log2(Math.max(pTeams, 2)));
const roundType = +st.playoff_round_type || 0; // 0: 1 week a round, 1: 2-week final, 2: 2 weeks a round
const finalWeek = start - 1 + (roundType === 2 ? rounds * 2 : rounds + (roundType === 1 ? 1 : 0));

const byUser = Object.fromEntries(users.map((u) => [u.user_id, u]));
const team = {}, owner = {};
for (const r of rosters) {
  const u = byUser[r.owner_id] || {};
  const dn = u.display_name || '';
  owner[r.roster_id] = WHO[dn.toLowerCase()] || dn || 'Team ' + r.roster_id;
  team[r.roster_id] = ((u.metadata && u.metadata.team_name) || '').trim() || TEAMNAME[dn.toLowerCase()] || 'Team ' + owner[r.roster_id];
}
const ids = Object.keys(team).map(Number);

// ---- Which week just finished, and which week is up next ----
const weeks = [];
const dw = Math.min(Math.max(+state.display_week || +state.week || 1, 1), finalWeek + 1);
for (let w = 1; w <= Math.min(dw, finalWeek); w++) weeks[w] = await get('league/' + lid + '/matchups/' + w).catch(() => []);
const hasPoints = (w) => (weeks[w] || []).some((x) => +x.points > 0);
let completed, upcoming;
if (dw > finalWeek || (state.season_type === 'post' && league.season === state.season) || +state.season > +league.season) { completed = finalWeek; upcoming = finalWeek + 1; }
else if (etDay === 'Wed' || etDay === 'Tue' || !hasPoints(dw)) { completed = hasPoints(dw) && etDay !== 'Thu' ? dw : dw - 1; upcoming = completed + 1; }
else { completed = dw - 1; upcoming = dw; }
completed = Math.max(0, Math.min(completed, finalWeek));
if (upcoming <= finalWeek && !weeks[upcoming]) weeks[upcoming] = await get('league/' + lid + '/matchups/' + upcoming).catch(() => []);
const champGame = bracket.find((m) => m.p === 1);
const seasonOver = !!(champGame && champGame.w) || completed >= finalWeek;
console.log(`Season ${league.season}: completed week ${completed}, next week ${upcoming}, final week ${finalWeek}${seasonOver ? ', season over' : ''}`);

const pairs = (w) => {
  const g = {};
  for (const x of weeks[w] || []) if (x.matchup_id) (g[x.matchup_id] ||= []).push(x);
  return Object.values(g).filter((p) => p.length === 2);
};
const line = (p) => `${team[p[0].roster_id]} ${(+p[0].points || 0).toFixed(2)} vs ${team[p[1].roster_id]} ${(+p[1].points || 0).toFixed(2)}`;
const same = (a, b, c, d) => [a, b].sort().join() === [c, d].sort().join();

// Regular season standings from the scores
const T = Object.fromEntries(ids.map((i) => [i, { id: i, w: 0, l: 0, t: 0, pf: 0, pa: 0, res: [] }]));
for (let w = 1; w <= Math.min(completed, start - 1); w++) for (const [a, b] of pairs(w)) {
  const pa = +a.points || 0, pb = +b.points || 0; if (!pa && !pb) continue;
  T[a.roster_id].pf += pa; T[b.roster_id].pf += pb; T[a.roster_id].pa += pb; T[b.roster_id].pa += pa;
  const r = pa > pb ? ['W', 'L'] : pa < pb ? ['L', 'W'] : ['T', 'T'];
  [[a.roster_id, r[0]], [b.roster_id, r[1]]].forEach(([x, o]) => { T[x].res.push(o); o === 'W' ? T[x].w++ : o === 'L' ? T[x].l++ : T[x].t++; });
}
const table = Object.values(T).sort((a, b) => b.w - a.w || b.pf - a.pf);
const rec = (t) => `${t.w}-${t.l}${t.t ? '-' + t.t : ''}`;
let best = null;
for (let w = 1; w <= completed; w++) for (const x of weeks[w] || []) if (+x.points > 0 && (!best || +x.points > best.p)) best = { p: +x.points, id: x.roster_id, w };

const facts = [
  `League: ${league.name}, season ${league.season}, ${ids.length} teams. Regular season is weeks 1-${start - 1}. Playoffs: top ${pTeams} teams, weeks ${start}-${finalWeek}; the championship game is week ${finalWeek}.`,
  `Last finished week: ${completed}. Next week: ${upcoming <= finalWeek ? upcoming : 'none (season over)'}.`,
  'Managers (team = person): ' + ids.map((id) => `${team[id]} = ${owner[id]}`).join('; '),
  'About the managers (use for an occasional fun callback when it fits; never force it, never repeat the same one every post): ' + Object.entries(NOTES).map(([n, t]) => `${n}: ${t}`).join('. '),
  'Regular season standings (rank. team (manager) record, points for, points against, results oldest to newest):',
  ...table.map((t, i) => `${i + 1}. ${team[t.id]} (${owner[t.id]}) ${rec(t)}, ${t.pf.toFixed(1)} PF, ${t.pa.toFixed(1)} PA, ${t.res.join('')}`),
  completed ? `Week ${completed} results: ` + pairs(completed).map(line).join('; ') : '',
  best ? `Season-high single week: ${team[best.id]} with ${best.p.toFixed(2)} in week ${best.w}.` : '',
  bracket.length ? 'Playoff bracket: ' + JSON.stringify(bracket.map((m) => ({ round: m.r, t1: team[m.t1] || null, t2: team[m.t2] || null, winner: team[m.w] || null, place_game: m.p || null }))) : '',
  losers.length ? 'Consolation bracket: ' + JSON.stringify(losers.map((m) => ({ round: m.r, t1: team[m.t1] || null, t2: team[m.t2] || null, winner: team[m.w] || null }))) : '',
].filter(Boolean).join('\n') + lore();

// League lore: everything the site has ever posted, newest first, trimmed to fit. Season Recaps and Champion
// posts are always included in full summary so past seasons are never forgotten.
function lore() {
  const label = { recap: 'Weekly Recap', season: 'Season Recap', champion: 'Champion post', pick: "Charmander's Pick", blessing: "Psyduck's Blessing", pk: 'Canes PK', synopsis: 'Match history' };
  const sorted = posts.slice().sort((a, b) => new Date(b.date) - new Date(a.date));
  const big = sorted.filter((x) => x.kind === 'season' || x.kind === 'champion');
  const rest = sorted.filter((x) => x.kind !== 'season' && x.kind !== 'champion').slice(0, 60);
  const fmt = (x, n) => `- ${String(x.season || '')} ${x.week ? 'week ' + x.week + ' ' : ''}${label[x.kind] || 'Live post'}: "${x.title}" ${String(x.body).replace(/\s+/g, ' ').slice(0, n)}`;
  if (!big.length && !rest.length) return '';
  return '\n\nLEAGUE LORE (earlier posts on the site, newest first). Use it for callbacks, running jokes and storylines, but never repeat it word for word, and trust the league data above over the lore if they ever disagree:\n'
    + big.map((x) => fmt(x, 900)).join('\n') + (big.length ? '\n' : '') + rest.map((x) => fmt(x, 220)).join('\n');
}

const system = `You write for a family fantasy football league website. The family loves Pokémon-style monster-battle fun and are huge Carolina Hurricanes fans, so light hockey comparisons and playful battle language are welcome (never use Pokémon character or brand names, except Charmander and Psyduck when the feature calls for them). Most of them don't know football well: explain any football term in plain words. Keep it friendly, playful, family-safe, and never mean. Only use facts from the data you are given; never invent scores, players, injuries or people. Use team names, and mention the people who run them by name too (for example "Dambro's CeeDeez Nuts" or "Mom's team, Dafuck"); the manager called Mom is literally the family's mom, so call her Mom.`;

// ---- Claude ----
async function ask(msg, { model = 'claude-sonnet-5-5', max = 1500 } = {}) {
  let last = '';
  for (let tryNo = 1; tryNo <= 3; tryNo++) {
    const content = tryNo === 1 ? msg : msg + '\n\nIMPORTANT: reply with ONLY the JSON object, starting with { and ending with }. No other text.';
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: max, system, messages: [{ role: 'user', content }] }),
    });
    if (!r.ok) { console.error('Claude API error', r.status, await r.text()); process.exit(1); }
    const o = await r.json();
    last = (o.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
    const s = last.indexOf('{'), e = last.lastIndexOf('}');
    if (s >= 0 && e > s) { try { const j = JSON.parse(last.slice(s, e + 1)); if (j && j.title && j.body) return j; } catch (err) { /* retry */ } }
    console.log(`Attempt ${tryNo}: reply was not usable JSON (stop: ${o.stop_reason}). Reply was:\n${last.slice(0, 600) || '(empty)'}`);
  }
  throw new Error('Claude did not return usable JSON after 3 tries');
}
const LONG = { model: 'claude-opus-5-5', max: 5000 };
const add = (kind, extra, j) => { posts.push({ id: Date.now() + posts.length, date: new Date().toISOString(), kind, season: league.season, ...extra, title: String(j.title).trim(), body: String(j.body).trim() }); save(); };
const has = (kind, f = () => true) => posts.some((x) => x.kind === kind && String(x.season) === String(league.season) && f(x));
const safely = async (label, fn) => { try { await fn(); } catch (e) { console.log(`Skipping ${label}:`, e.message); } };

// ---- Player names (only loaded when needed) ----
let PLAYERS = null;
async function players() { if (!PLAYERS) PLAYERS = await get('players/nfl').catch(() => ({})); return PLAYERS; }
const pname = (P, id) => { const x = P[id]; if (!x) return /^[A-Z]{2,3}$/.test(id) ? id + ' defense' : 'Unknown player'; return (x.full_name || `${x.first_name || ''} ${x.last_name || ''}`.trim()) + (x.position ? ` (${x.position}${x.team ? ', ' + x.team : ''})` : ''); };
async function topStarters(x, n = 2) {
  const P = await players();
  return (x.starters || []).map((id, i) => ({ id, p: +((x.starters_points || [])[i] ?? (x.players_points || {})[id] ?? 0) }))
    .filter((s) => s.id && s.id !== '0').sort((a, b) => b.p - a.p).slice(0, n).map((s) => `${pname(P, s.id)} ${s.p.toFixed(1)}`).join(', ');
}
const gameLabel = (w, a, b) => {
  if (w < start) return 'regular season game';
  const m = bracket.find((m) => same(m.t1, m.t2, a, b));
  if (m) return m.p === 1 ? 'championship game' : m.p === 3 ? '3rd place game' : m.p ? `${m.p}th place game` : 'playoff semifinal';
  return 'consolation game';
};

// =====================================================================
// WEDNESDAY 7AM
// =====================================================================
if (wednesdayDue && completed >= 1 && !seasonOver) {
  // Weekly Recap of the week that just finished
  if (!has('recap', (x) => +x.week === completed)) await safely('weekly recap', async () => {
    const games = [];
    for (const q of pairs(completed)) {
      const [a, b] = q, pa = +a.points || 0, pb = +b.points || 0;
      games.push(`${gameLabel(completed, a.roster_id, b.roster_id)}: ${team[a.roster_id]} (${owner[a.roster_id]}) ${pa.toFixed(2)} vs ${team[b.roster_id]} (${owner[b.roster_id]}) ${pb.toFixed(2)}; winner ${pa > pb ? team[a.roster_id] : pb > pa ? team[b.roster_id] : 'tie'} by ${Math.abs(pa - pb).toFixed(2)}. Top scorers: ${team[a.roster_id]}: ${await topStarters(a)}; ${team[b.roster_id]}: ${await topStarters(b)}.`);
    }
    const sc = (weeks[completed] || []).map((x) => ({ id: x.roster_id, p: +x.points || 0 })).sort((x, y) => y.p - x.p);
    const pk = posts.find((x) => x.kind === 'pick' && String(x.season) === String(league.season) && +x.week === completed);
    const bl = posts.find((x) => x.kind === 'blessing' && String(x.season) === String(league.season) && +x.week === completed);
    const res = (id) => { const g = pairs(completed).find((q) => q[0].roster_id === id || q[1].roster_id === id); if (!g) return 'no game'; const me = g.find((x) => x.roster_id === id), op = g.find((x) => x.roster_id !== id); return +me.points > +op.points ? 'won' : 'lost'; };
    const j = await ask(`Write this week's Weekly Recap for week ${completed}: a recap of EVERY game from that week, about 1000 words (900-1100). Give each game its own short section with a bold-free plain heading line (just the two team names), covering the final score, who carried each team, and what it means. Open with a short intro and end with a short look ahead. Write in warm, lively sports-column style for a family audience that doesn't know football well. Separate paragraphs and sections with blank lines. No markdown symbols (#, *, -).

Week ${completed} games:
${games.join('\n')}

Week ${completed} scores from highest to lowest: ${sc.map((s) => `${team[s.id]} ${s.p.toFixed(2)}`).join(', ')}.
${pk ? `Charmander's Pick for week ${completed} was ${team[pk.pick]} (${res(+pk.pick) === 'won' ? 'correct' : 'wrong'}).` : ''}
${bl ? `Psyduck blessed ${team[bl.team]} in week ${completed}, and they ${res(+bl.team)}.` : ''}

Full league data:
${facts}

Reply with only JSON: {"title": "headline under 60 characters", "body": "the recap"}`, LONG);
    add('recap', { week: completed }, j);
    console.log('Weekly Recap written for week', completed);
  });

  // Canes PK: the highest score that still lost
  if (!has('pk', (x) => +x.week === completed)) await safely('Canes PK', async () => {
    const games = pairs(completed).filter((q) => +q[0].points !== +q[1].points && (+q[0].points || +q[1].points));
    if (!games.length) return;
    const hb = games.map((q) => (+q[0].points < +q[1].points ? { lo: q[0], hi: q[1] } : { lo: q[1], hi: q[0] })).sort((x, y) => +y.lo.points - +x.lo.points)[0];
    const L = hb.lo.roster_id, W = hb.hi.roster_id, ls = +hb.lo.points, ws = +hb.hi.points;
    const all = (weeks[completed] || []).map((x) => +x.points || 0).sort((x, y) => y - x);
    const beat = ids.filter((id) => id !== L && id !== W).filter((id) => { const x = (weeks[completed] || []).find((y) => y.roster_id === id); return x && ls > +x.points; }).length;
    const j = await ask(`Write this week's "Canes PK" post (PK = penalty kill in hockey). It looks back at the biggest heartbreak from week ${completed}: the team that scored the most points and still lost. About 200 words (180-220), 3-4 short paragraphs separated by blank lines. Sympathetic and funny, with a hockey comparison or two, and end with encouragement for the team that lost. Only state consequences (like missing the playoffs) if the data clearly supports them.

Week ${completed} heartbreak: ${team[L]} (${owner[L]}) scored ${ls.toFixed(2)} and lost to ${team[W]} (${owner[W]}) who scored ${ws.toFixed(2)}. Margin ${(ws - ls).toFixed(2)}. It was score number ${all.indexOf(ls) + 1} of ${all.length} that week and would have beaten ${beat} of the other teams.
${best && best.id === W && best.w === completed ? `${team[W]}'s score was the highest single week of the season.` : ''}
${completed === start - 1 ? 'That was the last week of the regular season, so it decided playoff spots.' : completed >= start ? 'This was a playoff week.' : ''}

Full league data:
${facts}

Reply with only JSON: {"title": "short headline under 50 characters", "body": "the post"}`);
    add('pk', { week: completed, team: L, opp: W, score: ls, oppScore: ws }, j);
    console.log('Canes PK written for week', completed);
  });
}

if (wednesdayDue && upcoming <= finalWeek && !seasonOver && pairs(upcoming).length) {
  const games = pairs(upcoming);
  const avg = (id) => { const t = T[id]; const g = t.w + t.l + t.t; return g ? t.pf / g : 0; };
  const open = bracket.filter((m) => m.t1 && m.t2 && !m.w);
  const isBracket = (g) => open.some((m) => same(m.t1, m.t2, g[0].roster_id, g[1].roster_id));
  const h2hThisSeason = (a, b) => { const out = []; for (let w = 1; w <= completed; w++) for (const q of pairs(w)) if (same(q[0].roster_id, q[1].roster_id, a, b) && (+q[0].points || +q[1].points)) out.push('week ' + w + ': ' + line(q)); return out; };

  // Charmander's Pick: the most evenly matched game (a playoff game if there is one)
  if (!has('pick', (x) => +x.week === upcoming)) await safely("Charmander's Pick", async () => {
    let pool = games.filter((g) => isBracket(g) && open.find((m) => same(m.t1, m.t2, g[0].roster_id, g[1].roster_id) && (m.p === 1 || !m.p)));
    if (!pool.length) pool = games.filter(isBracket);
    if (!pool.length) pool = games;
    const g = pool.slice().sort((x, y) => Math.abs(avg(x[0].roster_id) - avg(x[1].roster_id)) - Math.abs(avg(y[0].roster_id) - avg(y[1].roster_id)))[0];
    const a = g[0].roster_id, b = g[1].roster_id, label = gameLabel(upcoming, a, b);
    const j0 = await ask(`Write this week's "Charmander's Pick": Charmander (a fiery little monster who loves football and hockey) picks the winner of the featured game. About 100 words (90-110), 2 short paragraphs separated by a blank line, written about Charmander in the third person. Give simple reasons a beginner understands, name the pick clearly, and keep it fun and kind to both sides.

Featured game (week ${upcoming}, ${label}): ${team[a]} (${owner[a]}) vs ${team[b]} (${owner[b]}).
${team[a]}: average ${avg(a).toFixed(1)} a week, results ${T[a].res.join('')}. ${team[b]}: average ${avg(b).toFixed(1)} a week, results ${T[b].res.join('')}.
Head to head this season: ${h2hThisSeason(a, b).join('; ') || 'they have not played yet'}.

Full league data:
${facts}

Reply with only JSON: {"pick": roster_id of the team Charmander picks (${a} or ${b}), "title": "short headline under 50 characters", "body": "the pick write-up"}`);
    const pick = [a, b].includes(+j0.pick) ? +j0.pick : a;
    const nice = label.replace(/\b\w/g, (c) => c.toUpperCase()).replace('Regular Season Game', 'Game of the week');
    add('pick', { week: upcoming, label: nice, a, b, pick }, j0);
    console.log("Charmander's Pick:", team[pick]);
  });

  // Psyduck's Blessing: a random team that isn't in Charmander's game (and wasn't blessed last week)
  const thisPick = posts.find((x) => x.kind === 'pick' && String(x.season) === String(league.season) && +x.week === upcoming);
  if (thisPick && !has('blessing', (x) => +x.week === upcoming)) await safely("Psyduck's Blessing", async () => {
    const lastB = posts.filter((x) => x.kind === 'blessing').sort((x, y) => new Date(y.date) - new Date(x.date))[0];
    let pool = ids.filter((id) => id !== +thisPick.a && id !== +thisPick.b);
    if (pool.length > 1 && lastB) pool = pool.filter((id) => id !== +lastB.team);
    if (!pool.length) pool = ids.filter((id) => id !== +thisPick.pick);
    const id = pool[Math.floor(Math.random() * pool.length)];
    const g = games.find((q) => q[0].roster_id === id || q[1].roster_id === id);
    const opp = g ? (g[0].roster_id === id ? g[1].roster_id : g[0].roster_id) : null;
    let hi = null; for (let w = 1; w <= completed; w++) for (const x of weeks[w] || []) if (x.roster_id === id && (!hi || +x.points > hi.p)) hi = { p: +x.points, w };
    const j = await ask(`Write this week's "Psyduck's Blessing": Psyduck, a puzzled duck whose psychic powers only kick in when its headache gets really bad, chooses one team and sends them silly supernatural blessings for this week. About 200 words (180-220), 3-5 short paragraphs separated by blank lines, about Psyduck in the third person. Mix real facts about the team's season with funny, magical blessings. Warm and family-friendly. Don't mention Charmander.

Blessed team: ${team[id]} (${owner[id]}). Regular season record ${rec(T[id])}, ${T[id].pf.toFixed(1)} points, results ${T[id].res.join('')}.
${hi ? `Best week: ${hi.p.toFixed(2)} in week ${hi.w}.` : ''}
${opp ? `This week (week ${upcoming}, ${gameLabel(upcoming, id, opp)}) they play ${team[opp]} (${owner[opp]}). Head to head this season: ${h2hThisSeason(id, opp).join('; ') || 'none yet'}.` : 'They have no game this week.'}

Full league data:
${facts}

Reply with only JSON: {"title": "short headline under 50 characters", "body": "the blessing post"}`);
    add('blessing', { week: upcoming, team: id }, j);
    console.log("Psyduck's Blessing:", team[id]);
  });

  // Match history for each of the new week's games (every meeting ever, across past seasons)
  const todo = games.filter((q) => !has('synopsis', (x) => +x.week === upcoming && same(x.a, x.b, q[0].roster_id, q[1].roster_id)));
  if (todo.length) await safely('match history', async () => {
    const ownerOf = Object.fromEntries(rosters.map((r) => [r.roster_id, r.owner_id]));
    const all = [];
    for (let w = 1; w <= completed; w++) for (const q of pairs(w)) all.push({ season: league.season, w, a: ownerOf[q[0].roster_id], b: ownerOf[q[1].roster_id], pa: +q[0].points || 0, pb: +q[1].points || 0, ta: team[q[0].roster_id], tb: team[q[1].roster_id] });
    let prev = league.previous_league_id, guard = 0;
    while (prev && prev !== '0' && guard++ < 15) {
      try {
        const [PL, PR, PU] = await Promise.all([get('league/' + prev), get('league/' + prev + '/rosters'), get('league/' + prev + '/users')]);
        const own = Object.fromEntries(PR.map((r) => [r.roster_id, r.owner_id]));
        const tn = Object.fromEntries(PR.map((r) => { const u = PU.find((x) => x.user_id === r.owner_id) || {}; return [r.roster_id, ((u.metadata && u.metadata.team_name) || '').trim() || TEAMNAME[(u.display_name || '').toLowerCase()] || 'Team ' + (WHO[(u.display_name || '').toLowerCase()] || u.display_name || r.roster_id)]; }));
        const last = Math.min(+(PL.settings || {}).last_scored_leg || 17, 18);
        for (let w = 1; w <= last; w++) {
          const arr = await get('league/' + prev + '/matchups/' + w);
          const g = {}; for (const x of arr) if (x.matchup_id) (g[x.matchup_id] ||= []).push(x);
          for (const q of Object.values(g)) if (q.length === 2) all.push({ season: PL.season, w, a: own[q[0].roster_id], b: own[q[1].roster_id], pa: +q[0].points || 0, pb: +q[1].points || 0, ta: tn[q[0].roster_id], tb: tn[q[1].roster_id] });
        }
        prev = PL.previous_league_id;
      } catch (e) { break; }
    }
    for (const q of todo) {
      const A = q[0].roster_id, B = q[1].roster_id, oa = ownerOf[A], ob = ownerOf[B];
      const hist = all.filter((g) => same(g.a, g.b, oa, ob) && (g.pa || g.pb)).map((g) => { const f = g.a === oa; const sa = f ? g.pa : g.pb, sb = f ? g.pb : g.pa; return `${g.season} week ${g.w}: ${owner[A]} (${f ? g.ta : g.tb}) ${sa.toFixed(2)} - ${owner[B]} (${f ? g.tb : g.ta}) ${sb.toFixed(2)}, winner ${sa > sb ? owner[A] : sb > sa ? owner[B] : 'tie'}`; });
      const j = await ask(`Write a "match history" write-up for this week's game between ${owner[A]} (${team[A]}) and ${owner[B]} (${team[B]}), a ${gameLabel(upcoming, A, B)} in week ${upcoming}. About 150 words (135-165), 2-4 short paragraphs separated by blank lines. Focus on the history between these two managers: every past meeting below, who won, notable scores, and the series record. Then set up what's at stake this week. Don't predict a winner. Use only the facts given.

Every past meeting between these two managers:
${hist.join('\n') || 'They have never played each other before.'}

Full league data:
${facts}

Reply with only JSON: {"title": "short headline under 50 characters", "body": "the write-up"}`);
      add('synopsis', { week: upcoming, a: A, b: B }, j);
      console.log('Match history:', team[A], 'vs', team[B]);
    }
  });
}

// =====================================================================
// END OF SEASON: Season Recap + Champion post (the Wednesday after the final week)
// =====================================================================
if (wednesdayDue && seasonOver) {
  const champ = champGame && champGame.w, runner = champGame && champGame.l;
  const third = (bracket.find((m) => m.p === 3) || {}).w;
  const playoffGames = [];
  for (let w = start; w <= finalWeek; w++) for (const q of pairs(w)) playoffGames.push(`week ${w} ${gameLabel(w, q[0].roster_id, q[1].roster_id)}: ${line(q)}`);
  const pks = posts.filter((x) => x.kind === 'pk' && String(x.season) === String(league.season)).map((x) => `week ${x.week}: ${team[x.team]} scored ${(+x.score).toFixed(2)} and lost to ${team[x.opp]}`);
  const pickRec = posts.filter((x) => x.kind === 'pick' && String(x.season) === String(league.season) && +x.week <= completed).map((x) => { const g = pairs(+x.week).find((q) => same(q[0].roster_id, q[1].roster_id, x.a, x.b)); if (!g) return null; const w = +g[0].points > +g[1].points ? g[0].roster_id : g[1].roster_id; return w === +x.pick; }).filter((x) => x !== null);
  let low = null, blow = null, close = null;
  for (let w = 1; w <= completed; w++) for (const q of pairs(w)) {
    const pa = +q[0].points || 0, pb = +q[1].points || 0; if (!pa && !pb) continue;
    for (const x of q) if (!low || +x.points < low.p) low = { p: +x.points, id: x.roster_id, w };
    const m = Math.abs(pa - pb), win = pa > pb ? q[0].roster_id : q[1].roster_id, los = pa > pb ? q[1].roster_id : q[0].roster_id;
    if (!blow || m > blow.m) blow = { m, win, los, w };
    if (!close || m < close.m) close = { m, win, los, w };
  }
  const seasonFacts = [
    champ ? `CHAMPION: ${team[champ]} (${owner[champ]}). Runner-up: ${team[runner]} (${owner[runner]}).${third ? ` Third place: ${team[third]} (${owner[third]}).` : ''}` : 'The championship result is not available.',
    `Playoff games: ${playoffGames.join('; ')}`,
    best ? `Highest single week: ${team[best.id]} ${best.p.toFixed(2)} (week ${best.w}).` : '',
    low ? `Lowest single week: ${team[low.id]} ${low.p.toFixed(2)} (week ${low.w}).` : '',
    blow ? `Biggest blowout: ${team[blow.win]} beat ${team[blow.los]} by ${blow.m.toFixed(2)} (week ${blow.w}).` : '',
    close ? `Closest game: ${team[close.win]} beat ${team[close.los]} by ${close.m.toFixed(2)} (week ${close.w}).` : '',
    pickRec.length ? `Charmander's Pick finished ${pickRec.filter(Boolean).length}-${pickRec.filter((x) => !x).length} this season.` : '',
    pks.length ? `Canes PK heartbreaks this season: ${pks.join('; ')}.` : '',
  ].filter(Boolean).join('\n');

  if (!has('season')) await safely('Season Recap', async () => {
    const j = await ask(`Write the ${league.season} Season Recap for the whole league: about 1000 words (900-1100). Tell the story of the season from week 1 to the championship: the hot starts and slumps, the playoff race, the big weeks, the heartbreaks, and the playoffs. Give every team at least a few sentences on how their season went. End with a short look ahead to next season. Warm, lively sports-column style for a family audience that doesn't know football well. Separate paragraphs with blank lines. No markdown symbols (#, *, -).

Season facts:
${seasonFacts}

Full league data:
${facts}

Reply with only JSON: {"title": "headline under 60 characters", "body": "the season recap"}`, LONG);
    add('season', { week: finalWeek }, j);
    console.log('Season Recap written');
  });

  if (champ && !has('champion')) await safely('Champion post', async () => {
    const P = await players();
    const tot = {};
    for (let w = 1; w <= completed; w++) for (const x of weeks[w] || []) if (x.roster_id === champ) (x.starters || []).forEach((id, i) => { if (id && id !== '0') tot[id] = (tot[id] || 0) + +((x.starters_points || [])[i] ?? 0); });
    const stars = Object.entries(tot).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, p]) => `${pname(P, id)} ${p.toFixed(1)} points as a starter`).join('; ');
    const path = []; for (let w = start; w <= finalWeek; w++) for (const q of pairs(w)) if (q.some((x) => x.roster_id === champ)) { const me = q.find((x) => x.roster_id === champ), op = q.find((x) => x.roster_id !== champ); path.push(`week ${w} ${gameLabel(w, me.roster_id, op.roster_id)}: beat ${team[op.roster_id]} (${owner[op.roster_id]}) ${(+me.points).toFixed(2)} to ${(+op.points).toFixed(2)}`); }
    const seed = table.findIndex((t) => t.id === champ) + 1;
    const j = await ask(`Write the ${league.season} Champion post celebrating ${owner[champ]} and ${team[champ]}: about 1000 words (900-1100), all praise and celebration, like a championship banner-raising night at a Hurricanes game. Cover the regular season, the playoff run game by game, the players who carried the team, and what the title means for bragging rights in the family. Fun, warm and over-the-top celebratory, but only using real facts. Separate paragraphs with blank lines. No markdown symbols (#, *, -).

Champion: ${team[champ]} (${owner[champ]}), No. ${seed} seed, regular season ${rec(T[champ])}, ${T[champ].pf.toFixed(1)} points, results ${T[champ].res.join('')}.
Playoff run: ${path.join('; ')}.
Top players all season (points as a starter): ${stars || 'not available'}.

Season facts:
${seasonFacts}

Full league data:
${facts}

Reply with only JSON: {"title": "headline under 60 characters", "body": "the champion post"}`, LONG);
    add('champion', { week: finalWeek, team: champ }, j);
    console.log('Champion post written');
  });
}

// =====================================================================
// PICTURES for Weekly Recaps and Champion posts (retries up to 3 times if the image service fails)
// =====================================================================
function photoFor(name) {
  const base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '');
  for (const ext of ['jpg', 'jpeg', 'png', 'webp', 'JPG', 'JPEG', 'PNG']) { const f = `photos/${base}.${ext}`; if (fs.existsSync(f)) return f; }
  return null;
}
const needImage = posts.filter((x) => ['recap', 'champion'].includes(x.kind) && String(x.season) === String(league.season) && !x.image && (x.imgTries || 0) < 3);
if (needImage.length && !OPENAI) console.log('No OPENAI_API_KEY secret, so no pictures this time.');
if (needImage.length && OPENAI) for (const post of needImage) await safely('picture', async () => {
  post.imgTries = (post.imgTries || 0) + 1; save();
  const everyone = ids.map((id) => owner[id]);
  const withPhotos = everyone.filter((n) => photoFor(n));
  if (!withPhotos.length) { console.log('No manager photos in the photos/ folder yet, so no picture.'); post.imgTries = 3; save(); return; }
  // Claude turns the post into a picture idea and picks who is in it
  const idea = await ask(`Turn this post into ONE funny, family-friendly picture idea for the top of the post. ${post.kind === 'champion' ? `It must star the champion, ${owner[post.team]}, celebrating, like a banner-raising night at a hockey arena.` : 'Show the single biggest or funniest moment of the week, starring the 1 to 4 managers most involved.'}
Style: a bright, playful cartoon illustration with big expressive faces, set in a red-and-black hockey arena or on a football field. No words, letters, numbers, logos, real team uniforms or brand characters anywhere in the picture. Nothing mean or embarrassing; gentle silly humor only.
People you can use (they have photos): ${withPhotos.join(', ')}.

The post:
${post.title}
${String(post.body).slice(0, 5000)}

Reply with only JSON: {"title": "one-sentence description of the picture for people who can't see it", "body": "the scene for the illustrator, 60-120 words, naming each person by name and saying what they are doing", "people": ["names from the list"]}`);
  const people = (Array.isArray(idea.people) ? idea.people : []).filter((n) => withPhotos.includes(n)).slice(0, 4);
  if (post.kind === 'champion' && !people.includes(owner[post.team]) && withPhotos.includes(owner[post.team])) people.unshift(owner[post.team]);
  if (!people.length) people.push(withPhotos[0]);
  const form = new FormData();
  form.append('model', IMAGE_MODEL);
  people.forEach((n) => { const f = photoFor(n); form.append('image[]', new Blob([fs.readFileSync(f)], { type: f.toLowerCase().endsWith('png') ? 'image/png' : f.toLowerCase().endsWith('webp') ? 'image/webp' : 'image/jpeg' }), n + '.' + f.split('.').pop()); });
  const refs = people.map((n, i) => `reference photo ${i + 1} is ${n}`).join('; ');
  const prompt = `${idea.body}\n\nUse the reference photos for the people's faces so each person is clearly recognizable (${refs}). Draw everyone in the same bright, playful cartoon style with big expressive faces. Family-friendly. No words, letters, numbers or logos anywhere.`;
  form.append('prompt', prompt);
  form.append('size', '1536x1024');
  form.append('quality', 'medium');
  form.append('output_format', 'jpeg');
  let r = await fetch('https://api.openai.com/v1/images/edits', { method: 'POST', headers: { Authorization: 'Bearer ' + OPENAI }, body: form });
  if (!r.ok) {
    const err = await r.text();
    console.log('Image service said:', r.status, err.slice(0, 400));
    if (r.status === 400 && /size|quality|output_format/i.test(err)) { // try again with the plainest settings
      const f2 = new FormData(); f2.append('model', IMAGE_MODEL); for (const [k, v] of form.entries()) if (k === 'image[]') f2.append(k, v, v.name); f2.append('prompt', prompt);
      r = await fetch('https://api.openai.com/v1/images/edits', { method: 'POST', headers: { Authorization: 'Bearer ' + OPENAI }, body: f2 });
      if (!r.ok) { console.log('Image service said:', r.status, (await r.text()).slice(0, 400)); return; }
    } else return;
  }
  const out = await r.json();
  const b64 = out.data && out.data[0] && out.data[0].b64_json;
  if (!b64) { console.log('Image service returned no picture.'); return; }
  fs.mkdirSync('images', { recursive: true });
  const file = `images/${post.season}-w${post.week}-${post.kind}.jpg`;
  fs.writeFileSync(file, Buffer.from(b64, 'base64'));
  post.image = file; post.imageAlt = String(idea.title).trim(); delete post.imgTries; save();
  console.log('Picture saved:', file, 'with', people.join(', '));
});

// =====================================================================
// PROJECTIONS for the week being played (the site's backup copy)
// =====================================================================
const playWeek = Math.min(upcoming, finalWeek);
if (!seasonOver && weeks[playWeek] && weeks[playWeek].length) await safely('projections', async () => {
  const sc = league.scoring_settings || {};
  const r = await fetch(`https://api.sleeper.com/projections/nfl/${league.season}/${playWeek}?season_type=regular&position[]=QB&position[]=RB&position[]=WR&position[]=TE&position[]=K&position[]=DEF`);
  if (!r.ok) return;
  const arr = await r.json();
  const want = new Set(weeks[playWeek].flatMap((x) => x.starters || []).filter((id) => id && id !== '0'));
  const pts = {}, info = {};
  for (const x of arr) if (x && want.has(x.player_id)) {
    if (x.stats) { let t = 0; for (const k in sc) if (typeof x.stats[k] === 'number') t += x.stats[k] * sc[k]; pts[x.player_id] = Math.round(t * 100) / 100; }
    if (x.player) info[x.player_id] = [`${x.player.first_name || ''} ${x.player.last_name || ''}`.trim(), x.player.position || '', x.player.team || ''];
  }
  const missing = [...want].filter((id) => !info[id]);
  if (missing.length) { const P = await players(); for (const id of missing) { const x = P[id]; if (x) info[id] = [x.full_name || `${x.first_name || ''} ${x.last_name || ''}`.trim(), x.position || '', x.team || '']; } }
  const body = { season: league.season, week: playWeek, pts, info };
  const old = fs.existsSync('projections.json') ? JSON.parse(fs.readFileSync('projections.json', 'utf8')) : {};
  delete old.updated;
  if (JSON.stringify(old) !== JSON.stringify(body)) { fs.writeFileSync('projections.json', JSON.stringify({ ...body, updated: new Date().toISOString() }, null, 1) + '\n'); console.log('Projections saved for week', playWeek); }
});

keepAlive();
save();

// GitHub turns off hourly schedules after 60 days with no commits, so check in once a month in the off-season.
function keepAlive() {
  const f = 'status.json';
  const old = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  if (!old.checked || Date.now() - new Date(old.checked) > 30 * 864e5) fs.writeFileSync(f, JSON.stringify({ checked: new Date().toISOString(), note: 'Monthly check-in so GitHub keeps the schedule running.' }) + '\n');
}
