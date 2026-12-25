import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { schema } from '../src/core.js'
import { botSchema, handleUpdate } from '../src/bot.js'

function bot() {
  const db = new DatabaseSync(':memory:')
  db.exec(schema + botSchema)
  const sql = (q, ...a) => db.prepare(q).all(...a)
  const calls = []
  const send = (update) => handleUpdate(update, sql, { OWNER_ID: '1' }, async (method, params) => { calls.push([method, params]) }, 1000)
  const message = (id, extra) => send({ message: { from: { id, username: `User${id}` }, chat: { type: 'private' }, ...extra } })
  const supporter = (id) => sql('SELECT supporter FROM users WHERE id = ?', `user${id}`)[0]?.supporter
  return { sql, calls, send, message, supporter }
}
const payment = (charge, stars = 100, extra = {}) => ({ currency: 'XTR', invoice_payload: 'support', total_amount: stars, telegram_payment_charge_id: charge, ...extra })

test('an invoice is sent for the offered amounts only', async () => {
  const b = bot()
  await b.send({ callback_query: { id: 'q', from: { id: 5 }, data: 'stars:100' } })
  await b.send({ callback_query: { id: 'q', from: { id: 5 }, data: 'stars:1' } })
  const invoices = b.calls.filter(([m]) => m === 'sendInvoice')
  assert.equal(invoices.length, 1)
  assert.equal(invoices[0][1].currency, 'XTR')
  assert.equal(b.supporter(5), undefined)
})

test('checkout is confirmed only for our invoice', async () => {
  const b = bot()
  await b.send({ pre_checkout_query: { id: 'a', currency: 'XTR', invoice_payload: 'support', total_amount: 100 } })
  await b.send({ pre_checkout_query: { id: 'b', currency: 'XTR', invoice_payload: 'other', total_amount: 100 } })
  assert.deepEqual(b.calls.map(([, p]) => p.ok), [true, false])
})

test('payment gives the mark once, the last refund takes it', async () => {
  const b = bot()
  await b.message(5, { successful_payment: payment('c1') })
  await b.message(5, { successful_payment: payment('c1') })
  await b.message(5, { successful_payment: payment('c2') })
  assert.equal(b.sql('SELECT * FROM donations').length, 2)
  assert.equal(b.supporter(5), 1)
  await b.message(5, { refunded_payment: payment('c1') })
  assert.equal(b.supporter(5), 1)
  await b.message(5, { refunded_payment: payment('c2') })
  assert.equal(b.supporter(5), 0)
})

test('someone else\'s payment payload gives nothing', async () => {
  const b = bot()
  await b.message(5, { successful_payment: payment('c1', 100, { invoice_payload: 'other' }) })
  assert.equal(b.supporter(5), undefined)
})
