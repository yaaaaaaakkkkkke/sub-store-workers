/** Sub-Store Workers OpenAPI 适配层 */

import { Base64 } from 'js-base64';
import { installConsoleLogCapture } from '@/utils/debug-logs';
import { isTruthyEnv } from '@/utils/safe-env';
import { dispatchNotifications } from '@/utils/notify';

const DEFAULT_FETCH_TIMEOUT_MS = 25000;
const EDGE_CACHE_TTL_SECONDS = 60;
const EDGE_CACHE_STALE_SECONDS = 3600;
const EDGE_CACHE_KEY_PREFIX = 'https://sub-store-edge-cache.internal/';

// 平台检测
const isQX = false;
const isLoon = false;
const isSurge = false;
const isNode = false;
const isStash = false;
const isShadowRocket = false;
const isEgern = false;
const isLanceX = false;
const isGUIforCores = false;
const isWorker = true;

function isPlainObject(obj) {
    return (
        obj !== null &&
        typeof obj === 'object' &&
        [null, Object.prototype].includes(Object.getPrototypeOf(obj))
    );
}

export class OpenAPI {
    constructor(name = 'untitled', debug = false) {
        this.name = name;
        this.debug = debug;

        this.http = HTTP();
        this.env = ENV();

        this.node = null;

        // 内存缓存
        this.cache = {};
        this.root = {};

        this._kvBinding = null; // set by initFromKV()
        this._dirty = false;
        this._rootDirty = false;
        this._cacheSnapshot = '';
        this._rootSnapshot = '';

        const delay = (t, v) =>
            new Promise(function (resolve) {
                setTimeout(resolve.bind(null, v), t);
            });

        Promise.prototype.delay = async function (t) {
            const v = await this;
            return await delay(t, v);
        };
    }

    /** 从 KV 初始化 */
    async initFromKV(kvBinding, { bypassCache = false } = {}) {
        this._kvBinding = kvBinding;
        this._dirty = false;
        this._rootDirty = false;
        const readOpts = bypassCache ? { type: 'text' } : { type: 'text', cacheTtl: 60 };

        // 加载主缓存
        try {
            const raw = await kvBinding.get(this.name, readOpts);
            if (raw) {
                this.cache = JSON.parse(raw);
                if (!isPlainObject(this.cache)) {
                    this.cache = {};
                }
                this._cacheSnapshot = raw;
            } else {
                this.cache = {};
                this._cacheSnapshot = '{}';
            }
        } catch (e) {
            this.error(`Failed to load cache from KV: ${e.message}`);
            this.cache = {};
            this._cacheSnapshot = '{}';
        }

        // 加载根数据
        try {
            const raw = await kvBinding.get('root', readOpts);
            if (raw) {
                this.root = JSON.parse(raw);
                if (!isPlainObject(this.root)) {
                    this.root = {};
                }
                this._rootSnapshot = raw;
            } else {
                this.root = {};
                this._rootSnapshot = '{}';
            }
        } catch (e) {
            this.error(`Failed to load root from KV: ${e.message}`);
            this.root = {};
        }

        installConsoleLogCapture(this);
    }

    // 同步初始化（空操作）
    initCache() {
        // 由 initFromKV 处理
    }

    // 回写缓存到 KV
    async persistCache() {
        if (!this._kvBinding) return;
        const promises = [];
        if (this._dirty) {
            const current = JSON.stringify(this.cache, null, 2);
            if (current !== this._cacheSnapshot) {
                promises.push(this._kvBinding.put(this.name, current));
                this._cacheSnapshot = current;
            }
            this._dirty = false;
        }
        if (this._rootDirty) {
            const current = JSON.stringify(this.root, null, 2);
            if (current !== this._rootSnapshot) {
                promises.push(this._kvBinding.put('root', current));
                this._rootSnapshot = current;
            }
            this._rootDirty = false;
        }
        if (promises.length > 0) {
            await Promise.all(promises);
        }
    }

    write(data, key) {
        this.log(`SET ${key}`);
        if (key.indexOf('#') !== -1) {
            key = key.substr(1);
            this.root[key] = data;
            this._rootDirty = true;
        } else {
            this.cache[key] = data;
            this._dirty = true;
        }
        // 请求结束时回写
    }

    read(key) {
        this.log(`READ ${key}`);
        if (key.indexOf('#') !== -1) {
            key = key.substr(1);
            return this.root[key];
        } else {
            return this.cache[key];
        }
    }

    delete(key) {
        this.log(`DELETE ${key}`);
        if (key.indexOf('#') !== -1) {
            key = key.substr(1);
            delete this.root[key];
            this._rootDirty = true;
        } else {
            delete this.cache[key];
            this._dirty = true;
        }
    }

    // 通知：日志 + 推送（支持 TG_BOT_TOKEN+TG_CHAT_ID、Shoutrrr telegram:// / bark:// / discord:// 及 HTTP URL 模板）
    notify(title, subtitle = '', content = '', options = {}) {
        const openURL = options['open-url'];
        const mediaURL = options['media-url'];
        const content_ =
            content +
            (openURL ? `\n点击跳转: ${openURL}` : '') +
            (mediaURL ? `\n多媒体: ${mediaURL}` : '');
        console.log(`[Notify] ${title}\n${subtitle}\n${content_}`);

        const promises = dispatchNotifications({
            title,
            subtitle,
            content: content_,
            env: this.workerEnv || globalThis.__workerEnv || {},
        });
        if (promises.length > 0) {
            if (!this.pendingPushes) this.pendingPushes = [];
            this.pendingPushes.push(...promises);
        }
    }

    log(msg) {
        if (this.debug) console.log(`[${this.name}] LOG: ${msg}`);
    }

    info(msg) {
        console.log(`[${this.name}] INFO: ${msg}`);
    }

    warn(msg) {
        console.log(`[${this.name}] WARN: ${msg}`);
    }

    error(msg) {
        console.log(`[${this.name}] ERROR: ${msg}`);
    }

    wait(millisec) {
        return new Promise((resolve) => setTimeout(resolve, millisec));
    }

    done(value = {}) {
        // 空操作
    }
}

export function ENV() {
    return {
        isQX,
        isLoon,
        isSurge,
        isNode,
        isStash,
        isShadowRocket,
        isEgern,
        isLanceX,
        isGUIforCores,
        isWorker,
    };
}

function buildEdgeCacheRequest(url, headers = {}) {
    const ua = headers['user-agent'] || headers['User-Agent'] || '';
    const key = `${EDGE_CACHE_KEY_PREFIX}${encodeURIComponent(url)}?ua=${encodeURIComponent(ua)}`;
    return new Request(key, { method: 'GET' });
}

function shouldUseEdgeFetchCache(method, options) {
    if (method.toUpperCase() !== 'GET') return false;
    if (options.encoding === null) return false;
    if (options.noCache) return false;
    if (isTruthyEnv(globalThis.__workerEnv?.SUB_STORE_DISABLE_EDGE_CACHE)) {
        return false;
    }
    const headers = options.headers || {};
    for (const key of Object.keys(headers)) {
        const lower = key.toLowerCase();
        if (lower === 'authorization' || lower === 'cookie' || lower === 'private-token') {
            return false;
        }
    }
    try {
        const parsed = new URL(options.url);
        if (!['http:', 'https:'].includes(parsed.protocol)) return false;
        // GitHub / GitLab API 请求不做边缘缓存，避免 Gist 同步/备份读到旧数据
        if (
            parsed.hostname === 'api.github.com' ||
            parsed.pathname.startsWith('/api/v4/')
        ) {
            return false;
        }
    } catch {
        return false;
    }
    return typeof caches !== 'undefined' && Boolean(caches?.default);
}

function getEdgeCacheTtlSeconds() {
    const raw = Number(globalThis.__workerEnv?.SUB_STORE_EDGE_CACHE_TTL);
    if (Number.isFinite(raw) && raw >= 5 && raw <= 3600) {
        return Math.floor(raw);
    }
    return EDGE_CACHE_TTL_SECONDS;
}

export function HTTP(defaultOptions = { baseURL: '' }) {
    const methods = [
        'GET',
        'POST',
        'PUT',
        'DELETE',
        'HEAD',
        'OPTIONS',
        'PATCH',
    ];
    const URL_REGEX =
        /https?:\/\/(www\.)?[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_+.~#?&//=]*)/;

    async function send(method, options) {
        options = typeof options === 'string' ? { url: options } : options;
        const baseURL = defaultOptions.baseURL;
        if (baseURL && !URL_REGEX.test(options.url || '')) {
            options.url = baseURL ? baseURL + options.url : options.url;
        }
        options = { ...defaultOptions, ...options };
        const effectiveTimeout =
            Number(options.timeout) > 0
                ? Number(options.timeout)
                : DEFAULT_FETCH_TIMEOUT_MS;
        const events = {
            ...{
                onRequest: () => {},
                onResponse: (resp) => resp,
                onTimeout: () => {},
            },
            ...options.events,
        };

        events.onRequest(method, options);

        const useEdgeCache = shouldUseEdgeFetchCache(method, options);
        const edgeCache = useEdgeCache ? caches.default : null;
        const cacheReq = useEdgeCache
            ? buildEdgeCacheRequest(options.url, options.headers)
            : null;
        let staleFallback = null;

        if (edgeCache && cacheReq) {
            try {
                const cached = await edgeCache.match(cacheReq);
                if (cached) {
                    const cachedAt = Number(
                        cached.headers.get('x-substore-cached-at') || 0,
                    );
                    const ttlMs = getEdgeCacheTtlSeconds() * 1000;
                    const payload = await cached.json();
                    if (cachedAt && Date.now() - cachedAt <= ttlMs) {
                        return events.onResponse(payload);
                    }
                    staleFallback = payload;
                }
            } catch {
                // 缓存读取异常时直接回源，不影响主流程
            }
        }

        // 原生 fetch 请求（始终带超时护栏，避免撞 Workers ~90s 隐性截断）
        const controller = new AbortController();
        const fetchOptions = {
            method: method.toUpperCase(),
            headers: options.headers || {},
            signal: controller.signal,
        };

        if (
            options.body &&
            !['GET', 'HEAD'].includes(method.toUpperCase())
        ) {
            fetchOptions.body =
                typeof options.body === 'string'
                    ? options.body
                    : JSON.stringify(options.body);
        }

        const worker = fetch(options.url, fetchOptions).then(async (resp) => {
            let body;
            if (options.encoding === null) {
                body = await resp.arrayBuffer();
            } else {
                body = await resp.text();
            }
            // 转换响应头
            const headers = {};
            resp.headers.forEach((value, key) => {
                headers[key] = value;
            });
            return {
                statusCode: resp.status,
                headers,
                body,
            };
        });

        let timeoutid;
        const timer = new Promise((_, reject) => {
            timeoutid = setTimeout(() => {
                controller.abort();
                events.onTimeout();
                return reject(
                    `${method} URL: ${options.url} exceeds the timeout ${effectiveTimeout} ms`,
                );
            }, effectiveTimeout);
        });

        try {
            const resp = await Promise.race([timer, worker]).finally(() => {
                clearTimeout(timeoutid);
            });

            if (
                edgeCache &&
                cacheReq &&
                resp.statusCode >= 200 &&
                resp.statusCode < 300 &&
                typeof resp.body === 'string' &&
                resp.body.length > 0 &&
                resp.body.length <= 2 * 1024 * 1024
            ) {
                try {
                    const cacheResp = new Response(JSON.stringify(resp), {
                        headers: {
                            'Content-Type': 'application/json',
                            'Cache-Control': `public, max-age=${EDGE_CACHE_STALE_SECONDS}`,
                            'x-substore-cached-at': String(Date.now()),
                        },
                    });
                    await edgeCache.put(cacheReq, cacheResp);
                } catch {
                    // 边缘缓存写入失败忽略
                }
            }

            return events.onResponse(resp);
        } catch (err) {
            if (staleFallback) {
                console.warn(
                    `[HTTP] 回源失败，已回退边缘缓存: ${options.url} (${err?.message ?? err})`,
                );
                return events.onResponse(staleFallback);
            }
            throw err;
        }
    }

    const http = {};
    methods.forEach(
        (method) =>
            (http[method.toLowerCase()] = (options) => send(method, options)),
    );
    return http;
}
