import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanSettings, publicConfig, systemPrompt, tools, runTurn, cleanLead, agentOrigins } from '../lib/agent.js';

const agent = {
  key: 'demo', name: 'Demo Co', model: null,
  domains: ['demo.com'], site: { active: true, domains: ['www.demo.com'] },
  settings: cleanSettings({ business_name: 'Demo Co', knowledge: 'Open 9 to 5.', booking_url: 'https://cal.com/demo', lead_email: 'owner@demo.com', faqs: [{ q: 'Parking?', a: 'Free lot.' }, { q: '', a: 'dropped' }] }),
};

test('cleanSettings trims, validates and drops empty FAQs', () => {
  assert.equal(agent.settings.faqs.length, 1);
  assert.throws(() => cleanSettings({ booking_url: 'javascript:alert(1)' }));
  assert.throws(() => cleanSettings({ lead_email: 'nope' }));
  assert.equal(cleanSettings({ color: 'red' }).color, '');
  assert.equal(cleanSettings({ knowledge: 'x'.repeat(30000) }).knowledge.length, 20000);
});

test('publicConfig never exposes knowledge or lead email', () => {
  const c = JSON.stringify(publicConfig(agent));
  assert.ok(!c.includes('Open 9 to 5'));
  assert.ok(!c.includes('owner@demo.com'));
  assert.ok(c.includes('cal.com/demo'));
});

test('prompt carries the business info and tools follow settings', () => {
  const sys = systemPrompt(agent, { url: 'https://demo.com/x', title: 'X' });
  assert.ok(sys[0].text.includes('Open 9 to 5.') && sys[0].text.includes('Parking?'));
  assert.deepEqual(tools(agent).map((t) => t.name), ['capture_lead', 'show_booking']);
  const quiet = { ...agent, settings: { ...agent.settings, collect_leads: false, booking_url: '' } };
  assert.deepEqual(tools(quiet), []);
});

test('origins include agent and linked site domains', () => {
  const o = agentOrigins(agent);
  assert.ok(o.has('https://demo.com') && o.has('https://www.demo.com') && !o.has('https://evil.com'));
});

test('cleanLead needs a way to reply', () => {
  assert.throws(() => cleanLead({ message: 'hi' }));
  assert.throws(() => cleanLead({ email: 'bad', message: 'hi' }));
  assert.equal(cleanLead({ email: 'A@B.co', message: 'hi' }).email, 'a@b.co');
});

test('runTurn runs tools and returns the final text', async () => {
  const calls = [];
  const fake = async (req) => {
    calls.push(req);
    if (calls.length === 1) return { stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 5 }, content: [
      { type: 'text', text: 'Let me pass that on.' },
      { type: 'tool_use', id: 't1', name: 'capture_lead', input: { email: 'v@x.com', message: 'Quote' } },
      { type: 'tool_use', id: 't2', name: 'show_booking', input: {} }] };
    return { stop_reason: 'end_turn', usage: { input_tokens: 12, output_tokens: 6 }, content: [{ type: 'text', text: 'Done! The team will be in touch.' }] };
  };
  let lead;
  const out = await runTurn(agent, [{ role: 'user', content: 'Can I get a quote? v@x.com' }], null, {
    capture_lead: async (i) => { lead = i; return 'Saved'; }, show_booking: async () => 'Shown',
  }, fake);
  assert.equal(lead.email, 'v@x.com');
  assert.ok(out.lead && out.booking);
  assert.equal(out.text, 'Let me pass that on.\n\nDone! The team will be in touch.');
  assert.equal(calls[1].messages.at(-1).content[0].type, 'tool_result');
  assert.equal(out.usage.input, 22);
});

test('prompt is capped no matter how much is saved', () => {
  const big = { ...agent, settings: cleanSettings({ business_name: 'Big', knowledge: 'k'.repeat(20000), about: 'a'.repeat(4000), faqs: Array.from({ length: 60 }, (_, i) => ({ q: 'q'.repeat(300) + i, a: 'a'.repeat(2000) })) }) };
  assert.equal(big.settings.faqs.length, 40);
  assert.equal(big.settings.faqs[0].a.length, 800);
  const sys = systemPrompt(big, null);
  assert.ok(sys[0].text.length < 45000, `prompt too long: ${sys[0].text.length}`);
});

test('only allowed models run', async () => {
  const { modelFor } = await import('../lib/agent.js');
  assert.equal(modelFor({ model: 'claude-opus-5-5' }), 'claude-haiku-5-5');
  assert.equal(modelFor({ model: null }), 'claude-haiku-5-5');
});

test('chat passes are bound to agent, IP and time', async () => {
  process.env.CMS_SESSION_SECRET = 'test-secret';
  const { mintPass, checkPass } = await import('../lib/agent.js');
  const pass = mintPass(agent, 'ip1');
  assert.ok(checkPass(pass, agent, 'ip1'));
  assert.ok(!checkPass(pass, agent, 'ip2'));
  assert.ok(!checkPass(pass, { ...agent, key: 'other' }, 'ip1'));
  assert.ok(!checkPass(pass.slice(0, -2) + 'xx', agent, 'ip1'));
  assert.ok(!checkPass('garbage', agent, 'ip1'));
});

test('no human check unless Turnstile keys are set', async () => {
  const { challengeOn } = await import('../lib/agent.js');
  delete process.env.TURNSTILE_SITE_KEY; delete process.env.TURNSTILE_SECRET_KEY;
  assert.equal(challengeOn(agent), false);
  process.env.TURNSTILE_SITE_KEY = 's'; process.env.TURNSTILE_SECRET_KEY = 'k';
  assert.equal(challengeOn(agent), true);
  assert.equal(challengeOn({ ...agent, challenge: false }), false);
  delete process.env.TURNSTILE_SITE_KEY; delete process.env.TURNSTILE_SECRET_KEY;
});

test('usage cost uses Haiku 5.5 list prices', async () => {
  const { usageCost } = await import('../lib/agent.js');
  const c = usageCost([{ input_tokens: 1_000_000, output_tokens: 1_000_000, cache_write_tokens: 0, cache_read_tokens: 1_000_000 }]);
  assert.equal(c.usd, 0.61);
});

test('rate sources are limited to allowed hosts and editors cannot add them', async () => {
  const { cleanRateSources } = await import('../lib/agent.js');
  const r = cleanRateSources([{ name: 'Hotel E', url: 'https://hotelesantarosa.com/rooms.md?x=1' }, { name: 'Evil', url: 'https://evil.com/rooms.md' }, { name: 'Local', url: 'http://arthousesantarosa.com/Accommodations.md' }, { name: 'Page', url: 'https://hotelesantarosa.com/wp-admin' }]);
  assert.deepEqual(r, [{ name: 'Hotel E', url: 'https://hotelesantarosa.com/rooms.md' }]);
});

test('stay dates are validated', async () => {
  const { stayQuery } = await import('../lib/agent.js');
  assert.equal(String(stayQuery({ checkin: '2026-12-11', checkout: '2026-12-13', adults: 2 }, '2026-11-28')), 'checkin=2026-12-11&checkout=2026-12-13&adults=2');
  assert.throws(() => stayQuery({ checkin: '2026-11-01', checkout: '2026-11-03' }, '2026-11-28'));
  assert.throws(() => stayQuery({ checkin: '2026-12-11', checkout: '2026-12-10' }, '2026-11-28'));
  assert.throws(() => stayQuery({ checkin: '2026-12-01', checkout: '2027-01-15' }, '2026-11-28'));
  assert.equal(String(stayQuery({}, '2026-11-28')), 'adults=2');
});

test('check_rates tool fetches the trimmed rate page', async () => {
  const { tools: t, runTurn: run } = await import('../lib/agent.js');
  const hotel = { ...agent, settings: cleanSettings({ business_name: 'Stay', rate_sources: [{ name: 'Hotel E', url: 'https://hotelesantarosa.com/rooms.md' }] }) };
  assert.ok(t(hotel).some((x) => x.name === 'check_rates'));
  assert.ok(systemPrompt(hotel, null).some((b) => b.text.startsWith('Today is')));
  let seen;
  const fake = async (req) => req.messages.length === 1
    ? { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'r1', name: 'check_rates', input: { hotel: 'Hotel E' } }] }
    : (seen = req.messages.at(-1).content[0].content, { stop_reason: 'end_turn', content: [{ type: 'text', text: 'From $120.' }] });
  await run(hotel, [{ role: 'user', content: 'rates?' }], null, { check_rates: async (src) => `ok ${src.url}` }, fake);
  assert.equal(seen, 'ok https://hotelesantarosa.com/rooms.md');
});

test('thinking is off by default so short replies are not empty', async () => {
  const { thinkingParam } = await import('../lib/agent.js');
  assert.deepEqual(thinkingParam(), { thinking: { type: 'disabled' } });
});

test('stays default to 2 adults and rate-page links never reach visitors', async () => {
  const { stayQuery, scrubRateLinks, cleanRateSources } = await import('../lib/agent.js');
  assert.equal(stayQuery({ checkin: '2026-12-11', checkout: '2026-12-13' }, '2026-11-28').get('adults'), '2');
  assert.equal(stayQuery({}, '2026-11-28').get('adults'), '2');
  const src = cleanRateSources([{ name: 'Hotel E', url: 'https://hotelesantarosa.com/rooms.md', book: 'https://hotelesantarosa.com/rooms/' }]);
  assert.equal(src[0].book, 'https://hotelesantarosa.com/rooms/');
  const t = scrubRateLinks('See https://stay.hotelesantarosa.com/?checkin=2026-12-11&adults=2 or https://hotelesantarosa.com/rooms/#/hotele/DLXK/?startDate=2026-12-11', src);
  assert.ok(!t.includes('stay.hotelesantarosa.com'));
  assert.ok(t.includes('https://hotelesantarosa.com/rooms/#/hotele/DLXK/'));
});

test('booking links with a wrong room code fall back to the full room list', async () => {
  const { scrubRateLinks, cleanRateSources } = await import('../lib/agent.js');
  const src = cleanRateSources([
    { name: 'Hotel E', url: 'https://hotelesantarosa.com/rooms.md', book: 'https://hotelesantarosa.com/rooms/', codes: ['DLXQ', 'DQADA', 'STDKNG', 'DLXK', 'PREK'] },
    { name: 'Art House', url: 'https://arthousesantarosa.com/Accommodations.md', book: 'https://arthousesantarosa.com/Accommodations/', codes: ['CQ', 'DQ', 'CK', 'STKUM', 'STKU', 'AKCM', 'AKC', 'AKG'] },
  ]);
  const ok = 'https://hotelesantarosa.com/rooms/#/hotele/DLXK/?startDate=2026-12-18&endDate=2026-12-20&adults=2';
  assert.equal(scrubRateLinks(ok, src), ok);
  assert.equal(scrubRateLinks('https://hotelesantarosa.com/rooms/#/hotele/CK/?startDate=2026-12-18', src), 'https://hotelesantarosa.com/rooms/#/hotele/?startDate=2026-12-18');
  assert.equal(scrubRateLinks('https://arthousesantarosa.com/Accommodations/#/arthouse/STUDIO/?adults=2', src), 'https://arthousesantarosa.com/Accommodations/#/arthouse/?adults=2');
  const ah = 'https://arthousesantarosa.com/Accommodations/#/arthouse/AKG/?adults=2';
  assert.equal(scrubRateLinks(ah, src), ah);
});

test('rate pages on the booking domain keep booking links and drop agent-only links', async () => {
  const { fetchRates, scrubRateLinks, cleanRateSources } = await import('../lib/agent.js');
  const [src] = cleanRateSources([{ name: 'Hotel E', url: 'https://hotelesantarosa.com/rooms.md', book: 'https://hotelesantarosa.com/rooms/', codes: ['DLXQ'] }]);
  const book = 'https://hotelesantarosa.com/rooms/#/hotele/DLXQ/?startDate=2027-01-08&endDate=2027-01-10&adults=2';
  const quote = 'https://hotelesantarosa.com/rooms/?checkin=2027-01-08&checkout=2027-01-10';
  let asked;
  const md = `## This stay\n\n- Deluxe Queen: $380.66. [Book](<${book}>)\n- Quote: ${quote}\n`;
  const checkin = new Date(Date.now() + 14 * 86400_000).toISOString().slice(0, 10), checkout = new Date(Date.now() + 16 * 86400_000).toISOString().slice(0, 10);
  const out = await fetchRates(src, { hotel: 'Hotel E', checkin, checkout }, async (u) => { asked = u; return new Response(md); });
  assert.equal(asked, `https://hotelesantarosa.com/rooms.md?checkin=${checkin}&checkout=${checkout}&adults=2`);
  assert.ok(out.includes(book) && out.includes('$380.66') && !out.includes(quote));
  assert.equal(scrubRateLinks(book, [src]), book);
  for (const l of [quote, 'https://hotelesantarosa.com/rooms.md', 'https://hotelesantarosa.com/rooms.md?checkin=2027-01-08']) assert.equal(scrubRateLinks(l, [src]), src.book);
});
