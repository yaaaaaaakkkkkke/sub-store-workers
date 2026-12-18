/**
 * Cloudflare Workers 版 Geo / MMDB 适配层，覆写上游 `../Sub-Store/backend/src/utils/geo.js`。
 *
 * 复导上游全部国旗/ISO 工具函数（getFlag / getISO / removeFlag），
 * 并用纯 JS `mmdb-lib` 替代 Node-only 的 `@maxmind/geoip2-node` + `fs` 实现 MMDB 查询。
 *
 * 配置方式（可选环境变量）：
 *   - MMDB_COUNTRY_URL 或 SUB_STORE_MMDB_COUNTRY_URL
 *   - MMDB_ASN_URL 或 SUB_STORE_MMDB_ASN_URL
 *
 * 启动/首次查询按需通过 fetch + caches.default 加载；失败不抛错、不覆盖已有有效 reader。
 */

import { Buffer } from 'buffer';
import { Reader } from 'mmdb-lib';
export {
    getFlag,
    getISO,
    removeFlag,
} from '../../../Sub-Store/backend/src/utils/geo';

const MMDB_CACHE_TTL_SECONDS = 24 * 3600;
const MMDB_FETCH_TIMEOUT_MS = 20000;

const readerState = {
    countryUrl: '',
    countryReader: null,
    asnUrl: '',
    asnReader: null,
    inflight: null,
};

function resolveMmdbUrls(env = {}) {
    return {
        countryUrl:
            env.MMDB_COUNTRY_URL || env.SUB_STORE_MMDB_COUNTRY_URL || '',
        asnUrl: env.MMDB_ASN_URL || env.SUB_STORE_MMDB_ASN_URL || '',
    };
}

async function fetchMmdbBuffer(url) {
    const cache =
        typeof caches !== 'undefined' && caches?.default ? caches.default : null;
    const cacheReq = cache
        ? new Request(
              `https://sub-store-mmdb-cache.internal/${encodeURIComponent(url)}`,
          )
        : null;

    if (cache && cacheReq) {
        try {
            const hit = await cache.match(cacheReq);
            if (hit) {
                const ab = await hit.arrayBuffer();
                if (ab.byteLength > 0) return Buffer.from(ab);
            }
        } catch {
            // 缓存异常直接回源
        }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MMDB_FETCH_TIMEOUT_MS);
    try {
        const resp = await fetch(url, { signal: controller.signal });
        if (!resp.ok) {
            throw new Error(`HTTP ${resp.status}`);
        }
        const ab = await resp.arrayBuffer();
        if (ab.byteLength === 0) {
            throw new Error('empty MMDB response');
        }
        if (cache && cacheReq) {
            try {
                await cache.put(
                    cacheReq,
                    new Response(ab.slice(0), {
                        headers: {
                            'Content-Type': 'application/octet-stream',
                            'Cache-Control': `public, max-age=${MMDB_CACHE_TTL_SECONDS}`,
                        },
                    }),
                );
            } catch {
                // 缓存写入失败忽略
            }
        }
        return Buffer.from(ab);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 按需预热/加载 MMDB reader（幂等，并发共享同一 Promise，失败保留旧 reader）。
 *
 * @param {Record<string, unknown>} [env]
 * @param {{ force?: boolean }} [options]
 */
export async function ensureMmdbLoaded(env = globalThis.__workerEnv || {}, { force = false } = {}) {
    const { countryUrl, asnUrl } = resolveMmdbUrls(env);
    if (!countryUrl && !asnUrl) return getMmdbStatus(env);

    const needCountry = Boolean(
        countryUrl && (force || !readerState.countryReader || readerState.countryUrl !== countryUrl),
    );
    const needAsn = Boolean(
        asnUrl && (force || !readerState.asnReader || readerState.asnUrl !== asnUrl),
    );
    if (!needCountry && !needAsn) return getMmdbStatus(env);

    if (readerState.inflight && !force) {
        await readerState.inflight;
        return getMmdbStatus(env);
    }

    const task = (async () => {
        if (needCountry) {
            try {
                const buf = await fetchMmdbBuffer(countryUrl);
                readerState.countryReader = new Reader(buf);
                readerState.countryUrl = countryUrl;
                console.log(`[MMDB] Country 数据库加载成功 (${buf.byteLength} bytes)`);
            } catch (e) {
                console.warn(`[MMDB] Country 数据库加载失败（保留旧 reader）: ${e?.message ?? e}`);
            }
        }
        if (needAsn) {
            try {
                const buf = await fetchMmdbBuffer(asnUrl);
                readerState.asnReader = new Reader(buf);
                readerState.asnUrl = asnUrl;
                console.log(`[MMDB] ASN 数据库加载成功 (${buf.byteLength} bytes)`);
            } catch (e) {
                console.warn(`[MMDB] ASN 数据库加载失败（保留旧 reader）: ${e?.message ?? e}`);
            }
        }
    })();

    readerState.inflight = task;
    try {
        await task;
    } finally {
        if (readerState.inflight === task) {
            readerState.inflight = null;
        }
    }
    return getMmdbStatus(env);
}

/**
 * 从内存 Buffer 直接注入（方便单测或自定义场景）。
 */
export function loadMmdbFromBuffers({ countryBuffer, asnBuffer } = {}) {
    if (countryBuffer) {
        readerState.countryReader = new Reader(
            Buffer.isBuffer(countryBuffer) ? countryBuffer : Buffer.from(countryBuffer),
        );
    }
    if (asnBuffer) {
        readerState.asnReader = new Reader(
            Buffer.isBuffer(asnBuffer) ? asnBuffer : Buffer.from(asnBuffer),
        );
    }
}

export function resetMmdbState() {
    readerState.countryUrl = '';
    readerState.countryReader = null;
    readerState.asnUrl = '';
    readerState.asnReader = null;
    readerState.inflight = null;
}

export function getMmdbStatus(env = globalThis.__workerEnv || {}) {
    const { countryUrl, asnUrl } = resolveMmdbUrls(env);
    return {
        countryConfigured: Boolean(countryUrl),
        countryLoaded: Boolean(readerState.countryReader),
        asnConfigured: Boolean(asnUrl),
        asnLoaded: Boolean(readerState.asnReader),
    };
}

/**
 * 与上游 Sub-Store `ProxyUtils.MMDB` 接口兼容的同步查询类。
 */
export class MMDB {
    constructor({ countryBuffer, asnBuffer } = {}) {
        this.countryReader = countryBuffer
            ? new Reader(
                  Buffer.isBuffer(countryBuffer)
                      ? countryBuffer
                      : Buffer.from(countryBuffer),
              )
            : readerState.countryReader;
        this.asnReader = asnBuffer
            ? new Reader(
                  Buffer.isBuffer(asnBuffer)
                      ? asnBuffer
                      : Buffer.from(asnBuffer),
              )
            : readerState.asnReader;
    }

    geoip(ip) {
        try {
            const reader = this.countryReader || readerState.countryReader;
            if (!reader || !ip) return undefined;
            const res = reader.get(String(ip).trim());
            return (
                res?.country?.iso_code ||
                res?.registered_country?.iso_code ||
                undefined
            );
        } catch {
            return undefined;
        }
    }

    ipaso(ip) {
        try {
            const reader = this.asnReader || readerState.asnReader;
            if (!reader || !ip) return undefined;
            const res = reader.get(String(ip).trim());
            return res?.autonomous_system_organization || undefined;
        } catch {
            return undefined;
        }
    }

    ipasn(ip) {
        try {
            const reader = this.asnReader || readerState.asnReader;
            if (!reader || !ip) return undefined;
            const res = reader.get(String(ip).trim());
            return res?.autonomous_system_number ?? undefined;
        } catch {
            return undefined;
        }
    }
}
