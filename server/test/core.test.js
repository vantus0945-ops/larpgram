import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { handle, schema } from '../src/core.js'

const env = { OWNER_NAME: 'user1' }
const now = 1_800_000_000
const team = Object.fromEntries(['monk', 'levlam', 'preston', 'drklo', 'laktyushin'].map((name) => [name, 'telegram']))

function hub() {
  const db = new DatabaseSync(':memory:')
  db.exec(schema)
  const sql = (q, ...a) => db.prepare(q).all(...a)
  const pages = {}, told = []
  const tell = async (_, text) => { told.push(text); throw new Error('the bot is down') }
  const call = async (path, body, token, at = now, account = '') => {
    const r = await handle(new Request('https://x' + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { authorization: `Bearer ${token}`, 'cf-connecting-ip': body?.name ?? '', 'x-account': account } }), sql, env, at, async (name) => pages[name] ?? null, undefined, tell)
    return { status: r.status, ...(await r.json()) }
  }
  const login = async (name, consent = true) => {
    const { claim, code } = await call('/claim', { name })
    pages[name] = `hello ${code}`
    const { token } = await call('/auth', { claim })
    if (consent) await call('/profile', { consent: true, profile: { n: name } }, token)
    return token
  }
  return { call, login, pages, told }
}

test('a session opens only for who put the code on the page', async () => {
  const { call, login, pages } = hub()
  const mine = await call('/claim', { name: 'alice' })
  const other = await call('/claim', { name: 'alice' })
  assert.equal((await call('/auth', { claim: mine.claim })).status, 409)
  pages.alice = mine.code
  assert.equal((await call('/auth', { claim: other.claim })).status, 409)
  assert.equal((await call('/auth', { claim: mine.code })).status, 401)
  const { token, id } = await call('/auth', { claim: mine.claim })
  assert.equal(id, 'alice')
  assert.equal((await call('/auth', { claim: mine.claim })).status, 401)
  assert.equal((await call('/inbox', null, token)).status, 200)
  const again = await login('alice')
  assert.equal((await call('/inbox', null, token)).status, 401)
  assert.equal((await call('/inbox', null, again)).status, 200)
  const late = await call('/claim', { name: 'bob' })
  pages.bob = late.code
  assert.equal((await call('/auth', { claim: late.claim }, null, now + 700)).status, 401)
  assert.equal((await call('/claim', { name: '../x' })).status, 400)
  assert.equal((await call('/inbox', null, 'nope')).status, 401)
})

test('badges come from the server', async () => {
  const { call, login } = hub()
  const [owner, a, b] = [await login('user1'), await login('user2'), await login('user3')]
  assert.equal((await call('/supporter', { id: 'user3' }, a)).status, 403)
  await call('/supporter', { id: 'user3' }, owner)
  await call('/profile', { consent: true, profile: { badge: 'owner' } }, a)
  const of = async (ids) => Object.fromEntries((await call('/profiles', { ids }, b)).profiles.map((p) => [p.id, p.badge]))
  assert.deepEqual(await of(['user1', 'user2', 'user3', 'user9']), { user1: 'owner', user2: 'member', user3: 'supporter' })
  await call('/profile', { consent: true, badge: false }, a)
  assert.deepEqual(await of(['user2']), { user2: null })
  await login('user4', false)
  assert.deepEqual((await call('/badges', null, b)).badges, { ...team, user1: 'owner', user3: 'supporter' })
})

test('a known version is not sent again', async () => {
  const { call, login } = hub()
  const [a] = [await login('user2'), await login('user3')]
  const [p] = (await call('/profiles', { ids: ['user3'] }, a)).profiles
  assert.deepEqual(p.profile, { n: 'user3' })
  assert.equal((await call('/profiles', { ids: ['user3'], known: { user3: p.version } }, a)).profiles[0].profile, null)
})

test('events arrive once, with the true sender, and only by consent', async () => {
  const { call, login } = hub()
  const [a, b, c] = [await login('user2'), await login('user3'), await login('user4', false)]
  const event = { id: 'event-0001', to: 'user3', from: 'user1', payload: { grams: 'user5' } }
  assert.equal((await call('/send', event, a)).delivered, true)
  assert.equal((await call('/send', event, a)).delivered, true)
  const { events } = await call('/inbox', null, b)
  assert.equal(events.length, 1)
  assert.equal(events[0].from, 'user2')
  await call('/ack', { events }, c)
  assert.equal((await call('/inbox', null, b)).events.length, 1)
  await call('/ack', { events }, b)
  await call('/send', event, a)
  assert.equal((await call('/inbox', null, b)).events.length, 0)
  assert.equal((await call('/send', { ...event, id: 'event-0002', to: 'user4' }, a)).delivered, false)
  assert.equal((await call('/send', { ...event, id: 'event-0003' }, c)).delivered, false)
  assert.deepEqual((await call('/profiles', { ids: ['user2'] }, c)).profiles, [])
})

test('withdrawing consent clears the user', async () => {
  const { call, login } = hub()
  const [a, b] = [await login('user2'), await login('user3')]
  await call('/send', { id: 'event-0001', to: 'user3', payload: { x: 1 } }, a)
  await call('/profile', { consent: false }, b)
  assert.equal((await call('/inbox', null, b)).events.length, 0)
  assert.deepEqual((await call('/profiles', { ids: ['user3'] }, a)).profiles, [])
})

test('limits', async () => {
  const { call, login } = hub()
  const [a] = [await login('user2'), await login('user3')]
  for (let i = 0; i < 60; i++) assert.equal((await call('/send', { id: `event-${1000 + i}`, to: 'user3', payload: { i } }, a)).status, 200)
  assert.equal((await call('/send', { id: 'event-9999', to: 'user3', payload: { x: 1 } }, a)).status, 429)
  assert.equal((await call('/profile', { consent: true, profile: 'x'.repeat(257 * 1024) }, a)).status, 413)
})

test('a ban hides the person, tells the reason and can be appealed and lifted', async () => {
  const { call, login, told } = hub()
  const [owner, a, b] = [await login('user1'), await login('user2'), await login('user3')]
  await call('/supporter', { id: 'user2' }, owner)
  const ban = { names: ['user2', 'second'], reason: 'spam', until: 0 }
  assert.equal((await call('/ban', { ...ban, names: ['user3'] }, a)).status, 403)
  assert.equal((await call('/bans', null, a)).status, 403)
  assert.equal((await call('/unban', { person: 'user2' }, b)).status, 403)
  assert.equal((await call('/ban', { ...ban, names: ['user2', 'user1'] }, owner)).status, 400)
  assert.equal((await call('/ban', { ...ban, reason: ' ' }, owner)).status, 400)
  assert.equal((await call('/status', null, a)).status, 200)
  await call('/send', { id: 'event-0001', to: 'user3', payload: { x: 1 } }, a)
  assert.equal((await call('/ban', ban, owner)).status, 200)

  const refused = await call('/status', null, a)
  assert.equal(refused.status, 403)
  assert.deepEqual(refused.ban, { reason: 'spam', date: now, until: 0, appealed: false })
  assert.equal((await call('/profile', { consent: true, profile: {} }, a)).status, 403)
  assert.equal((await call('/send', { id: 'event-0002', to: 'user3', payload: { x: 1 } }, a)).status, 403)
  assert.equal((await call('/inbox', null, b)).events.length, 0)
  assert.equal((await call('/badges', null, b)).badges.user2, undefined)
  assert.deepEqual((await call('/profiles', { ids: ['user2'] }, b)).profiles, [])
  assert.equal((await call('/send', { id: 'event-0003', to: 'user2', payload: { x: 1 } }, b)).delivered, false)

  // Signing in again, or with the other name, does not help.
  const again = await login('user2'), other = await login('second')
  assert.equal((await call('/status', null, again)).status, 403)
  assert.equal((await call('/status', null, other)).status, 403)

  assert.equal((await call('/appeal', { text: ' ' }, again)).status, 400)
  assert.equal((await call('/appeal', { text: 'sorry' }, again)).status, 200)
  await call('/appeal', { text: 'again' }, other)
  // The owner hears about it once, and a silent bot does not lose the appeal.
  assert.equal(told.length, 1)
  assert.match(told[0], /@user2[^]*«sorry»[^]*spam/)
  assert.equal((await call('/status', null, other)).ban.appealed, true)
  assert.deepEqual((await call('/bans', null, owner)).bans, [{ person: 'user2', reason: 'spam', date: now, until: 0, appeal: 'sorry' }])

  await call('/unban', { person: 'user2' }, owner)
  assert.equal((await call('/status', null, other)).status, 200)
  assert.equal((await call('/profile', { consent: true, profile: {} }, again)).badge, 'supporter')
})

test('a ban holds on the account under a new username', async () => {
  const { call, login } = hub()
  const owner = await login('user1'), old = await login('user2'), other = await login('user3')
  await call('/ban', { names: ['user2'], reason: 'scam', until: 0, id: '777' }, owner)
  const fresh = await login('fresh')
  assert.equal((await call('/status', null, fresh)).status, 200)
  const refused = await call('/status', null, fresh, now, '777')
  assert.equal(refused.status, 403)
  assert.equal(refused.ban.reason, 'scam')
  // Now the new name is banned too, and its look is gone; still one person in the list.
  assert.equal((await call('/status', null, fresh)).status, 403)
  assert.equal((await call('/badges', null, other)).badges.fresh, undefined)
  assert.equal((await call('/bans', null, owner)).bans.length, 1)
  assert.equal((await call('/status', null, other, now, '778')).status, 200)
  assert.equal((await call('/status', null, owner, now, '777')).status, 200)
  // A banned person who names somebody else's id does not get that account banned.
  assert.equal((await call('/status', null, old, now, '778')).status, 403)
  assert.equal((await call('/status', null, other, now, '778')).status, 200)
  await call('/unban', { person: 'user2' }, owner)
  for (const token of [old, fresh]) assert.equal((await call('/status', null, token, now, '777')).status, 200)
  await call('/ban', { names: ['user2'], reason: 'x', until: now + 100, id: '777' }, owner)
  assert.equal((await call('/status', null, fresh, now + 100, '777')).status, 200)
})

test('the owner sets the sound of a ban and only the banned get it', async () => {
  const { call, login } = hub()
  const owner = await login('user1'), a = await login('user2'), b = await login('user3')
  await call('/ban', { names: ['user2'], reason: 'x', until: 0 }, owner)
  assert.equal((await call('/sound', null, a)).sound, null)
  assert.equal((await call('/sound', { sound: 'AAAA' }, b)).status, 403)
  assert.equal((await call('/sound', { sound: 'AAAA' }, a)).status, 403)
  assert.equal((await call('/sound', { sound: 'not base64!' }, owner)).status, 400)
  assert.equal((await call('/sound', { sound: 'A'.repeat(900_001) }, owner)).status, 413)
  const big = 'A'.repeat(900_000)
  assert.equal((await call('/sound', { sound: big }, owner)).status, 200)
  assert.equal((await call('/sound', null, a)).sound, big)
  assert.equal((await call('/sound', null, b)).status, 403)
  await call('/sound', { sound: 'BBBB' }, owner)
  assert.equal((await call('/sound', null, a)).sound, 'BBBB')
  await call('/sound', { sound: null }, owner)
  assert.equal((await call('/sound', null, owner)).sound, null)
})

test('a ban for a time ends by itself', async () => {
  const { call, login } = hub()
  const [owner, a] = [await login('user1'), await login('user2')]
  assert.equal((await call('/ban', { names: ['user2'], reason: 'x', until: now }, owner)).status, 400)
  await call('/ban', { names: ['user2'], reason: 'x', until: now + 100 }, owner)
  assert.equal((await call('/status', null, a, now + 99)).status, 403)
  assert.equal((await call('/status', null, a, now + 100)).status, 200)
  assert.deepEqual((await call('/bans', null, owner, now + 100)).bans, [])
})

test('the owner gives marks, and nobody else does', async () => {
  const { call, login } = hub()
  const owner = await login('user1'), a = await login('user2'), b = await login('user3', false)
  const badges = async () => (await call('/badges', null, a)).badges
  assert.equal((await call('/mark', { names: ['user2'], mark: 'owner' }, a)).status, 403)
  assert.equal((await call('/marks', null, a)).status, 403)
  assert.equal((await call('/mark', { names: ['user2'], mark: 'king' }, owner)).status, 400)
  assert.equal((await call('/mark', { names: ['user1'], mark: 'supporter' }, owner)).status, 400)
  assert.deepEqual(await badges(), { ...team, user1: 'owner', user2: 'member' })

  await call('/mark', { names: ['user2', 'second'], mark: 'supporter' }, owner)
  assert.equal((await badges()).user2, 'supporter')
  await call('/mark', { names: ['user2', 'second'], mark: 'owner' }, owner)
  assert.equal((await badges()).user2, 'owner')
  assert.equal((await call('/status', null, a)).owner, false)
  assert.equal((await call('/ban', { names: ['user3'], reason: 'x' }, a)).status, 403)
  assert.deepEqual((await call('/marks', null, owner)).marks[0], { person: 'user2', mark: 'owner' })

  // Without the visuals turned on there is nothing to show, except for the team of Telegram.
  await call('/mark', { names: ['user3'], mark: 'supporter' }, owner)
  assert.equal((await badges()).user3, undefined)
  await call('/profile', { consent: true, profile: {} }, b)
  assert.equal((await badges()).user3, 'supporter')
  await call('/mark', { names: ['someone'], mark: 'telegram' }, owner)
  assert.equal((await badges()).someone, 'telegram')

  const c = await login('someone')
  assert.equal((await badges()).someone, 'telegram')
  await call('/profile', { consent: true, badge: false, profile: {} }, c)
  assert.equal((await badges()).someone, undefined)

  // Any of the names takes it off.
  await call('/mark', { names: ['second'], mark: '' }, owner)
  await call('/mark', { names: ['monk'], mark: '' }, owner)
  assert.equal((await badges()).user2, 'member')
  assert.equal((await badges()).monk, undefined)
  assert.ok(!(await call('/marks', null, owner)).marks.some((x) => x.person === 'monk' || x.person === 'user2'))
  await call('/mark', { names: ['monk'], mark: 'telegram' }, owner)
  assert.equal((await badges()).monk, 'telegram')
})

test('a second device is linked by a code and shares the look', async () => {
  const { call, login } = hub()
  const phone = await login('alice')
  await login('bob')
  assert.equal((await call('/state', null, phone)).linked, false)
  const { code } = await call('/link', { state: 'QUFB' }, phone)
  assert.match(code, /^[A-Z2-9]{8}$/)
  assert.equal((await call('/link/claim', { code, names: ['bob'] })).error, 'other_account')
  assert.equal((await call('/link/claim', { code: 'AAAAAAAA', names: ['alice'] })).status, 401)
  assert.equal((await call('/link/claim', { code, names: ['alice'] }, null, now + 700)).status, 401)
  const mac = (await call('/link/claim', { code: ` ${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`, names: ['alicia', 'alice'] })).token
  assert.equal((await call('/link/claim', { code, names: ['alice'] })).status, 401)
  // The first device stays signed in.
  assert.equal((await call('/status', null, phone)).status, 200)
  assert.deepEqual(await call('/state', null, mac), { status: 200, linked: true, devices: 2, version: 1, state: 'QUFB' })
  assert.equal((await call('/state', { version: 1, state: 'QkJC' }, mac)).version, 2)
  assert.equal((await call('/state', { version: 1, state: 'Q0ND' }, phone)).status, 409)
  assert.equal((await call('/state?v=1', null, phone)).state, 'QkJC')
  assert.equal((await call('/state?v=2', null, phone)).state, null)
  // A code for a third device does not undo what the two agreed on.
  await call('/link', { state: 'RERE' }, phone)
  assert.equal((await call('/state?v=1', null, mac)).state, 'QkJC')
  await call('/unlink', {}, phone)
  assert.equal((await call('/state', null, mac)).status, 401)
  assert.equal((await call('/state', null, phone)).linked, false)
  assert.equal((await call('/state', { version: 2, state: 'QUFB' }, phone)).status, 409)
})

test('nobody else sees the look, and a new owner of the name does not get it', async () => {
  const { call, login } = hub()
  const first = await login('alice')
  const other = await login('bob')
  await call('/link', { state: 'QUFB' }, first)
  assert.equal((await call('/state', null, other)).state, null)
  assert.ok(!JSON.stringify(await call('/profiles', { ids: ['alice'] }, other)).includes('QUFB'))
  const next = await login('alice')
  assert.equal((await call('/state', null, next)).state, null)
  for (let i = 0; i < 25; i++) await call('/link/claim', { code: 'AAAAAAAA', names: ['alice'] })
  assert.equal((await call('/link/claim', { code: 'AAAAAAAA', names: ['alice'] })).status, 429)
})

test('every linked device gets a gift once', async () => {
  const { call, login } = hub()
  const phone = await login('alice')
  const friend = await login('bob')
  const { code } = await call('/link', { state: 'QUFB' }, phone)
  const mac = (await call('/link/claim', { code, names: ['alice'] })).token
  await call('/send', { id: 'event-0001', to: 'alice', payload: { grams: 1 } }, friend)
  const ack = { events: [{ id: 'event-0001', from: 'bob' }] }
  await call('/ack', ack, phone)
  await call('/ack', ack, friend)
  assert.equal((await call('/inbox', null, phone)).events.length, 0)
  assert.equal((await call('/inbox', null, mac)).events.length, 1)
  await call('/ack', ack, mac)
  assert.equal((await call('/inbox', null, mac)).events.length, 0)
  assert.equal((await call('/send', { id: 'event-0001', to: 'alice', payload: { grams: 1 } }, friend)).delivered, true)
  assert.equal((await call('/inbox', null, mac)).events.length, 0)
})

test('names of new collections come without a session, broken ones are dropped', async () => {
  const ask = async (names) => (await handle(new Request('https://x/names'), () => [], env, now, undefined, names)).json()
  assert.deepEqual(await ask(async () => ({ '5897607679345427347': 'Creamy Bowl', 1: 'Short', '5897607679345427348': '<b>', '5897607679345427349': 5 })), { names: { '5897607679345427347': 'Creamy Bowl' } })
  assert.deepEqual(await ask(async () => { throw new Error('down') }), { names: {} })
})

test('only the owner sees how many people there are', async () => {
  const { call, login } = hub()
  const [owner, a] = [await login('user1'), await login('user2')]
  await login('user3', false)
  await call('/supporter', { id: 'user9' }, owner)
  assert.deepEqual((await call('/status', null, owner)).people, { now: 2, all: 3 })
  assert.equal((await call('/status', null, a)).people, undefined)
  await call('/profile', { consent: false }, a)
  assert.deepEqual((await call('/status', null, owner)).people, { now: 1, all: 3 })
})
