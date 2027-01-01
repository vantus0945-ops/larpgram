// Shared visuals: who has the mod, what their profile shows, and what they send each other.
// Nothing here touches Telegram balances or gifts.

// Everyone is known by the username they proved to own: t.me does not tell ids, so an id could only be taken on trust.
const LIMITS = { profile: 256 * 1024, event: 16 * 1024, inbox: 200, perHour: 60, ids: 50, claims: 10, claimAge: 600, session: 365 * 86400, reason: 200, appeal: 500, sound: 900_000, state: 1_800_000, linkAge: 600, tries: 20, held: 30 * 86400 }
const enc = new TextEncoder()

export const schema = `
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, consent INTEGER NOT NULL DEFAULT 0, badge INTEGER NOT NULL DEFAULT 1, supporter INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0, profile TEXT);
CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS claims (hash TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL, ip TEXT NOT NULL, date INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS events (id TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, date INTEGER NOT NULL, payload TEXT, PRIMARY KEY (sender, id));
CREATE TABLE IF NOT EXISTS bans (name TEXT PRIMARY KEY, person TEXT NOT NULL, reason TEXT NOT NULL, date INTEGER NOT NULL, until INTEGER NOT NULL, appeal TEXT);
CREATE TABLE IF NOT EXISTS ban_ids (id TEXT PRIMARY KEY, person TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ban_sound (one INTEGER PRIMARY KEY, sound TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS marks (name TEXT PRIMARY KEY, person TEXT NOT NULL, mark TEXT NOT NULL, date INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS states (user TEXT PRIMARY KEY, version INTEGER NOT NULL, state TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS links (hash TEXT PRIMARY KEY, user TEXT NOT NULL UNIQUE, date INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tries (ip TEXT NOT NULL, date INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS acks (sender TEXT NOT NULL, id TEXT NOT NULL, session TEXT NOT NULL, PRIMARY KEY (sender, id, session));
CREATE INDEX IF NOT EXISTS inbox ON events (recipient, date);
`

// Given by hand by the owner. They are only pictures: rights come from OWNER_NAME alone.
const MARKS = ['supporter', 'owner', 'telegram']
// People who work on Telegram, by their public usernames. The mark says so and that they have nothing to do with the mod,
// so it is the only one that shows without the person having the mod. The owner can take it off or give it to others.
const TEAM = ['monk', 'levlam', 'preston', 'drklo', 'laktyushin']

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('')

const sha256 = async (text) => hex(await crypto.subtle.digest('SHA-256', enc.encode(text)))
const random = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)))

/// The "about" text that t.me shows to everyone, or null.
export async function publicAbout(name) {
  const response = await fetch(`https://t.me/${name}?t=${random(4)}`, { cf: { cacheTtl: 0 }, headers: { 'cache-control': 'no-cache' } })
  if (!response.ok) return null
  return /<meta property="og:description" content="([^"]*)"/.exec(await response.text())?.[1] ?? null
}

// Without letters and digits that look alike. 256 is a multiple of 32, so every character is equally likely.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const linkCode = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => ALPHABET[b % 32]).join('')

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
const fail = (status, error) => reply({ error }, status)
const isAccount = (v) => typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v)
const isId = (v) => typeof v === 'string' && /^[a-z][a-z0-9_]{2,31}$/.test(v)

/// Names of the gift collections by the id of the gift, for those newer than the list inside the app.
export async function publicNames() {
  const response = await fetch('https://api.changes.tg/ids', { cf: { cacheTtl: 1800, cacheEverything: true }, headers: { 'user-agent': 'Mozilla/5.0' } })
  return response.ok ? response.json() : {}
}

/// A message from the bot to the owner, who gets it with the app closed. Nothing is sent until both secrets are set.
export async function tellOwner(env, text) {
  if (!env.BOT_TOKEN || !env.OWNER_ID) return
  const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(5000),
    body: JSON.stringify({ chat_id: env.OWNER_ID, text, link_preview_options: { is_disabled: true } }),
  })
  if (!response.ok) console.error('sendMessage', response.status)
}

/// `sql(query, ...args)` returns an array of rows.
export async function handle(request, sql, env, now = Math.floor(Date.now() / 1000), about = publicAbout, names = publicNames, tell = tellOwner) {
  const url = new URL(request.url)
  const route = `${request.method} ${url.pathname}`
  let body = {}
  if (request.method === 'POST') {
    const text = await request.text()
    if (text.length > (['/link', '/state'].includes(url.pathname) ? LIMITS.state : url.pathname === '/sound' ? LIMITS.sound : LIMITS.profile) + 4096) return fail(413, 'too_large')
    try { body = JSON.parse(text) } catch { return fail(400, 'bad_json') }
    if (!body || typeof body !== 'object') return fail(400, 'bad_json')
  }

  // 1. The app asks for a code and puts it into the public "about" text of the account.
  if (route === 'POST /claim') {
    if (!isId(body.name)) return fail(400, 'bad_name')
    const ip = request.headers.get('cf-connecting-ip') ?? ''
    sql('DELETE FROM claims WHERE date < ?', now - 3600)
    if (sql('SELECT COUNT(*) AS n FROM claims WHERE ip = ?', ip)[0].n >= LIMITS.claims) return fail(429, 'too_many')
    // Everyone sees the code; only who asked for it has the claim.
    const claim = random(32), code = `mod-${random(8)}`
    sql('INSERT INTO claims (hash, name, code, ip, date) VALUES (?, ?, ?, ?, ?)', await sha256(claim), body.name, code, ip, now)
    return reply({ claim, code })
  }
  // 2. The server reads the code there.
  if (route === 'POST /auth') {
    const hash = await sha256(String(body.claim ?? ''))
    const claim = sql('SELECT * FROM claims WHERE hash = ? AND date >= ? AND tries < 10', hash, now - LIMITS.claimAge)[0]
    if (!claim) return fail(401, 'bad_claim')
    sql('UPDATE claims SET tries = tries + 1 WHERE hash = ?', hash)
    const text = await about(claim.name)
    if (!text?.includes(claim.code)) return fail(409, 'not_seen')
    // Two answers at once must not open two sessions.
    if (!sql('DELETE FROM claims WHERE hash = ? RETURNING hash', hash).length) return fail(401, 'bad_claim')
    const token = random(32)
    // A username can change hands: the previous owner is out.
    sql('DELETE FROM sessions WHERE expires < ? OR user = ?', now, claim.name)
    sql('DELETE FROM states WHERE user = ?', claim.name)
    sql('DELETE FROM links WHERE user = ?', claim.name)
    sql('INSERT INTO sessions VALUES (?, ?, ?)', await sha256(token), claim.name, now + LIMITS.session)
    sql('INSERT OR IGNORE INTO users (id) VALUES (?)', claim.name)
    return reply({ token, id: claim.name })
  }

  // Another device of the same person: the code is shown on the one that is signed in.
  if (route === 'POST /link/claim') {
    const ip = request.headers.get('cf-connecting-ip') ?? ''
    sql('DELETE FROM tries WHERE date < ?', now - 3600)
    if (sql('SELECT COUNT(*) AS n FROM tries WHERE ip = ?', ip)[0].n >= LIMITS.tries) return fail(429, 'too_many')
    sql('INSERT INTO tries VALUES (?, ?)', ip, now)
    const hash = await sha256(String(body.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''))
    const link = sql('SELECT user FROM links WHERE hash = ? AND date >= ?', hash, now - LIMITS.linkAge)[0]
    if (!link) return fail(401, 'bad_code')
    // Signed in to another Telegram account there.
    if (!Array.isArray(body.names) || !body.names.includes(link.user)) return fail(409, 'other_account')
    if (!sql('DELETE FROM links WHERE hash = ? RETURNING hash', hash).length) return fail(401, 'bad_code')
    const token = random(32)
    sql('INSERT INTO sessions VALUES (?, ?, ?)', await sha256(token), link.user, now + LIMITS.session)
    return reply({ token, id: link.user })
  }

  if (route === 'GET /names') {
    const list = await names().catch(() => null)
    const valid = Object.entries(list ?? {}).filter(([id, name]) => /^\d{10,19}$/.test(id) && typeof name === 'string' && /^[\p{L}\p{N} .'’&-]{1,40}$/u.test(name))
    return reply({ names: Object.fromEntries(valid.slice(0, 2000)) })
  }

  const bearer = (request.headers.get('authorization') ?? '').replace(/^Bearer /, '')
  const device = await sha256(bearer)
  const session = sql('SELECT user FROM sessions WHERE hash = ? AND expires >= ?', device, now)[0]
  if (!session) return fail(401, 'bad_session')
  const me = session.user
  const isOwner = !!env.OWNER_NAME && me === env.OWNER_NAME
  // An empty mark takes the person off TEAM.
  const marks = () => new Map([...TEAM.map((name) => [name, 'telegram']), ...sql('SELECT name, mark FROM marks').map((row) => [row.name, row.mark])])
  const badge = (row, given = marks()) => {
    if (!row.badge) return null
    if (env.OWNER_NAME && row.id === env.OWNER_NAME) return 'owner'
    if (given.get(row.id)) return given.get(row.id)
    return row.supporter ? 'supporter' : 'member'
  }

  const putBan = (name, person, reason, date, until, appeal) => {
    sql('INSERT OR REPLACE INTO bans VALUES (?, ?, ?, ?, ?, ?)', name, person, reason, date, until, appeal)
    // The supporter mark stays: it was paid for, and comes back with the person.
    sql('UPDATE users SET consent = 0, profile = NULL, version = version + 1 WHERE id = ?', name)
    sql('DELETE FROM events WHERE recipient = ? OR sender = ?', name, name)
  }
  // The same account under a new username. The app tells its own id, so a lie can only ban the liar:
  // an id gets on the list from the owner alone and is never learned from a request.
  const account = request.headers.get('x-account')
  if (isAccount(account) && !isOwner && !sql('SELECT 1 AS x FROM bans WHERE name = ? AND (until = 0 OR until > ?)', me, now).length) {
    const same = sql('SELECT bans.* FROM bans JOIN ban_ids ON ban_ids.person = bans.person WHERE ban_ids.id = ? AND (until = 0 OR until > ?) LIMIT 1', account, now)[0]
    if (same) putBan(me, same.person, same.reason, same.date, same.until, same.appeal)
  }

  // Being asked says nothing about the visuals, so this works for everyone who signed in.
  const ban = sql('SELECT person, reason, date, until, appeal FROM bans WHERE name = ? AND (until = 0 OR until > ?)', me, now)[0]
  // Plays once on the screen that tells about the ban.
  const sound = () => reply({ sound: sql('SELECT sound FROM ban_sound')[0]?.sound ?? null })
  if (ban && !isOwner) {
    if (route === 'GET /sound') return sound()
    if (route !== 'POST /appeal') return reply({ error: 'banned', ban: { reason: ban.reason, date: ban.date, until: ban.until, appealed: ban.appeal !== null } }, 403)
    const text = typeof body.text === 'string' ? body.text.trim().slice(0, LIMITS.appeal) : ''
    if (!text) return fail(400, 'bad_appeal')
    // One for each ban.
    if (ban.appeal === null) {
      sql('UPDATE bans SET appeal = ? WHERE person = ?', text, ban.person)
      // The appeal is saved and the app shows it anyway.
      await tell(env, `Апелляция в Larpgram от @${ban.person}\n\n«${text}»\n\nЗабанен за: ${ban.reason}`).catch((error) => console.error('appeal', error.name))
    }
    return reply({ ok: true })
  }

  const devices = () => sql('SELECT COUNT(*) AS n FROM sessions WHERE user = ? AND expires >= ?', me, now)[0].n
  const isState = (v) => typeof v === 'string' && /^[A-Za-z0-9+/=]+$/.test(v)

  switch (route) {
    // The look itself, for the other devices of the same person only. It is here while there are any.
    case 'POST /link': {
      if (!isState(body.state)) return fail(400, 'bad_state')
      if (body.state.length > LIMITS.state) return fail(413, 'too_large')
      const code = linkCode()
      const hash = await sha256(code)
      const stored = sql('SELECT version FROM states WHERE user = ?', me)[0]
      // With devices already linked, what they agreed on stays; this one brings its changes the usual way.
      if (!stored || devices() < 2) sql('INSERT OR REPLACE INTO states VALUES (?, ?, ?)', me, (stored?.version ?? 0) + 1, body.state)
      sql('INSERT OR REPLACE INTO links VALUES (?, ?, ?)', hash, me, now)
      return reply({ code })
    }
    case 'GET /state': {
      const row = sql('SELECT version, state FROM states WHERE user = ?', me)[0]
      const count = devices()
      const waits = sql('SELECT 1 AS x FROM links WHERE user = ? AND date >= ?', me, now - LIMITS.linkAge).length > 0
      if (count < 2 && !waits) {
        sql('DELETE FROM states WHERE user = ?', me)
        sql('DELETE FROM links WHERE user = ?', me)
        return reply({ linked: false, devices: count, version: 0, state: null })
      }
      return reply({ linked: true, devices: count, version: row?.version ?? 0, state: row && String(row.version) !== url.searchParams.get('v') ? row.state : null })
    }
    case 'POST /state': {
      if (!isState(body.state) || !Number.isInteger(body.version)) return fail(400, 'bad_state')
      if (body.state.length > LIMITS.state) return fail(413, 'too_large')
      const updated = sql('UPDATE states SET version = version + 1, state = ? WHERE user = ? AND version = ? RETURNING version', body.state, me, body.version)[0]
      return updated ? reply({ version: updated.version }) : fail(409, 'changed')
    }
    case 'POST /unlink':
      sql('DELETE FROM sessions WHERE user = ? AND hash != ?', me, device)
      sql('DELETE FROM states WHERE user = ?', me)
      sql('DELETE FROM links WHERE user = ?', me)
      return reply({ ok: true })
    case 'GET /status':
      if (!isOwner) return reply({ ok: true, owner: false })
      // `now` shares the visuals at the moment, `all` has ever signed in; a supporter can be added without the mod.
      return reply({ ok: true, owner: true, people: {
        now: sql('SELECT COUNT(*) AS n FROM users WHERE consent = 1')[0].n,
        all: sql('SELECT COUNT(*) AS n FROM users WHERE supporter = 0 OR consent = 1 OR id IN (SELECT user FROM sessions)')[0].n,
      } })
    case 'GET /bans': {
      if (!isOwner) return fail(403, 'owner_only')
      const rows = sql('SELECT person, MIN(reason) AS reason, MIN(date) AS date, MIN(until) AS until, MIN(appeal) AS appeal FROM bans WHERE until = 0 OR until > ? GROUP BY person ORDER BY MIN(date) DESC LIMIT 500', now)
      return reply({ bans: rows })
    }
    case 'POST /ban': {
      if (!isOwner) return fail(403, 'owner_only')
      // All names of one person, so that another of them does not let the person back in.
      const names = Array.isArray(body.names) ? [...new Set(body.names.filter(isId))].slice(0, 20) : []
      const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, LIMITS.reason) : ''
      const until = body.until ?? 0
      if (!names.length || !reason || !Number.isInteger(until) || (until !== 0 && until <= now)) return fail(400, 'bad_ban')
      if (names.includes(me)) return fail(400, 'owner')
      for (const name of names) putBan(name, names[0], reason, now, until, null)
      if (isAccount(body.id)) sql('INSERT OR REPLACE INTO ban_ids VALUES (?, ?)', body.id, names[0])
      return reply({ ok: true })
    }
    case 'GET /sound':
      return isOwner ? sound() : fail(403, 'owner_only')
    case 'POST /sound': {
      if (!isOwner) return fail(403, 'owner_only')
      if (body.sound === null) {
        sql('DELETE FROM ban_sound')
        return reply({ ok: true })
      }
      if (!isState(body.sound)) return fail(400, 'bad_sound')
      if (body.sound.length > LIMITS.sound) return fail(413, 'too_large')
      sql('INSERT OR REPLACE INTO ban_sound VALUES (1, ?)', body.sound)
      return reply({ ok: true })
    }
    case 'POST /unban': {
      if (!isOwner) return fail(403, 'owner_only')
      if (!isId(body.person)) return fail(400, 'bad_name')
      sql('DELETE FROM bans WHERE person = ?', body.person)
      sql('DELETE FROM ban_ids WHERE person = ?', body.person)
      return reply({ ok: true })
    }
    case 'GET /marks': {
      if (!isOwner) return fail(403, 'owner_only')
      const people = new Map(TEAM.map((name) => [name, 'telegram']))
      for (const row of sql('SELECT name, person, mark FROM marks ORDER BY date')) {
        people.delete(row.name)
        if (row.mark) people.set(row.person, row.mark)
      }
      return reply({ marks: [...people].map(([person, mark]) => ({ person, mark })).reverse() })
    }
    case 'POST /mark': {
      if (!isOwner) return fail(403, 'owner_only')
      const names = Array.isArray(body.names) ? [...new Set(body.names.filter(isId))].slice(0, 20) : []
      if (!names.length || (body.mark !== '' && !MARKS.includes(body.mark))) return fail(400, 'bad_mark')
      if (names.includes(me)) return fail(400, 'owner')
      for (const name of names) {
        // Also the names this person had when the mark was given.
        for (const row of sql('SELECT person FROM marks WHERE name = ?', name)) sql('DELETE FROM marks WHERE person = ?', row.person)
        sql('DELETE FROM marks WHERE person = ?', name)
      }
      for (const name of names) {
        if (body.mark || TEAM.includes(name)) sql('INSERT OR REPLACE INTO marks VALUES (?, ?, ?, ?)', name, names[0], body.mark, now)
        sql('UPDATE users SET version = version + 1 WHERE id = ?', name)
      }
      return reply({ ok: true })
    }
    case 'POST /profile': {
      // Saying no takes everything of theirs off the server.
      if (body.consent !== true) {
        sql('UPDATE users SET consent = 0, profile = NULL, version = version + 1 WHERE id = ?', me)
        sql('DELETE FROM events WHERE recipient = ? OR sender = ?', me, me)
        return reply({ ok: true })
      }
      const profile = JSON.stringify(body.profile ?? {})
      if (profile.length > LIMITS.profile) return fail(413, 'too_large')
      sql('UPDATE users SET consent = 1, badge = ?, profile = ?, version = version + 1 WHERE id = ?', body.badge === false ? 0 : 1, profile, me)
      return reply({ ok: true, badge: badge(sql('SELECT * FROM users WHERE id = ?', me)[0]) })
    }
    case 'GET /badges': {
      // The whole list, so that nobody has to tell us whom they talk to.
      const rows = sql('SELECT id, badge, supporter FROM users WHERE badge = 1 AND consent = 1 LIMIT 20000')
      const given = marks()
      // Whoever has the mod decides about the mark, the team of Telegram too.
      const hidden = new Set(sql('SELECT id FROM users WHERE badge = 0 AND consent = 1').map((row) => row.id))
      const badges = Object.fromEntries([...given].filter(([name, mark]) => mark === 'telegram' && !hidden.has(name)))
      for (const row of rows) badges[row.id] = badge(row, given)
      return reply({ badges })
    }
    case 'POST /profiles': {
      const ids = Array.isArray(body.ids) ? body.ids.filter(isId).slice(0, LIMITS.ids) : []
      if (!sql('SELECT consent FROM users WHERE id = ?', me)[0]?.consent || !ids.length) return reply({ profiles: [] })
      const given = marks()
      const rows = sql(`SELECT * FROM users WHERE consent = 1 AND id IN (${ids.map(() => '?').join(',')})`, ...ids)
      return reply({ profiles: rows.map((row) => ({ id: row.id, version: row.version, badge: badge(row, given), profile: body.known?.[row.id] === row.version ? null : JSON.parse(row.profile ?? '{}') })) })
    }
    case 'POST /send': {
      const { id, to, payload } = body
      if (typeof id !== 'string' || !/^[\w-]{8,64}$/.test(id) || !isId(to) || to === me || !payload || typeof payload !== 'object') return fail(400, 'bad_event')
      const text = JSON.stringify(payload)
      if (text.length > LIMITS.event) return fail(413, 'too_large')
      const consents = sql('SELECT id FROM users WHERE consent = 1 AND id IN (?, ?)', me, to)
      if (consents.length !== 2) return reply({ delivered: false })
      if (sql('SELECT 1 AS x FROM events WHERE sender = ? AND id = ?', me, id).length) return reply({ delivered: true })
      if (sql('SELECT COUNT(*) AS n FROM events WHERE sender = ? AND date > ?', me, now - 3600)[0].n >= LIMITS.perHour) return fail(429, 'too_many')
      if (sql('SELECT COUNT(*) AS n FROM events WHERE recipient = ? AND payload IS NOT NULL AND NOT EXISTS (SELECT 1 FROM acks WHERE acks.sender = events.sender AND acks.id = events.id)', to)[0].n >= LIMITS.inbox) return fail(429, 'inbox_full')
      sql('INSERT INTO events VALUES (?, ?, ?, ?, ?)', id, me, to, now, text)
      return reply({ delivered: true })
    }
    case 'GET /inbox': {
      const rows = sql('SELECT * FROM events WHERE recipient = ? AND payload IS NOT NULL AND NOT EXISTS (SELECT 1 FROM acks WHERE acks.sender = events.sender AND acks.id = events.id AND acks.session = ?) ORDER BY date, rowid LIMIT 50', me, device)
      return reply({ events: rows.map((row) => ({ id: row.id, from: row.sender, date: row.date, payload: JSON.parse(row.payload) })) })
    }
    case 'POST /ack': {
      // The row stays for a week without its contents, so that a repeated send is not delivered twice.
      for (const item of (Array.isArray(body.events) ? body.events : []).slice(0, 50)) {
        const key = [String(item?.from), String(item?.id)]
        if (!sql('SELECT 1 AS x FROM events WHERE recipient = ? AND sender = ? AND id = ?', me, ...key).length) continue
        sql('INSERT OR IGNORE INTO acks VALUES (?, ?, ?)', ...key, device)
        // Every device puts it into its own chat.
        const left = sql('SELECT 1 AS x FROM sessions WHERE user = ? AND expires >= ? AND hash NOT IN (SELECT session FROM acks WHERE sender = ? AND id = ?) LIMIT 1', me, now, ...key)
        if (!left.length) sql('UPDATE events SET payload = NULL WHERE recipient = ? AND sender = ? AND id = ?', me, ...key)
      }
      // A device that is never opened again does not hold them forever.
      sql('UPDATE events SET payload = NULL WHERE recipient = ? AND date < ? AND EXISTS (SELECT 1 FROM acks WHERE acks.sender = events.sender AND acks.id = events.id)', me, now - LIMITS.held)
      sql('DELETE FROM events WHERE payload IS NULL AND date < ?', now - 7 * 86400)
      sql('DELETE FROM acks WHERE NOT EXISTS (SELECT 1 FROM events WHERE events.sender = acks.sender AND events.id = acks.id)')
      return reply({ ok: true })
    }
    case 'POST /supporter': {
      if (!isOwner) return fail(403, 'owner_only')
      if (!isId(body.id)) return fail(400, 'bad_id')
      sql('INSERT OR IGNORE INTO users (id) VALUES (?)', body.id)
      sql('UPDATE users SET supporter = ?, version = version + 1 WHERE id = ?', body.on === false ? 0 : 1, body.id)
      return reply({ ok: true })
    }
  }
  return fail(404, 'not_found')
}
