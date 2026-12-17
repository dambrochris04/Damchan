// Writes one new Live post into posts.json using Sleeper data + Claude.
// Runs from the GitHub Action every 12 hours. Needs the ANTHROPIC_API_KEY secret.
import fs from 'node:fs';

const LID = '1397094931515863040';
const FILE = 'posts.json';
// Who's who: Sleeper username -> real name
const WHO = { dambrochris04: 'Dambro', handamchan: 'Hannah', jdambro89: 'Mom', depressedasian: 'Martin', itsbethe: 'Beth', hiandiorio: 'Hailey' };
const KEY = process.env.ANTHROPIC_API_KEY;
if (!KEY) { console.error('Missing ANTHROPIC_API_KEY secret'); process.exit(1); }

const get = async (u) => {
  const r = await fetch('https://api.sleeper.app/v1/' + u);
  if (!r.ok) throw new Error('Sleeper ' + u + ' ' + r.status);
  return r.json();
};

const posts = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : [];

const [league, users, rosters, state, bracket, losers] = await Promise.all([
  get('league/' + LID), get('league/' + LID + '/users'), get('league/' + LID + '/rosters'),
  get('state/nfl'), get('league/' + LID + '/winners_bracket').catch(() => []),
  get('league/' + LID + '/losers_bracket').catch(() => []),
]);

const st = league.settings || {};
const byUser = Object.fromEntries(users.map((u) => [u.user_id, u]));
const team = {};
const owner = {};
for (const r of rosters) {
  const u = byUser[r.owner_id] || {};
  const dn = u.display_name || '';
  const h = WHO[dn.toLowerCase()] || dn || 'Team ' + r.roster_id;
  owner[r.roster_id] = h;
  team[r.roster_id] = ((u.metadata && u.metadata.team_name) || '').trim() || 'Team ' + h;
}
const cur = Math.min(Math.max(+state.display_week || +state.week || 1, 1), 17);
const done = Math.min(+st.last_scored_leg || 0, 17);
const start = +st.playoff_week_start || 15;
const inSeason = league.status === 'in_season' || league.status === 'post_season';

const weeks = [];
if (inSeason) {
  for (let w = 1; w <= Math.max(cur, done); w++) weeks[w] = await get('league/' + LID + '/matchups/' + w);
}
const pairs = (w) => {
  const g = {};
  for (const x of weeks[w] || []) if (x.matchup_id) (g[x.matchup_id] ||= []).push(x);
  return Object.values(g).filter((p) => p.length === 2);
};
const line = (p) => `${team[p[0].roster_id]} ${(+p[0].points || 0).toFixed(2)} vs ${team[p[1].roster_id]} ${(+p[1].points || 0).toFixed(2)}`;

// Standings from Sleeper's own roster records
const table = rosters.map((r) => {
  const s = r.settings || {};
  return { id: r.roster_id, w: s.wins || 0, l: s.losses || 0, t: s.ties || 0,
    pf: (s.fpts || 0) + (s.fpts_decimal || 0) / 100, pa: (s.fpts_against || 0) + (s.fpts_against_decimal || 0) / 100,
    streak: (r.metadata && r.metadata.streak) || '' };
}).sort((a, b) => b.w - a.w || b.pf - a.pf);

// Season high single-week score
let best = null;
for (let w = 1; w <= done; w++) for (const x of weeks[w] || []) if (!best || x.points > best.p) best = { p: x.points, id: x.roster_id, w };

const facts = [
  `League: ${league.name}, season ${league.season}, status ${league.status}. ${rosters.length} teams.`,
  `NFL week now: ${cur}. Last fully scored week: ${done}. Playoffs start week ${start} with ${st.playoff_teams || 4} teams; championship is week 17.`,
  'Managers (team = person): ' + Object.keys(team).map((id) => `${team[id]} = ${owner[id]}`).join('; '),
  'Standings (rank. team record, points for, points against, streak):',
  ...table.map((t, i) => `${i + 1}. ${team[t.id]} (${owner[t.id]}) ${t.w}-${t.l}${t.t ? '-' + t.t : ''}, ${t.pf.toFixed(1)} PF, ${t.pa.toFixed(1)} PA, streak ${t.streak}`),
  done ? `Last scored week (${done}) results: ` + pairs(done).map(line).join('; ') : '',
  cur > done && weeks[cur] ? `This week (${cur}) live scores so far: ` + pairs(cur).map(line).join('; ') : '',
  best ? `Season-high single week: ${team[best.id]} with ${best.p.toFixed(2)} in week ${best.w}.` : '',
  bracket.length ? 'Playoff bracket (winners): ' + JSON.stringify(bracket.map((m) => ({ round: m.r, t1: team[m.t1] || null, t2: team[m.t2] || null, winner: team[m.w] || null, place: m.p || null }))) : '',
  losers.length ? 'Consolation bracket: ' + JSON.stringify(losers.map((m) => ({ round: m.r, t1: team[m.t1] || null, t2: team[m.t2] || null, winner: team[m.w] || null }))) : '',
].filter(Boolean).join('\n');

const angles = [
  'a preview or live update of this week\'s matchups',
  'the standings or playoff picture and what is at stake',
  'an awards-style spotlight: best score, worst score, biggest blowout or closest game from the last scored week',
  'a spotlight on one team: how its season has gone and what comes next',
  'a fun stat or record from the season, explained simply',
  'a beginner-friendly football or fantasy tip tied to something happening in this league',
];
const feed = posts.filter((x) => !x.kind);
const angle = angles[feed.length % angles.length];
const recent = feed.slice().sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 8)
  .map((p) => `- ${p.title}: ${String(p.body).slice(0, 160)}`).join('\n');
const now = new Date().toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'full', timeStyle: 'short' });

const system = `You write short, fun posts for a family fantasy football league website. The family loves Pokémon-style monster-battle fun and are huge Carolina Hurricanes fans, so light hockey comparisons and playful battle language are welcome (never use Pokémon character or brand names). Most of them don't know football well: explain any football term in plain words. Keep it friendly, playful, family-safe, and never mean. Only use facts from the data you are given; never invent scores, players, injuries or people. Use team names, and mention the people who run them by name too (for example "Dambro's CeeDeez Nuts" or "Mom's team, Dafuck"); the manager called Mom is literally the family's mom, so call her Mom.`;

const user = `It is ${now} (Eastern). Write ONE new post for the league's Live feed, about 150 words (140-170), in 2-3 short paragraphs separated by a blank line.

Today's angle: ${angle}. If the data doesn't support that angle (for example it's the off-season), pick another angle that fits.

Don't repeat these recent posts' topics or jokes:
${recent || '(none yet)'}

League data:
${facts}

Reply with only JSON: {"title": "short catchy headline, under 60 characters", "body": "the post", "team": roster_id number of the team the post is mostly about, or null}
Roster ids: ${Object.entries(team).map(([id, n]) => `${id}=${n}`).join(', ')}`;

// Ask Claude for a JSON reply; retries up to 3 times if the reply isn't usable JSON.
async function ask(sys, msg) {
  let last = '';
  for (let tryNo = 1; tryNo <= 3; tryNo++) {
    const content = tryNo === 1 ? msg : msg + '\n\nIMPORTANT: reply with ONLY the JSON object, starting with { and ending with }. No other text.';
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'claude-sonnet-5-5', max_tokens: 1500, system: sys, messages: [{ role: 'user', content }] }),
    });
    if (!r.ok) { console.error('Claude API error', r.status, await r.text()); process.exit(1); }
    const o = await r.json();
    last = (o.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
    const s = last.indexOf('{'), e = last.lastIndexOf('}');
    if (s >= 0 && e > s) {
      try { const j = JSON.parse(last.slice(s, e + 1)); if (j && j.title && j.body) return j; } catch (err) { /* try again */ }
    }
    console.log(`Attempt ${tryNo}: reply was not usable JSON (stop: ${o.stop_reason}). Reply was:\n${last.slice(0, 600) || '(empty)'}`);
  }
  throw new Error('Claude did not return usable JSON after 3 tries');
}

// ---- Charmander's Pick: once per week, one featured game ----
const hasPick = posts.some((x) => x.kind === 'pick' && String(x.season) === String(league.season) && +x.week === cur);
const curGames = pairs(cur);
if (inSeason && cur >= 1 && curGames.length && !hasPick) try {
  const avg = (id) => { const t = table.find((x) => x.id === id); const g = t.w + t.l + t.t; return g ? t.pf / g : 0; };
  const open = bracket.filter((m) => m.t1 && m.t2 && !m.w);
  const isBracket = (g) => open.some((m) => [m.t1, m.t2].sort().join() === [g[0].roster_id, g[1].roster_id].sort().join());
  let pool = curGames.filter(isBracket);
  if (!pool.length) pool = curGames;
  const g = pool.slice().sort((x, y) => Math.abs(avg(x[0].roster_id) - avg(x[1].roster_id)) - Math.abs(avg(y[0].roster_id) - avg(y[1].roster_id)))[0];
  const a = g[0].roster_id, b = g[1].roster_id;
  const form = (id) => { const r = rosters.find((x) => x.roster_id === id); return ((r.metadata && r.metadata.record) || '').slice(-5); };
  const h2h = [];
  for (let w = 1; w <= done; w++) for (const q of pairs(w)) if ([q[0].roster_id, q[1].roster_id].sort().join() === [a, b].sort().join()) h2h.push('week ' + w + ': ' + line(q));
  const label = isBracket(g) ? (open.length === 1 ? 'Championship' : 'Playoff game') : cur >= start ? 'Consolation game' : 'Game of the week';
  const pickFacts = [
    `Featured game (week ${cur}, ${label}): ${team[a]} (managed by ${owner[a]}) vs ${team[b]} (managed by ${owner[b]}).`,
    `${team[a]}: average ${avg(a).toFixed(1)} points a week, last 5 results ${form(a)} (oldest to newest).`,
    `${team[b]}: average ${avg(b).toFixed(1)} points a week, last 5 results ${form(b)} (oldest to newest).`,
    `Head to head this season: ${h2h.join('; ') || 'they have not played yet'}.`,
  ].join('\n');
  const pk = await ask(system, `Write this week's "Charmander's Pick": Charmander (a fiery little monster who loves football and hockey) picks the winner of the featured game. About 100 words (90-110), 2 short paragraphs separated by a blank line, written about Charmander in the third person. Give simple reasons a beginner understands, name the pick clearly, and keep it fun and kind to both sides.

Featured game:
${pickFacts}

Full league data:
${facts}

Reply with only JSON: {"pick": roster_id of the team Charmander picks (${a} or ${b}), "title": "short headline under 50 characters", "body": "the pick write-up"}`);
  const choice = [a, b].includes(+pk.pick) ? +pk.pick : a;
  posts.push({ id: Date.now() + 1, date: new Date().toISOString(), kind: 'pick', season: league.season, week: cur, label, a, b, pick: choice, title: String(pk.title).trim(), body: String(pk.body).trim() });
  console.log('Charmander picked:', team[choice]);
} catch (err) { console.log('Skipping this run\'s pick:', err.message); }

// ---- Psyduck's Blessing: once per week, a random team not in Charmander's game ----
const thisPick = posts.find((x) => x.kind === 'pick' && String(x.season) === String(league.season) && +x.week === cur);
const hasBless = posts.some((x) => x.kind === 'blessing' && String(x.season) === String(league.season) && +x.week === cur);
if (inSeason && thisPick && !hasBless) try {
  const lastBless = posts.filter((x) => x.kind === 'blessing').sort((x, y) => new Date(y.date) - new Date(x.date))[0];
  let pool = Object.keys(team).map(Number).filter((id) => id !== +thisPick.a && id !== +thisPick.b);
  if (pool.length > 1 && lastBless) pool = pool.filter((id) => id !== +lastBless.team);
  if (!pool.length) pool = Object.keys(team).map(Number).filter((id) => id !== +thisPick.pick);
  const id = pool[Math.floor(Math.random() * pool.length)];
  const t = table.find((x) => x.id === id) || { w: 0, l: 0, t: 0, pf: 0 };
  const games = t.w + t.l + t.t;
  const r = rosters.find((x) => x.roster_id === id);
  const g = curGames.find((q) => q[0].roster_id === id || q[1].roster_id === id);
  const opp = g ? (g[0].roster_id === id ? g[1].roster_id : g[0].roster_id) : null;
  const h2h = [];
  if (opp) for (let w = 1; w <= done; w++) for (const q of pairs(w)) if ([q[0].roster_id, q[1].roster_id].sort().join() === [id, opp].sort().join()) h2h.push('week ' + w + ': ' + line(q));
  let hi = null;
  for (let w = 1; w <= done; w++) for (const x of weeks[w] || []) if (x.roster_id === id && (!hi || x.points > hi.p)) hi = { p: x.points, w };
  const blessFacts = [
    `Blessed team: ${team[id]} (managed by ${owner[id]}). Record ${t.w}-${t.l}${t.t ? '-' + t.t : ''}, ${t.pf.toFixed(1)} total points, average ${(games ? t.pf / games : 0).toFixed(1)} a week.`,
    `All results this season (oldest to newest): ${(r && r.metadata && r.metadata.record) || 'unknown'}.`,
    hi ? `Their best week: ${hi.p.toFixed(2)} in week ${hi.w}.` : '',
    opp ? `This week (week ${cur}) they play ${team[opp]} (managed by ${owner[opp]}).` : `They have no game this week.`,
    opp ? `Head to head with that opponent: ${h2h.join('; ') || 'they have not played yet'}.` : '',
  ].filter(Boolean).join('\n');
  const bl = await ask(system, `Write this week's "Psyduck's Blessing": Psyduck, a puzzled duck whose psychic powers only kick in when its headache gets really bad, chooses one team and sends them silly supernatural blessings for this week. About 200 words (180-220), in 3-5 short paragraphs separated by blank lines, written about Psyduck in the third person. Mix real facts about the team's season with funny, magical blessings, and keep it warm and family-friendly. Don't talk about Charmander.

${blessFacts}

Full league data:
${facts}

Reply with only JSON: {"title": "short headline under 50 characters", "body": "the blessing post"}`);
  posts.push({ id: Date.now() + 2, date: new Date().toISOString(), kind: 'blessing', season: league.season, week: cur, team: id, title: String(bl.title).trim(), body: String(bl.body).trim() });
  console.log('Psyduck blessed:', team[id]);
} catch (err) { console.log('Skipping this run\'s blessing:', err.message); }

// ---- Canes PK: once per week, last scored week's biggest heartbreak (highest score that lost) ----
const hasPk = posts.some((x) => x.kind === 'pk' && String(x.season) === String(league.season) && +x.week === done);
if (inSeason && done >= 1 && !hasPk) try {
  const games = pairs(done).filter((q) => +q[0].points !== +q[1].points && (+q[0].points || +q[1].points));
  if (games.length) {
    const losers = games.map((q) => { const [lo, hi] = +q[0].points < +q[1].points ? [q[0], q[1]] : [q[1], q[0]]; return { lo, hi }; });
    const hb = losers.sort((x, y) => +y.lo.points - +x.lo.points)[0];
    const L = hb.lo.roster_id, W = hb.hi.roster_id, ls = +hb.lo.points, ws = +hb.hi.points;
    const all = (weeks[done] || []).map((x) => +x.points || 0).sort((x, y) => y - x);
    const rank = all.indexOf(ls) + 1;
    const wouldBeat = Object.keys(team).filter((id) => +id !== L && +id !== W).filter((id) => { const x = (weeks[done] || []).find((y) => y.roster_id === +id); return x && ls > +x.points; }).length;
    const wHigh = best && best.id === W && best.w === done;
    const tl = table.find((x) => x.id === L), tw = table.find((x) => x.id === W);
    const pkFacts = [
      `Week ${done} heartbreak: ${team[L]} (managed by ${owner[L]}) scored ${ls.toFixed(2)} and lost to ${team[W]} (managed by ${owner[W]}) who scored ${ws.toFixed(2)}. Margin ${(ws - ls).toFixed(2)}.`,
      `${team[L]}'s score was number ${rank} of ${all.length} scores that week and would have beaten ${wouldBeat} of the other teams.`,
      wHigh ? `${team[W]}'s ${ws.toFixed(2)} was the highest single-week score of the whole season.` : '',
      done === start - 1 ? `Week ${done} was the last week of the regular season, so this result decided playoff spots.` : done >= start ? `This was a playoff week.` : '',
      tl ? `${team[L]} record now ${tl.w}-${tl.l}${tl.t ? '-' + tl.t : ''}; ${team[W]} record now ${tw ? tw.w + '-' + tw.l : 'unknown'}.` : '',
    ].filter(Boolean).join('\n');
    const pkr = await ask(system, `Write this week's "Canes PK" post (PK = penalty kill in hockey). It looks back at the biggest heartbreak from week ${done}: the team that scored the most points and still lost. About 200 words (180-220), 3-4 short paragraphs separated by blank lines. Sympathetic and funny, with a hockey comparison or two, and end with some encouragement for the team that lost. Only state consequences (like missing the playoffs) if the data clearly supports them.

${pkFacts}

Full league data:
${facts}

Reply with only JSON: {"title": "short headline under 50 characters", "body": "the post"}`);
    posts.push({ id: Date.now() + 3, date: new Date().toISOString(), kind: 'pk', season: league.season, week: done, team: L, opp: W, score: ls, oppScore: ws, title: String(pkr.title).trim(), body: String(pkr.body).trim() });
    console.log('Canes PK heartbreak:', team[L]);
  }
} catch (err) { console.log('Skipping this run\'s Canes PK:', err.message); }

// ---- Match history write-ups: once per week for each of this week's games ----
const synDone = (a, b) => posts.some((x) => x.kind === 'synopsis' && String(x.season) === String(league.season) && +x.week === cur && [+x.a, +x.b].sort().join() === [a, b].sort().join());
const todo = inSeason ? curGames.filter((q) => !synDone(q[0].roster_id, q[1].roster_id)) : [];
if (todo.length) try {
  // every game ever between two managers, following Sleeper's previous_league_id chain
  const ownerOf = Object.fromEntries(rosters.map((r) => [r.roster_id, r.owner_id]));
  const games = [];
  for (let w = 1; w <= done; w++) for (const q of pairs(w)) games.push({ season: league.season, w, a: ownerOf[q[0].roster_id], b: ownerOf[q[1].roster_id], pa: +q[0].points || 0, pb: +q[1].points || 0, ta: team[q[0].roster_id], tb: team[q[1].roster_id] });
  let prev = league.previous_league_id, guard = 0;
  while (prev && prev !== '0' && guard++ < 15) {
    try {
      const [PL, PR, PU] = await Promise.all([get('league/' + prev), get('league/' + prev + '/rosters'), get('league/' + prev + '/users')]);
      const own = Object.fromEntries(PR.map((r) => [r.roster_id, r.owner_id]));
      const tn = Object.fromEntries(PR.map((r) => { const u = PU.find((x) => x.user_id === r.owner_id) || {}; return [r.roster_id, ((u.metadata && u.metadata.team_name) || '').trim() || 'Team ' + (WHO[(u.display_name || '').toLowerCase()] || u.display_name || r.roster_id)]; }));
      const last = Math.min(+(PL.settings || {}).last_scored_leg || 17, 17);
      for (let w = 1; w <= last; w++) {
        const arr = await get('league/' + prev + '/matchups/' + w);
        const g = {}; for (const x of arr) if (x.matchup_id) (g[x.matchup_id] ||= []).push(x);
        for (const q of Object.values(g)) if (q.length === 2) games.push({ season: PL.season, w, a: own[q[0].roster_id], b: own[q[1].roster_id], pa: +q[0].points || 0, pb: +q[1].points || 0, ta: tn[q[0].roster_id], tb: tn[q[1].roster_id] });
      }
      prev = PL.previous_league_id;
    } catch (e) { break; }
  }
  for (const q of todo) {
    const A = q[0].roster_id, B = q[1].roster_id, oa = ownerOf[A], ob = ownerOf[B];
    const hist = games.filter((g) => (g.a === oa && g.b === ob) || (g.a === ob && g.b === oa)).filter((g) => g.pa || g.pb)
      .map((g) => { const aFirst = g.a === oa; const sa = aFirst ? g.pa : g.pb, sb = aFirst ? g.pb : g.pa; return `${g.season} week ${g.w}: ${owner[A]} (${aFirst ? g.ta : g.tb}) ${sa.toFixed(2)} - ${owner[B]} (${aFirst ? g.tb : g.ta}) ${sb.toFixed(2)}, winner ${sa > sb ? owner[A] : sb > sa ? owner[B] : 'tie'}`; });
    const label = bracket.some((m) => m.t1 && m.t2 && !m.w && [m.t1, m.t2].sort().join() === [A, B].sort().join()) ? 'playoff game' : cur >= start ? 'consolation game' : 'regular season game';
    const sy = await ask(system, `Write a "match history" write-up for this week's game between ${owner[A]} (${team[A]}) and ${owner[B]} (${team[B]}), a ${label} in week ${cur}. About 150 words (135-165), 2-4 short paragraphs separated by blank lines. Focus on the history between these two managers: every past meeting below, who won, notable scores, and the series record. Then set up what's at stake this week. Don't predict a winner. Use only the facts given.

Every past meeting between these two managers:
${hist.join('\n') || 'They have never played each other before.'}

Full league data:
${facts}

Reply with only JSON: {"title": "short headline under 50 characters", "body": "the write-up"}`);
    posts.push({ id: Date.now() + 10 + A, date: new Date().toISOString(), kind: 'synopsis', season: league.season, week: cur, a: A, b: B, title: String(sy.title).trim(), body: String(sy.body).trim() });
    console.log('Match history written:', team[A], 'vs', team[B]);
  }
} catch (err) { console.log('Skipping match history:', err.message); }

// ---- Regular Live post ----
const post = await ask(system, user);


posts.push({ id: Date.now(), date: new Date().toISOString(), team: post.team ?? null, title: String(post.title).trim(), body: String(post.body).trim() });
fs.writeFileSync(FILE, JSON.stringify(posts, null, 2) + '\n');

// ---- Save Sleeper projections for this week's starters (the site uses these if it can't reach Sleeper directly) ----
try {
  if (inSeason && weeks[cur]) {
    const sc = league.scoring_settings || {};
    const r = await fetch(`https://api.sleeper.com/projections/nfl/${league.season}/${cur}?season_type=regular&position[]=QB&position[]=RB&position[]=WR&position[]=TE&position[]=K&position[]=DEF`);
    if (r.ok) {
      const arr = await r.json();
      const want = new Set(weeks[cur].flatMap((x) => x.starters || []).filter((id) => id && id !== '0'));
      const pts = {};
      for (const x of arr) if (x && x.stats && want.has(x.player_id)) {
        let t = 0; for (const k in sc) if (typeof x.stats[k] === 'number') t += x.stats[k] * sc[k];
        pts[x.player_id] = Math.round(t * 100) / 100;
      }
      const info = {};
      for (const x of arr) if (x && x.player && want.has(x.player_id)) info[x.player_id] = [`${x.player.first_name || ''} ${x.player.last_name || ''}`.trim(), x.player.position || '', x.player.team || ''];
      const missing = [...want].filter((id) => !info[id]);
      if (missing.length) try {
        const all = await get('players/nfl');
        for (const id of missing) { const x = all[id]; if (x) info[id] = [x.full_name || `${x.first_name || ''} ${x.last_name || ''}`.trim(), x.position || '', x.team || '']; }
      } catch (e) { console.log('Could not load player names:', e.message); }
      fs.writeFileSync('projections.json', JSON.stringify({ season: league.season, week: cur, updated: new Date().toISOString(), pts, info }, null, 1) + '\n');
      console.log('Saved projections for', Object.keys(pts).length, 'starters');
    }
  }
} catch (err) { console.log('Skipping projections:', err.message); }
console.log('Posted:', post.title);
