import assert from 'node:assert/strict';
import worker from '@/index';
import { pickPublicSubStoreEnv, isTruthyEnv } from '@/utils/safe-env';
import {
    resolveWorkersCorsPolicy,
    getWorkersCorsHeaders,
    getPreflightCorsHeaders,
} from '@/utils/cors';
import { timingSafeEqual } from '@/utils/backend-path';

function makeMockKV(initial = {}) {
    const store = new Map(Object.entries(initial));
    const reads = [];
    const writes = [];
    return {
        store,
        reads,
        writes,
        binding: {
            async get(key, opts) {
                reads.push({ key, opts });
                return store.has(key) ? store.get(key) : null;
            },
            async put(key, val) {
                writes.push({ key, val });
                store.set(key, val);
            },
        },
    };
}

describe('Phase 1 security & consistency hardening', () => {
    describe('safe-env whitelist', () => {
        it('strips sensitive SUB_STORE_* secrets from exposed env', () => {
            const picked = pickPublicSubStoreEnv({
                SUB_STORE_BACKEND_CUSTOM_NAME: 'Workers',
                SUB_STORE_BACKEND_CUSTOM_ICON: 'https://example.test/icon.png',
                SUB_STORE_FRONTEND_BACKEND_PATH: '/super-secret',
                SUB_STORE_PUSH_SERVICE: 'https://api.day.app/secretKey/[推送标题]/[推送内容]',
                SUB_STORE_DATA: { get() {}, put() {} },
                OTHER_VAR: 'ignored',
            });
            assert.deepEqual(picked, {
                SUB_STORE_BACKEND_CUSTOM_NAME: 'Workers',
                SUB_STORE_BACKEND_CUSTOM_ICON: 'https://example.test/icon.png',
            });
        });

        it('does not leak secrets in /api/utils/env response', async () => {
            const kv = makeMockKV({ 'sub-store': JSON.stringify({ schemaVersion: '2.0', settings: {} }) });
            const env = {
                SUB_STORE_DATA: kv.binding,
                SUB_STORE_FRONTEND_BACKEND_PATH: '/my-secret-path',
                SUB_STORE_PUSH_SERVICE: 'https://api.day.app/my-bark-key/[推送标题]/[推送内容]',
                SUB_STORE_BACKEND_CUSTOM_NAME: 'MyWorkers',
            };
            const res = await worker.fetch(
                new Request('https://example.test/my-secret-path/api/utils/env'),
                env,
                { waitUntil() {} },
            );
            assert.equal(res.status, 200);
            const text = await res.text();
            assert.ok(!text.includes('my-secret-path'), 'must not leak backend path');
            assert.ok(!text.includes('my-bark-key'), 'must not leak push service secret');
            const parsed = JSON.parse(text);
            assert.equal(parsed.data.meta.worker.env.SUB_STORE_BACKEND_CUSTOM_NAME, 'MyWorkers');
            assert.equal(parsed.data.meta.node.env.SUB_STORE_FRONTEND_BACKEND_PATH, undefined);
        });

        it('parses truthy env flags', () => {
            assert.equal(isTruthyEnv('true'), true);
            assert.equal(isTruthyEnv('1'), true);
            assert.equal(isTruthyEnv('YES'), true);
            assert.equal(isTruthyEnv('false'), false);
            assert.equal(isTruthyEnv(''), false);
            assert.equal(isTruthyEnv(undefined), false);
        });
    });

    describe('CORS allowlist policy', () => {
        it('allows official frontends and self origin by default, blocks unknown origins', () => {
            const policy = resolveWorkersCorsPolicy({}, 'https://my-worker.example.com');
            assert.deepEqual(
                getWorkersCorsHeaders(policy, 'https://sub-store.vercel.app'),
                { 'Access-Control-Allow-Origin': 'https://sub-store.vercel.app', Vary: 'Origin' },
            );
            assert.deepEqual(
                getWorkersCorsHeaders(policy, 'https://my-worker.example.com'),
                { 'Access-Control-Allow-Origin': 'https://my-worker.example.com', Vary: 'Origin' },
            );
            assert.deepEqual(
                getWorkersCorsHeaders(policy, 'https://evil.example.com'),
                {},
            );
        });

        it('respects explicit SUB_STORE_CORS_ALLOWED_ORIGINS including wildcard', () => {
            const custom = resolveWorkersCorsPolicy(
                { SUB_STORE_CORS_ALLOWED_ORIGINS: 'https://panel.example.com' },
                'https://api.example.com',
            );
            assert.equal(
                getWorkersCorsHeaders(custom, 'https://panel.example.com')['Access-Control-Allow-Origin'],
                'https://panel.example.com',
            );
            assert.deepEqual(
                getWorkersCorsHeaders(custom, 'https://sub-store.vercel.app'),
                {},
            );

            const wild = resolveWorkersCorsPolicy({ SUB_STORE_CORS_ALLOWED_ORIGINS: '*' });
            assert.deepEqual(
                getWorkersCorsHeaders(wild, 'https://any.example.com'),
                { 'Access-Control-Allow-Origin': '*' },
            );
            assert.equal(
                getPreflightCorsHeaders(wild, 'https://any.example.com')['Access-Control-Allow-Origin'],
                '*',
            );
        });

        it('does not emit Access-Control-Allow-Origin for disallowed origin on live worker fetch', async () => {
            const kv = makeMockKV({ 'sub-store': JSON.stringify({ schemaVersion: '2.0' }) });
            const env = {
                SUB_STORE_DATA: kv.binding,
                SUB_STORE_FRONTEND_BACKEND_PATH: '/sec',
            };
            const res = await worker.fetch(
                new Request('https://api.example.com/sec/api/utils/worker-status', {
                    headers: { Origin: 'https://attacker.example.com' },
                }),
                env,
                { waitUntil() {} },
            );
            assert.equal(res.status, 200);
            assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);

            const okRes = await worker.fetch(
                new Request('https://api.example.com/sec/api/utils/worker-status', {
                    headers: { Origin: 'https://sub-store.vercel.app' },
                }),
                env,
                { waitUntil() {} },
            );
            assert.equal(
                okRes.headers.get('Access-Control-Allow-Origin'),
                'https://sub-store.vercel.app',
            );
        });
    });

    describe('timingSafeEqual & SUB_STORE_REQUIRE_SHARE_TOKEN', () => {
        it('compares strings accurately', () => {
            assert.equal(timingSafeEqual('/abc', '/abc'), true);
            assert.equal(timingSafeEqual('/abc', '/abd'), false);
            assert.equal(timingSafeEqual('/abc', '/abcd'), false);
        });

        it('blocks bare /download when SUB_STORE_REQUIRE_SHARE_TOKEN=true', async () => {
            const kv = makeMockKV({
                'sub-store': JSON.stringify({
                    schemaVersion: '2.0',
                    subs: [{ name: 'testsub', source: 'local', content: 'DIRECT = direct' }],
                }),
            });
            const env = {
                SUB_STORE_DATA: kv.binding,
                SUB_STORE_FRONTEND_BACKEND_PATH: '/sec',
                SUB_STORE_REQUIRE_SHARE_TOKEN: 'true',
            };
            const blocked = await worker.fetch(
                new Request('https://api.example.com/download/testsub?target=JSON'),
                env,
                { waitUntil() {} },
            );
            assert.equal(blocked.status, 401);

            const allowed = await worker.fetch(
                new Request('https://api.example.com/sec/download/testsub?target=JSON'),
                env,
                { waitUntil() {} },
            );
            assert.equal(allowed.status, 200);
        });
    });

    describe('KV cache bypass for management/prefix requests', () => {
        it('bypasses KV 60s edge cache for authenticated management API reads', async () => {
            const kv = makeMockKV({
                'sub-store': JSON.stringify({ schemaVersion: '2.0', settings: {} }),
            });
            const env = {
                SUB_STORE_DATA: kv.binding,
                SUB_STORE_FRONTEND_BACKEND_PATH: '/sec',
            };
            await worker.fetch(
                new Request('https://api.example.com/sec/api/utils/worker-status'),
                env,
                { waitUntil() {} },
            );
            assert.ok(kv.reads.length >= 1);
            assert.equal(kv.reads[0].opts?.cacheTtl, undefined);
        });

        it('uses KV 60s edge cache for unauthenticated public download reads', async () => {
            const kv = makeMockKV({
                'sub-store': JSON.stringify({
                    schemaVersion: '2.0',
                    subs: [{ name: 'pub', source: 'local', content: 'DIRECT = direct' }],
                }),
            });
            const env = {
                SUB_STORE_DATA: kv.binding,
                SUB_STORE_FRONTEND_BACKEND_PATH: '/sec',
            };
            const res = await worker.fetch(
                new Request('https://api.example.com/download/pub?target=JSON'),
                env,
                { waitUntil() {} },
            );
            assert.equal(res.status, 200);
            assert.equal(kv.reads[0].opts?.cacheTtl, 60);
        });
    });
});
