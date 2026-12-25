// Donations: real Telegram Stars, paid to the bot. A paid donation gives the supporter mark, a refund takes it back.

export const AMOUNTS = [50, 100, 250, 500, 1000]
const PAYLOAD = 'support'

export const botSchema = `
CREATE TABLE IF NOT EXISTS donations (charge TEXT PRIMARY KEY, user TEXT NOT NULL, stars INTEGER NOT NULL, date INTEGER NOT NULL, refunded INTEGER NOT NULL DEFAULT 0);
`

const TEXT = {
  start: 'Поддержать проект можно звёздами Telegram. Это настоящая оплата.\n\nПосле неё рядом с твоим именем появится розовая галочка с сердцем. Её видят люди, у которых стоит наш мод.',
  thanks: 'Спасибо за поддержку! Галочка уже твоя: открой мод и включи «Общий визуал».',
  refunded: 'Звёзды вернулись, галочка снята.',
  paysupport: 'Вопрос по оплате или возврату? Напиши его сюда одним сообщением после /paysupport, владелец проекта увидит.',
  sent: 'Передал владельцу проекта.',
}

/// `api(method, params)` calls the Bot API.
export async function handleUpdate(update, sql, env, api, now) {
  const query = update.pre_checkout_query
  if (query) {
    const ok = query.currency === 'XTR' && query.invoice_payload === PAYLOAD && AMOUNTS.includes(query.total_amount)
    return api('answerPreCheckoutQuery', { pre_checkout_query_id: query.id, ok, ...(ok ? {} : { error_message: 'Счёт устарел, открой новый: /start' }) })
  }

  const press = update.callback_query
  if (press) {
    await api('answerCallbackQuery', { callback_query_id: press.id })
    const stars = Number(/^stars:(\d+)$/.exec(press.data ?? '')?.[1])
    if (!AMOUNTS.includes(stars)) return
    return api('sendInvoice', { chat_id: press.from.id, title: 'Поддержать проект', description: 'Галочка поддержавшего, которую видят люди с модом', payload: PAYLOAD, currency: 'XTR', prices: [{ label: 'Поддержка', amount: stars }] })
  }

  const message = update.message
  if (!message?.from || message.chat?.type !== 'private') return
  const user = String(message.from.id)
  const mark = () => {
    const name = message.from.username?.toLowerCase()
    if (!name) return
    const paid = sql('SELECT COUNT(*) AS n FROM donations WHERE user = ? AND refunded = 0', user)[0].n > 0
    sql('INSERT OR IGNORE INTO users (id) VALUES (?)', name)
    sql('UPDATE users SET supporter = ?, version = version + 1 WHERE id = ?', paid ? 1 : 0, name)
  }

  const paid = message.successful_payment
  if (paid) {
    if (paid.currency !== 'XTR' || paid.invoice_payload !== PAYLOAD) return
    sql('INSERT OR IGNORE INTO donations (charge, user, stars, date) VALUES (?, ?, ?, ?)', paid.telegram_payment_charge_id, user, paid.total_amount, now)
    mark()
    return api('sendMessage', { chat_id: user, text: TEXT.thanks })
  }
  const refunded = message.refunded_payment
  if (refunded) {
    sql('UPDATE donations SET refunded = 1 WHERE charge = ?', refunded.telegram_payment_charge_id)
    mark()
    return api('sendMessage', { chat_id: user, text: TEXT.refunded })
  }

  const text = message.text ?? ''
  if (text.startsWith('/paysupport')) {
    const question = text.replace(/^\/paysupport\S*\s*/, '').slice(0, 1000)
    if (!question || !env.OWNER_ID) return api('sendMessage', { chat_id: user, text: TEXT.paysupport })
    await api('sendMessage', { chat_id: env.OWNER_ID, text: `Вопрос по оплате, ID ${user}:\n${question}` })
    return api('sendMessage', { chat_id: user, text: TEXT.sent })
  }
  if (text.startsWith('/start')) {
    return api('sendMessage', { chat_id: user, text: TEXT.start, reply_markup: { inline_keyboard: AMOUNTS.map((n) => [{ text: `⭐ ${n}`, callback_data: `stars:${n}` }]) } })
  }
}
