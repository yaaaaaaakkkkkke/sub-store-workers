import assert from 'node:assert/strict';
import worker, { SubStoreDO } from '@/index';
import { resetStorageMigrationCache } from '@/vendor/storage';

/**
 * 极简内存 SQLite stub，仅覆盖 SubStoreDO 使用的 4 条 SQL 语句，
 * 用于在 Node/Mocha 单测中验证 Durable Object 读写与 KV 平滑迁移。
 */
function createMockDoNamespace() {
    const table = new Map();
    const ctx = {
        storage: {
            sql: {
                exec(sql, ...params) {
                    const normalized = sql.replace(/\s+/g, ' ').trim();
                    if (/^CREATE TABLE/i.test(normalized)) return [];
                    if (/^SELECT COUNT\(\*\) AS cnt/i.test(normalized)) {
                        return { one: () => ({ cnt: table.size }) };
                    }
                    if (/^SELECT value FROM kv_store WHERE key = \?/i.test(normalized)) {
                        const key = params[0];
                        return table.has(key) ? [{ value: table.get(key) }] : [];
                    }
                    if (/^SELECT 1 FROM kv_store WHERE key = \?/i.test(normalized)) {
                        const key = params[0];
                        return table.has(key) ? [{ 1: 1 }] : [];
                    }
                    if (/^INSERT INTO kv_store/i.test(normalized)) {
                        const [key, value] = params;
                        table.set(key, value);
                        return [];
                    }
                    if (/^DELETE FROM kv_store WHERE key = \?/i.test(normalized)) {
                        table.delete(params[0]);
                        return [];
                    }
                    throw new Error(`Unsupported mock SQL: ${normalized}`);
                },
            },
        },
    };
    const instance = new SubStoreDO(ctx, {});
    return {
        table,
        binding: {
            idFromName: (name) => name,
            get: () => ({
                fetch: (url, init) => instance.fetch(new Request(url, init)),
            }),
        },
    };
}

describe('Phase 3 & 4: Static Assets frontend & Durable Object SQLite storage', () => {
    beforeEach(() => resetStorageMigrationCache());

    it('serves embedded Static Assets on root & SPA routes while keeping backend prefix APIs intact', async () => {
        const kvStore = new Map([
            ['sub-store', JSON.stringify({ schemaVersion: '2.0', settings: {} })],
        ]);
        const env = {
            SUB_STORE_FRONTEND_BACKEND_PATH: '/mysec',
            SUB_STORE_DATA: {
                get: async (k) => kvStore.get(k) ?? null,
                put: async (k, v) => kvStore.set(k, v),
            },
            ASSETS: {
                async fetch(req) {
                    const p = new URL(req.url).pathname;
                    if (p === '/' || p === '/index.html') {
                        return new Response('<html>Sub-Store UI</html>', {
                            status: 200,
                            headers: { 'Content-Type': 'text/html' },
                        });
                    }
                    return new Response('Not Found', { status: 404 });
                },
            },
        };

        const rootRes = await worker.fetch(
            new Request('https://example.test/'),
            env,
            { waitUntil() {} },
        );
        assert.equal(rootRes.status, 200);
        assert.match(await rootRes.text(), /Sub-Store UI/);

        const spaRes = await worker.fetch(
            new Request('https://example.test/subs', {
                headers: { Accept: 'text/html' },
            }),
            env,
            { waitUntil() {} },
        );
        assert.equal(spaRes.status, 200);
        assert.match(await spaRes.text(), /Sub-Store UI/);

        const apiRes = await worker.fetch(
            new Request('https://example.test/mysec/api/utils/worker-status'),
            env,
            { waitUntil() {} },
        );
        assert.equal(apiRes.status, 200);
        const statusJson = await apiRes.json();
        assert.equal(statusJson.data.capabilities.embeddedFrontend, true);
    });

    it('auto-migrates existing KV data into SubStoreDO without deleting KV and persists writes to DO', async () => {
        const kvStore = new Map([
            [
                'sub-store',
                JSON.stringify({
                    schemaVersion: '2.0',
                    subs: [{ name: 'migrated', source: 'local', content: 'DIRECT = direct' }],
                    settings: {},
                }),
            ],
            ['root', JSON.stringify({ legacy: true })],
        ]);
        const doNs = createMockDoNamespace();
        const env = {
            SUB_STORE_FRONTEND_BACKEND_PATH: '/sec',
            SUB_STORE_DO: doNs.binding,
            SUB_STORE_DATA: {
                get: async (k) => kvStore.get(k) ?? null,
                put: async (k, v) => kvStore.set(k, v),
            },
        };

        const statusRes = await worker.fetch(
            new Request('https://example.test/sec/api/utils/worker-status'),
            env,
            { waitUntil() {} },
        );
        assert.equal(statusRes.status, 200);
        const statusJson = await statusRes.json();
        assert.equal(statusJson.data.storage.engine, 'durable-object');
        assert.equal(statusJson.data.storage.doBound, true);
        assert.equal(statusJson.data.storage.kvBound, true);

        // 验证 KV 数据已自动迁入 DO，且旧 KV 完整保留
        assert.ok(doNs.table.has('sub-store'));
        assert.ok(doNs.table.has('root'));
        assert.ok(doNs.table.has('__migrated_from_kv_v1'));
        assert.ok(kvStore.has('sub-store'));

        // 验证迁移后的订阅可经 DO 正常读取下载
        const dlRes = await worker.fetch(
            new Request('https://example.test/download/migrated?target=JSON'),
            env,
            { waitUntil() {} },
        );
        assert.equal(dlRes.status, 200);
        assert.match(await dlRes.text(), /DIRECT/);
    });
});
