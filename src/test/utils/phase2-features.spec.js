import assert from 'node:assert/strict';
import worker from '@/index';
import { buildPushRequests, maskPushUrl } from '@/utils/notify';
import {
    AUDIT_LOG_KEY,
    sanitizeAuditPath,
    readAuditLogs,
} from '@/utils/audit-log';
import {
    MMDB,
    getFlag,
    getISO,
    removeFlag,
    getMmdbStatus,
    resetMmdbState,
} from '@/utils/geo';

function makeMockKV(initial = {}) {
    const store = new Map(Object.entries(initial));
    return {
        store,
        binding: {
            async get(key) {
                return store.has(key) ? store.get(key) : null;
            },
            async put(key, val) {
                store.set(key, val);
            },
        },
    };
}

describe('Phase 2 notifications, audit log & GeoIP MMDB', () => {
    describe('notifications adapter', () => {
        it('builds Telegram POST request from TG_BOT_TOKEN + TG_CHAT_ID', () => {
            const reqs = buildPushRequests({
                title: 'Sync OK',
                subtitle: 'v2.44',
                content: 'All done',
                env: { TG_BOT_TOKEN: '123:ABC', TG_CHAT_ID: '5047068394' },
            });
            assert.equal(reqs.length, 1);
            assert.equal(reqs[0].channel, 'telegram');
            assert.equal(reqs[0].url, 'https://api.telegram.org/bot123:ABC/sendMessage');
            assert.equal(reqs[0].init.method, 'POST');
            const body = JSON.parse(reqs[0].init.body);
            assert.equal(body.chat_id, '5047068394');
            assert.match(body.text, /Sync OK/);
            assert.match(body.text, /All done/);
        });

        it('parses Shoutrrr telegram://, bark://, discord:// and HTTP template URLs', () => {
            const reqs = buildPushRequests({
                title: 'Test Title',
                content: 'Test Body',
                env: {
                    SUB_STORE_PUSH_SERVICE: [
                        'telegram://999:XYZ@telegram?chats=-10012345',
                        'bark://myKey@api.day.app',
                        'discord://hookToken@hookId123',
                        'https://api.day.app/oldKey/[推送标题]/[推送内容]',
                    ].join('\n'),
                },
            });
            assert.equal(reqs.length, 4);
            assert.equal(reqs[0].channel, 'telegram');
            assert.equal(JSON.parse(reqs[0].init.body).chat_id, '-10012345');
            assert.equal(reqs[1].channel, 'bark');
            assert.match(reqs[1].url, /https:\/\/api\.day\.app\/myKey\/Test%20Title/);
            assert.equal(reqs[2].channel, 'discord');
            assert.equal(reqs[2].url, 'https://discord.com/api/webhooks/hookId123/hookToken');
            assert.equal(reqs[3].channel, 'http');
            assert.match(reqs[3].url, /oldKey\/Test%20Title\/Test%20Body/);
        });

        it('masks sensitive tokens in push log URLs', () => {
            assert.equal(
                maskPushUrl('https://api.telegram.org/bot123:SECRET/sendMessage'),
                'https://api.telegram.org/bot***/sendMessage',
            );
            assert.equal(
                maskPushUrl('https://api.day.app/secretBarkKey/hello/world'),
                'https://api.day.app/***/hello/world',
            );
        });
    });

    describe('audit logs', () => {
        it('sanitizes backend prefix and sensitive query params', () => {
            assert.equal(
                sanitizeAuditPath(
                    'https://example.test/my-secret/api/subs?token=abcd1234&name=hk',
                    '/my-secret',
                ),
                '/<prefix>/api/subs?token=***&name=hk',
            );
        });

        it('records 401 unauthorized attempts and serves / deletes via /api/utils/audit-logs', async () => {
            const kv = makeMockKV({
                'sub-store': JSON.stringify({ schemaVersion: '2.0', settings: {} }),
            });
            const env = {
                SUB_STORE_DATA: kv.binding,
                SUB_STORE_FRONTEND_BACKEND_PATH: '/sec',
            };
            const pending = [];
            const ctx = { waitUntil: (p) => pending.push(p) };

            const denied = await worker.fetch(
                new Request('https://example.test/api/subs?token=leakme', {
                    headers: { 'cf-connecting-ip': '1.2.3.4', 'user-agent': 'probe/1.0' },
                }),
                env,
                ctx,
            );
            assert.equal(denied.status, 401);
            await Promise.all(pending);

            const logs = await readAuditLogs(env, 10);
            assert.equal(logs.length, 1);
            assert.equal(logs[0].event, 'unauthorized_access');
            assert.equal(logs[0].ip, '1.2.3.4');
            assert.ok(!logs[0].path.includes('leakme'));

            const listRes = await worker.fetch(
                new Request('https://example.test/sec/api/utils/audit-logs'),
                env,
                ctx,
            );
            assert.equal(listRes.status, 200);
            const listJson = await listRes.json();
            assert.equal(listJson.data.total, 1);

            const delRes = await worker.fetch(
                new Request('https://example.test/sec/api/utils/audit-logs', {
                    method: 'DELETE',
                }),
                env,
                ctx,
            );
            assert.equal(delRes.status, 200);
            assert.equal(kv.store.get(AUDIT_LOG_KEY), '[]');
        });
    });

    describe('GeoIP MMDB adapter', () => {
        afterEach(() => resetMmdbState());

        it('preserves upstream flag helpers and gracefully handles unloaded MMDB', () => {
            assert.equal(getFlag('香港 01'), '🇭🇰');
            assert.equal(getISO('香港 01'), 'HK');
            assert.equal(removeFlag('🇭🇰 香港 01'), '香港 01');

            const mmdb = new MMDB();
            assert.equal(mmdb.geoip('1.1.1.1'), undefined);
            assert.equal(mmdb.ipasn('1.1.1.1'), undefined);
            assert.equal(mmdb.ipaso('1.1.1.1'), undefined);

            const status = getMmdbStatus({ MMDB_COUNTRY_URL: 'https://example.test/country.mmdb' });
            assert.equal(status.countryConfigured, true);
            assert.equal(status.countryLoaded, false);
            assert.equal(status.asnConfigured, false);
        });
    });
});
