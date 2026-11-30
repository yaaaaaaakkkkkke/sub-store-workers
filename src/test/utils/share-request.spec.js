import assert from 'node:assert/strict';
import $ from '@/core/app';
import { TOKENS_KEY } from '@/constants';
import worker from '@/index';
import { consumeShareTokenForRequest } from '@/restful/token';
import { resolveShareAgeConfig } from '@/restful/age-output';
import { decryptArmorIfPresent, generateKeyPair } from '@/utils/age';

describe('request-scoped share tokens', () => {
    const item = { token: 'fixture', type: 'file', name: 'sample', mode: 'count', count: 1 };
    let previous;
    beforeEach(() => {
        previous = $.read(TOKENS_KEY);
        $.write([{ ...item }], TOKENS_KEY);
    });
    afterEach(() => $.write(previous, TOKENS_KEY));

    // Exercise the five registered GET routes with local resources and in-memory KV.
    for (const [type, name, target] of [
        ['file', '进度 100%'], ['sub', 'reading'], ['sub', '早班', 'JSON'],
        ['col', '报刊 目录'], ['col', '周刊 100%', 'JSON'],
    ]) {
        it(`serves ${type}/${name}${target ? '/' + target : ''} on the final use`, async () => {
            const pair = await generateKeyPair();
            const sub = { name: 'reading', source: 'local', content: 'DIRECT = direct' };
            const state = {
                schemaVersion: '2.0',
                subs: [{ ...sub, name: type === 'sub' ? name : sub.name }],
                files: [{ name, source: 'local', content: 'local file' }],
                collections: [{ name, subscriptions: [sub.name] }],
                tokens: [{ ...item, type, name, 'age-public-key': pair['age-public-key'] }],
            };
            const kv = new Map([['sub-store', JSON.stringify(state)]]);
            const env = { SUB_STORE_DATA: {
                get: async (k) => kv.get(k), put: async (k, v) => kv.set(k, v),
            } };
            const path = `/share/${type}/${encodeURIComponent(name)}${target ? '/' + target : ''}`;
            const url = new URL(path, 'https://example.test');
            url.searchParams.set('token', item.token);
            if (!target && type !== 'file') url.searchParams.set('target', 'JSON');
            const pending = [];
            const response = await worker.fetch(new Request(url), env, { waitUntil: (p) => pending.push(p) });
            await Promise.all(pending);
            const body = await response.text();
            assert.equal(response.status, 200, body);
            assert.match(body, /^-----BEGIN AGE ENCRYPTED FILE-----/);
            const plaintext = await decryptArmorIfPresent(body, pair['age-secret-key']);
            if (type === 'file') assert.equal(plaintext, 'local file');
            else assert.match(plaintext, /DIRECT/);
            const exhausted = await worker.fetch(new Request(url), env, { waitUntil: (p) => pending.push(p) });
            await Promise.all(pending);
            assert.equal(exhausted.status, 404);
            assert.equal(JSON.parse(kv.get('sub-store')).tokens[0].usedCount, 1);
        });
    }

    it('leaves a normal non-share file request on the existing route', async () => {
        const name = '本地 文件';
        const data = JSON.stringify({ schemaVersion: '2.0', files: [{ name, source: 'local', content: 'local' }] });
        const env = { SUB_STORE_FRONTEND_BACKEND_PATH: '/backend', SUB_STORE_DATA: {
            get: async (k) => k === 'sub-store' ? data : null, put: async () => {},
        } };
        const response = await worker.fetch(new Request(`https://example.test/backend/api/file/${encodeURIComponent(name)}`), env, { waitUntil() {} });
        assert.equal(response.status, 200);
        assert.equal(await response.text(), 'local');
    });

    it('uses the consumed grant only for the selected encryption identity', () => {
        $.write([{ ...item, 'age-public-key': 'local-recipient' }], TOKENS_KEY);
        const req = { path: '/share/file/sample', params: { name: item.name }, query: { token: item.token } };
        assert.ok(consumeShareTokenForRequest(req, item.type));
        const config = (type, name) => resolveShareAgeConfig({ req, type, name });
        assert.deepEqual(config(item.type, item.name), { 'age-public-key': 'local-recipient' });
        assert.equal(config('sub', item.name), undefined);
        assert.equal(config(item.type, 'another file'), undefined);
    });

    it('memoizes a direct route check only for the same token, type and name', () => {
        assert.equal(typeof consumeShareTokenForRequest, 'function');
        const req = { query: { token: item.token }, params: { name: item.name } };
        const checked = consumeShareTokenForRequest(req, 'file');
        assert.ok(checked);
        assert.equal(consumeShareTokenForRequest(req, 'file'), checked);
        assert.equal(consumeShareTokenForRequest(req, 'sub'), null);
        req.params.name = 'other';
        assert.equal(consumeShareTokenForRequest(req, 'file'), null);
        req.params.name = item.name;
        req.query.token = 'other';
        assert.equal(consumeShareTokenForRequest(req, 'file'), null);
        assert.equal($.read(TOKENS_KEY)[0].usedCount, 1);
    });
});
