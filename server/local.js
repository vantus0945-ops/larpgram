// A hub on this Mac for the simulator: `node local.js <my username> <friend username>`.
// Listens on 127.0.0.1 only and prints ready session tokens, so no bot is needed. Never deployed.
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes } from 'node:crypto'
import { handle, schema } from './src/core.js'
import { botSchema } from './src/bot.js'

const [owner, ...friends] = process.argv.slice(2)
const db = new DatabaseSync(':memory:')
db.exec(schema + botSchema)
const sql = (q, ...a) => db.prepare(q).all(...a)
for (const id of [owner, ...friends]) {
  const token = randomBytes(32).toString('hex')
  sql('INSERT INTO sessions VALUES (?, ?, ?)', createHash('sha256').update(token).digest('hex'), id, 4e9)
  sql('INSERT INTO users (id) VALUES (?)', id)
  console.log(id, token)
}
createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const r = await handle(new Request('http://localhost' + req.url, { method: req.method, headers: req.headers, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined }), sql, { OWNER_NAME: owner })
  console.log(req.method, req.url, r.status)
  res.writeHead(r.status, Object.fromEntries(r.headers)).end(await r.text())
}).listen(8799, '127.0.0.1')
