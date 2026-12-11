// The Famous Person Museum — main AI endpoint
// Modes: hall (a wing's 8 famous people), check (any name a visitor types), section (one exhibit room),
//        ask (Ask the Historian, up to 3 questions), report (Exhibit Report, regular or double length)
// Needs in Vercel Environment Variables: ANTHROPIC_API_KEY (required).
// Optional: FPM_MODEL (richer model), FPM_FAST_MODEL (faster model), FPM_DAILY_LIMIT, LOCK_OFF=1 (testing only)
// Saving: connect the learnwow-usage Upstash database so each exhibit room is written once and saved for 30 days.

const { originOk, kvGet, kvSet, overLimit, readBody } = require('./_shared');
const lwGate = require('./_lwgate');

const MODEL = process.env.FPM_MODEL || 'claude-sonnet-5-5';
const FAST_MODEL = process.env.FPM_FAST_MODEL || 'claude-haiku-5-5';
const PFX = 'fpm:v1:';
const DAYS30 = 60 * 60 * 24 * 30;

const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const norm = s => String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
const BAD = /\b(nude|naked|nsfw|sex|erotic|porn|gore|suicide|bomb|terror|nazi|hitler|hate)\b/i;

const VOICE = `You are the Curator of The Famous Person Museum, a Learn...Wow! experience that celebrates famous people: movie and TV stars, music legends, comedians, authors, athletes, presidents and leaders, inventors, explorers, artists and heroes.
Audience: curious adults of every age. Warm, lively and clear, like a great museum guide. Plain English. This is NOT a full biography (Wikipedia covers that). It is a celebration: why they are famous, what they are known for, their big moments, and their honors.
Rules you always follow:
- ACCURACY FIRST. Only state facts you are confident are well documented: dates, titles, awards, records, roles, songs. If something is uncertain or disputed, say so plainly ("about", "accounts differ") or leave it out. Never invent awards, quotes, records, dates, roles or events. Do not put quotation marks around words as if the person said them unless the quote is famous and well documented.
- POSITIVE NOTE. Focus on achievements, talent, impact and legacy. Do not dwell on scandals, arrests, divorces, feuds, illness, addiction, money troubles or private life. A short, respectful mention of how someone died is fine only when it is a well-known part of their story.
- The museum honors people for positive achievement. It does NOT have exhibits for people famous mainly for crimes, violence, hate, terror, genocide or abuse (for example dictators, mobsters, serial killers).
- Presidents and political leaders are included. Stay neutral and factual: milestones, accomplishments, what they are remembered for. No partisan opinions, no arguments for or against their politics.
- Living people: public career only. Nothing about their family members, health or private life beyond what is publicly central to their fame.
- Explain any special term simply the first time (for example what an EGOT is), and wrap key names, titles and terms in <b></b> (about 3 to 6 per paragraph).
- National or worldwide fame, not local.
- US spelling. Never describe Learn...Wow! itself as "free".
- Plain text only inside JSON values, except <b></b>. No markdown, no asterisks, no emoji.
- Inside JSON text values, never use double quotes. Use single quotes for titles and nicknames (for example 'Rear Window' or 'The King of Rock and Roll').`;

const NOT_HERE = `If this is not a real, well-known famous person you can describe accurately, or is a person famous mainly for crimes, violence, hate or harm, reply only {"unknown":true,"message":"one friendly sentence saying the museum doesn't have an exhibit for that name and suggesting a well-known person to try instead"}.`;

const WIKI_RULE = `"wiki": the exact title of the person's English Wikipedia article (for example "Jimmy Stewart" or "Serena Williams"), used to find a real photo.`;

const SECTIONS = {
  famous: {
    tokens: 2600, model: 'fast',
    ask: `Write the room WHY THEY'RE FAMOUS.
JSON: {"title":"short inviting title","plaque":"one sentence for the museum plaque on what made them a legend","paragraphs":["exactly 3 paragraphs, 4 to 5 sentences each, on why they are famous and what made them special"],"knownfor":["exactly 6 short items they are best known for, a few words each"],"rise":"How They Got There: 3 to 4 sentences on the road to fame (where they started, the big break). Keep it short.","signature":"one sentence on their signature style, move, sound, look or idea"}`
  },
  timeline: {
    tokens: 2400, model: 'fast',
    ask: `Write the room CAREER TIMELINE: the big moments of their career, oldest first.
JSON: {"title":"short title","intro":"one or two sentences","events":[{"year":"year","event":"one or two sentences, with key names in <b></b>"}],"peak":"one sentence on when they were at their peak and why"}
Exactly 10 events, focused on career milestones (debut, breakthrough, biggest works, honors, final or latest chapter), not personal life.`
  },
  hits: {
    tokens: 2800, model: 'fast',
    ask: `Write the room GREATEST HITS AND HONORS. Pick the heading that fits the person: for a musician 'Greatest Songs and Albums', an actor 'Best-Known Roles', an athlete 'Biggest Moments and Titles', a president 'Landmark Moments', an inventor 'Greatest Inventions', an author 'Best-Loved Books', and so on. No stat sheets: summarize.
JSON: {"title":"the heading you picked","intro":"one or two sentences","hits":[{"name":"song, role, title, invention, book or moment","year":"year","why":"one or two sentences on why it matters"}],"awards":[{"award":"award or honor","year":"year or years","detail":"one short sentence"}],"firsts":["up to 4 records, firsts or milestones, one sentence each"]}
Exactly 8 hits, best known first. Up to 8 awards, only ones you are sure of (major awards, halls of fame, medals, national honors). If they won few formal awards, list the honors and recognition they did get. "firsts" may be empty if you are not sure of any.`
  },
  wow: {
    tokens: 2000, model: 'rich',
    ask: `Write the room WOW...WHO KNEW?: up to 5 surprising, little-known but TRUE facts about this person that would make a visitor say wow. Fun, positive and respectful. No gossip, no scandal, no myths. Skip any fact that is a popular legend you can't confirm.
JSON: {"title":"short fun title","facts":[{"fact":"the surprising fact in one sentence","detail":"one or two sentences of context, with key words in <b></b>"}],"note":"one short sentence saying these facts are well documented"}
Give 5 facts if you can confirm 5. Fewer is better than wrong.`
  },
  debate: {
    tokens: 2600, model: 'fast',
    ask: `Write the room THE LEGACY PANEL: four museum regulars talk about this person's legacy, like friends chatting on a museum bench. Keep it lively, short and fun, more interesting than a textbook.
{{CAST}}
Include a moment where someone pushes back on the skeptic in a fun way, like 'What, are you nuts?'. End on a positive note everyone agrees on.
{{POLITICS}}
JSON: {"title":"short title","intro":"one sentence setting the scene","lines":[{"who":"oldtimer or superfan or skeptic or newgen","text":"what they say, 1 to 3 sentences"}],"verdict":"one sentence the whole panel agrees on about their legacy","also":[{"name":"a similar famous person someone recommended","wiki":"exact English Wikipedia title"}]}
Exactly 10 lines, speakers mixed naturally, everyone speaks at least twice. "also" has 1 or 2 people mentioned in the talk.`
  },
  similar: {
    tokens: 2200, model: 'fast',
    ask: `Write the room IF YOU LIKE...: famous people a visitor who loves this person should check out next. A mix of peers from the same era, people who inspired them, and people they inspired. Only people the museum would honor.
JSON: {"title":"If You Like [first and last name]...","intro":"one sentence","people":[{"name":"full name","years":"birth year to death year, or born year","why":"one sentence on why a fan of this person would enjoy them", ${WIKI_RULE}}]}
Exactly 8 people, most fitting first.`
  }
};

// The Legacy Panel. Each persona has two names (and voices) that take turns from exhibit to exhibit.
const PERSONAS = {
  oldtimer: { names: ['Bill', 'Roger'], about: 'an older man who remembers this person\'s era (or their impact) firsthand. Warm, nostalgic.' },
  superfan: { names: ['Megan', 'Heather'], about: 'a big fan (a woman) who can rattle off highlights.' },
  skeptic: { names: ['Brian', 'Chris'], about: 'the friendly skeptic (a man). He asks whether they are a little overrated or which part is overhyped, about the WORK only, never personal or mean.' },
  newgen: { names: ['Sam', 'Jessica'], about: 'a younger woman with today\'s view of why they still matter. She likes to recommend someone else to check out too (for example \'If you like Jimmy Stewart, you should check out Henry Fonda too\').' }
};
const POLITICS = 'For presidents and political leaders: no partisan arguments. The skeptic only asks fair, widely discussed questions about how history judges them, and the panel stays balanced and respectful.';
function castOf(body) {
  const c = body && typeof body.cast === 'object' ? body.cast : {};
  const out = {};
  for (const k of Object.keys(PERSONAS)) out[k] = PERSONAS[k].names.includes(c[k]) ? c[k] : PERSONAS[k].names[0];
  return out;
}
function castText(cast) {
  return 'The panel today (use these exact names when they talk to each other):\n' + Object.keys(PERSONAS).map(k => `- ${k}: ${cast[k]}, ${PERSONAS[k].about}`).join('\n');
}

const WINGS = {
  movies: 'Movie Stars: legendary film actors and actresses from the silent era to today',
  tv: 'TV Legends: the stars, hosts and personalities who defined television',
  music: 'Music Legends: singers, bands, songwriters and musicians in every style',
  comedy: 'Comedy Greats: stand-ups, comic actors and comedy writers',
  stage: 'Broadway and Dance: stars of the stage, musical theater and dance',
  authors: 'Authors and Storytellers: novelists, poets, children\'s authors and screenwriters',
  sports: 'Sports Legends: the greatest athletes across all major sports',
  leaders: 'Presidents and Leaders: US presidents, world leaders and civil rights leaders honored for positive achievements',
  science: 'Inventors and Scientists: the minds behind world-changing inventions and discoveries',
  explorers: 'Explorers and Astronauts: those who went where no one had gone before',
  artists: 'Artists and Designers: painters, photographers, architects and fashion designers',
  heroes: 'Heroes and Humanitarians: people celebrated for courage, kindness and service'
};

async function callClaude(model, system, messages, maxTokens, waitMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), waitMs || 80000);
  let r;
  try {
    r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, messages, ...(/haiku/i.test(model) ? { thinking: { type: 'disabled' } } : {}) })
    });
  } catch (e) { clearTimeout(timer); throw new Error(e.name === 'AbortError' ? 'AI took too long' : String(e.message || e)); }
  clearTimeout(timer);
  if (!r.ok) { const t = await r.text(); throw new Error('AI error ' + r.status + ': ' + t.slice(0, 300)); }
  const data = await r.json();
  if (data.stop_reason === 'max_tokens') throw new Error('TOO_LONG: reply was cut off');
  const text = (data.content || []).filter(c => c.type === 'text').map(c => c.text || '').join('');
  if (!text.trim()) throw new Error('Empty reply');
  return text;
}

// Fixes the most common slip: a double quote inside a text value (like the "King" nickname)
function repairJSON(t) {
  let out = '', inStr = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inStr) {
      if (c === '\\') { out += c + (t[i + 1] || ''); i++; continue; }
      if (c === '\n' || c === '\r' || c === '\t') { out += ' '; continue; }
      if (c === '"') {
        let j = i + 1; while (j < t.length && /\s/.test(t[j])) j++;
        const nx = t[j];
        if (nx === undefined || nx === ',' || nx === '}' || nx === ']' || nx === ':') { inStr = false; out += c; }
        else out += "'";
        continue;
      }
      out += c;
    } else {
      if (c === '"') inStr = true;
      out += c;
    }
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function parseJSON(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b < 0) throw new Error('No JSON in reply');
  const raw = text.slice(a, b + 1);
  try { return JSON.parse(raw); } catch (e) { return JSON.parse(repairJSON(raw)); }
}

// Tries the chosen model, then a stricter retry, then the other model
async function callJSON(model, system, user, maxTokens) {
  const strict = '\n\nIMPORTANT: Your whole reply must be ONE valid JSON object, starting with { and ending with }. No words before or after it. Inside text values, use single quotes instead of double quotes.';
  const other = model === MODEL ? FAST_MODEL : MODEL;
  const plan = [[model, false, maxTokens], [model, true, Math.round(maxTokens * 1.4)], [other, true, Math.round(maxTokens * 1.4)]];
  let last = '';
  const start = Date.now();
  const BUDGET = 82000; // stays under Vercel's 90-second limit so visitors get a clean "try again"
  for (const [m, isStrict, tok] of plan) {
    const left = BUDGET - (Date.now() - start);
    if (left < 15000) break;
    try {
      const text = await callClaude(m, system + (isStrict ? strict : ''), [{ role: 'user', content: user + (isStrict ? strict : '') }], tok, left);
      try { return parseJSON(text); } catch (e) { last = 'Reply was not JSON'; }
    } catch (e) { last = String(e.message || e); }
  }
  throw new Error(last);
}

function personLine(body) {
  const name = clip(body.person, 80);
  const known = clip(body.known, 200);
  return 'Famous person: ' + name + (known ? '\nKnown as: ' + known : '');
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!originOk(req)) return res.status(403).json({ error: 'This tool only works on the Learn...Wow! website.' });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'Missing ANTHROPIC_API_KEY in Vercel settings.' });

  const body = readBody(req);
  const mode = String(body.mode || '');
  const person = clip(body.person, 80);
  if (BAD.test(person) || BAD.test(String(body.question || '')) || BAD.test(String(body.name || ''))) {
    return res.status(200).json({ unknown: true, message: 'The museum celebrates people honored for positive achievements. Try a name like Lucille Ball, Babe Ruth or Thomas Edison.' });
  }

  // Saved rooms come back right away and don't count against anyone's tries
  const castSig = Object.values(castOf(body)).join('-').toLowerCase();
  const savedKey = mode === 'section' && SECTIONS[body.section] ? PFX + 'sec:' + norm(person) + ':' + body.section + (body.section === 'debate' ? ':' + castSig : '')
    : mode === 'hall' && WINGS[body.wing] ? PFX + 'hall2:' + body.wing
    : mode === 'check' ? PFX + 'chk2:' + norm(body.name)
    : mode === 'chip' ? PFX + 'chip:' + norm(person) + ':' + norm(body.item)
    : mode === 'report' ? PFX + 'rep:' + norm(person) + ':' + (body.double ? 'd' : 's') : '';
  if (savedKey) {
    const saved = await kvGet(savedKey);
    if (saved) return res.status(200).json(Object.assign({ saved: true }, saved));
  }

  if (!(await lwGate(req, res, 'famous-person-museum'))) return;
  if (await overLimit(req, 'ai')) return res.status(429).json({ error: 'You have reached today\'s limit. Please come back tomorrow.' });

  try {
    if (mode === 'hall') {
      const wing = WINGS[body.wing];
      if (!wing) return res.status(400).json({ error: 'Pick a wing first.' });
      const ask = `Set up this WING of the museum: ${wing}.
JSON: {"welcome":"2 to 3 warm sentences welcoming visitors to this wing","scene":"one or two sentences describing a grand, inviting museum hall for this wing, for an AI picture: architecture, lighting, the kinds of objects on display in general terms (for example spotlights, gold frames, costumes on mannequins, trophies in glass cases). A few ordinary visitors of different ages and backgrounds. Do NOT include any real or famous person, face on a poster, brand, logo, character or readable text.","people":[{"name":"full name","years":"birth year to death year, or born year","knownfor":"a few words on what they are famous for", ${WIKI_RULE}}]}
Exactly 24 people, in three groups of 8 that each stand on their own: each group of 8 mixes eras from classic to modern, men and women, and people of different backgrounds. The first group holds the most iconic names, then the next 8, then 8 more. No one appears twice. Only people the museum would honor. Keep "knownfor" to a short phrase of 4 to 10 words.`;
      const out = await callJSON(FAST_MODEL, VOICE, ask, 4200);
      await kvSet(savedKey, out, DAYS30);
      return res.status(200).json(out);
    }

    if (mode === 'check') {
      const name = clip(body.name, 80);
      if (!name) return res.status(400).json({ error: 'Type a name first.' });
      const ask = `A visitor wants to see the exhibit for: ${name}
Figure out which famous person they mean (fix spelling, use the best-known person with that name).
${NOT_HERE}
If several famous people share the name and you can't tell which, reply {"choices":[{"name":"full name","knownfor":"a few words"}]} with 2 to 4 options.
Otherwise reply {"name":"full name as best known","years":"birth year to death year, or born year","knownfor":"a short phrase of 4 to 10 words, no full sentence (for example 'six NBA championships with the Chicago Bulls')","title":"short museum title like 'Hollywood Legend' or '16th President of the United States'","voice":"male or female, matching how the person is publicly known, so the museum's Historian voice matches","wing":"the best fitting wing id from: ${Object.keys(WINGS).join(', ')}", ${WIKI_RULE}}`;
      const out = await callJSON(FAST_MODEL, VOICE, ask, 700);
      if (!out.unknown && !out.choices && out.name) await kvSet(savedKey, out, DAYS30);
      return res.status(200).json(out);
    }

    if (mode === 'section') {
      const sec = SECTIONS[body.section];
      if (!sec) return res.status(400).json({ error: 'Unknown room' });
      if (!person) return res.status(400).json({ error: 'Pick a person first.' });
      const ask = sec.ask.replace('{{CAST}}', castText(castOf(body))).replace('{{POLITICS}}', POLITICS);
      const out = await callJSON(sec.model === 'rich' ? MODEL : FAST_MODEL, VOICE, personLine(body) + '\n' + NOT_HERE + '\n\n' + ask, sec.tokens);
      if (!out.unknown) await kvSet(savedKey, out, DAYS30);
      return res.status(200).json(out);
    }

    if (mode === 'chip') {
      const item = clip(body.item, 120);
      if (!person || !item) return res.status(400).json({ error: 'Pick something to learn about first.' });
      const ask = `The visitor tapped one of the things this person is best known for: ${item}
Explain it in 2 to 3 short paragraphs (3 to 5 sentences each): what it is, the story behind it and this person's part in it, and why it still matters. Accurate, warm and plain English, with key words in <b></b>.
Also decide whether a picture would help. Only for an OBJECT, PLACE, ANIMAL, INVENTION, BUILDING or EVENT SCENE (for example a ship, an island, a telephone, a stadium). NEVER for a person, a face, a movie role or character, a song, a brand, a logo or a book cover.
JSON: {"title":"short title","paragraphs":["2 to 3 paragraphs"],"picture":"if a picture helps: one or two sentences describing a realistic, historically accurate scene of the object, place or animal with no people's faces, no text and no logos; otherwise empty string"}`;
      const out = await callJSON(FAST_MODEL, VOICE, personLine(body) + '\n\n' + ask, 1600);
      if (!out.unknown) await kvSet(savedKey, out, DAYS30);
      return res.status(200).json(out);
    }

    if (mode === 'panel') {
      if (!person) return res.status(400).json({ error: 'Pick a person first.' });
      const cast = castOf(body);
      const so = (Array.isArray(body.lines) ? body.lines.slice(-14) : []).map(l => `${cast[l.who] || 'Someone'}: ${clip(l.text, 300)}`).join('\n');
      let ask;
      if (body.kind === 'jump') {
        const q = clip(body.question, 500);
        if (!q) return res.status(400).json({ error: 'Type or say your question or comment first.' });
        ask = `${castText(cast)}
${POLITICS}
The panel has been talking about this person's legacy. Here is the conversation so far:
${so}

A museum visitor just jumped in with: ${q}

Write the panel's reaction: 6 to 8 lines where they take up the visitor's question or comment, all four react in character (the skeptic included), speaking to the visitor directly at least once. Stay accurate and positive. If it asks about private life or scandal, they politely steer back to the work and legacy. End with one line that brings the talk back to where they were.
JSON: {"lines":[{"who":"oldtimer or superfan or skeptic or newgen","text":"1 to 3 sentences"}]}`;
      } else {
        ask = `${castText(cast)}
Include fun back-and-forth. ${POLITICS}
Here is the conversation so far:
${so}

Keep the conversation going: 10 more lines that pick up where they left off and bring up NEW points (other works, moments, honors, influence, fun what-ifs). Do not repeat what was already said. Everyone speaks at least twice. End on a positive note.
JSON: {"lines":[{"who":"oldtimer or superfan or skeptic or newgen","text":"1 to 3 sentences"}],"verdict":"one new sentence the whole panel agrees on"}`;
      }
      const out = await callJSON(FAST_MODEL, VOICE, personLine(body) + '\n\n' + ask, 2200);
      return res.status(200).json(out);
    }

    if (mode === 'ask') {
      const q = clip(body.question, 600);
      if (!q) return res.status(400).json({ error: 'Type or say a question first.' });
      const n = parseInt(body.count || '0', 10);
      if (n >= 3) return res.status(200).json({ done: true, message: 'That was your third question. Thanks for being such a great reporter!' });
      const history = Array.isArray(body.history) ? body.history.slice(-6) : [];
      const prior = history.map(h => (h.role === 'user' ? 'Reporter: ' : 'Historian: ') + clip(h.text, 500)).join('\n');
      const ask = `A visitor is acting like a reporter writing a short biography, and asks the museum Historian a question to clear something up. The Historian answers in the third person (never pretends to be the famous person), friendly and accurate.
${prior ? 'Conversation so far:\n' + prior + '\n' : ''}Reporter's question: ${q}

If the question is too vague to answer well, reply {"clarify":"one short friendly question asking what they mean"}.
If it asks about private life, gossip or scandal, gently steer back to their career and achievements.
Otherwise reply {"answer":["1 to 3 short paragraphs"],"more":["2 short follow-up questions a reporter might ask next"]}.`;
      const out = await callJSON(MODEL, VOICE, personLine(body) + '\n\n' + ask, 1400);
      return res.status(200).json(out);
    }

    if (mode === 'report') {
      if (!person) return res.status(400).json({ error: 'Pick a person first.' });
      const double = !!body.double;
      const ask = `Write the EXHIBIT REPORT: a readable keepsake about this famous person a visitor can save.
${NOT_HERE}
JSON: {"title":"report title","summary":"2 to 3 sentence overview","sections":[{"heading":"section heading","paragraphs":["paragraphs"]}],"facts":["up to 5 surprising, well documented facts"],"glossary":[{"term":"word or award","meaning":"plain-English meaning"}]}
Sections in this order: Why They're Famous, How They Got There, The Big Moments, Greatest Hits and Honors, Their Style and Signature, The Legacy, If You Like Them, Try These.
${double ? 'This is the DOUBLE-LENGTH version: each section has 4 paragraphs of 4 to 6 sentences. Glossary has 10 terms.' : 'Each section has 2 paragraphs of 4 to 5 sentences. Glossary has 6 terms.'}`;
      const out = await callJSON(MODEL, VOICE, personLine(body) + '\n\n' + ask, double ? 9000 : 5000);
      if (!out.unknown) await kvSet(savedKey, out, DAYS30);
      return res.status(200).json(out);
    }

    return res.status(400).json({ error: 'Unknown mode' });
  } catch (e) {
    return res.status(500).json({ error: 'The Curator is busy right now. Please try again in a moment.', detail: String(e.message || e).slice(0, 200) });
  }
};
