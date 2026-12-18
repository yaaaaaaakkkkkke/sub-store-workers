/**
 * Cloudflare Durable Object (SQLite) 单实例强一致存储。
 *
 * 解决 Workers 多实例并发读写 KV 导致的 read-modify-write 丢更新与 60s 最终一致性问题。
 * 兼容 Cloudflare Workers 免费版 SQLite-backed Durable Objects（migrations.new_sqlite_classes）。
 */

export class SubStoreDO {
    constructor(ctx, env) {
        this.ctx = ctx;
        this.env = env;
        this._initialized = false;
    }

    _ensureTable() {
        if (this._initialized) return;
        this.ctx.storage.sql.exec(`
            CREATE TABLE IF NOT EXISTS kv_store (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            )
        `);
        this._initialized = true;
    }

    async fetch(request) {
        this._ensureTable();
        const url = new URL(request.url);
        const key = url.searchParams.get('key') || '';

        if (request.method === 'GET' && url.pathname === '/health') {
            const row = this.ctx.storage.sql
                .exec('SELECT COUNT(*) AS cnt FROM kv_store')
                .one();
            return new Response(
                JSON.stringify({ ok: true, keys: Number(row?.cnt || 0) }),
                { headers: { 'Content-Type': 'application/json' } },
            );
        }

        if (request.method === 'GET' && url.pathname === '/get') {
            if (!key) return new Response('missing key', { status: 400 });
            const cursor = this.ctx.storage.sql.exec(
                'SELECT value FROM kv_store WHERE key = ?',
                key,
            );
            const rows = [...cursor];
            if (rows.length === 0) {
                return new Response(null, { status: 404 });
            }
            return new Response(String(rows[0].value), {
                status: 200,
                headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
            });
        }

        if (request.method === 'PUT' && url.pathname === '/put') {
            if (!key) return new Response('missing key', { status: 400 });
            const value = await request.text();
            this.ctx.storage.sql.exec(
                `INSERT INTO kv_store (key, value, updated_at)
                 VALUES (?, ?, ?)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
                key,
                value,
                Date.now(),
            );
            return new Response('ok', { status: 200 });
        }

        if (request.method === 'DELETE' && url.pathname === '/delete') {
            if (!key) return new Response('missing key', { status: 400 });
            this.ctx.storage.sql.exec('DELETE FROM kv_store WHERE key = ?', key);
            return new Response('ok', { status: 200 });
        }

        if (request.method === 'POST' && url.pathname === '/migrate-batch') {
            const payload = await request.json();
            const entries = payload?.entries || {};
            const now = Date.now();
            let inserted = 0;
            for (const [k, v] of Object.entries(entries)) {
                if (typeof v !== 'string') continue;
                const existing = [
                    ...this.ctx.storage.sql.exec(
                        'SELECT 1 FROM kv_store WHERE key = ?',
                        k,
                    ),
                ];
                if (existing.length === 0) {
                    this.ctx.storage.sql.exec(
                        'INSERT INTO kv_store (key, value, updated_at) VALUES (?, ?, ?)',
                        k,
                        v,
                        now,
                    );
                    inserted++;
                }
            }
            return new Response(JSON.stringify({ ok: true, inserted }), {
                headers: { 'Content-Type': 'application/json' },
            });
        }

        return new Response('not found', { status: 404 });
    }
}
