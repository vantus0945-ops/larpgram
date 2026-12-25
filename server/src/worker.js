import { DurableObject } from 'cloudflare:workers'
import { handle, schema } from './core.js'
import { botSchema, handleUpdate } from './bot.js'

export class Hub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    ctx.storage.sql.exec(schema + botSchema)
  }

  async fetch(request) {
    const sql = (query, ...args) => this.ctx.storage.sql.exec(query, ...args).toArray()
    if (new URL(request.url).pathname !== '/bot') return handle(request, sql, this.env)
    // Only Telegram knows the secret given to setWebhook.
    if (!this.env.WEBHOOK_SECRET || request.headers.get('x-telegram-bot-api-secret-token') !== this.env.WEBHOOK_SECRET) return new Response(null, { status: 403 })
    const api = async (method, params) => {
      const response = await fetch(`https://api.telegram.org/bot${this.env.BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) })
      if (!response.ok) console.error(method, response.status)
    }
    await handleUpdate(await request.json(), sql, this.env, api, Math.floor(Date.now() / 1000))
    return new Response('ok')
  }
}

export default {
  fetch(request, env) {
    return env.HUB.get(env.HUB.idFromName('main')).fetch(request)
  }
}
