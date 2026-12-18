/**
 * Cloudflare Workers 版 CORS 白名单策略。
 *
 * 对齐上游 Sub-Store 2.38+ utils/cors.js 语义，同时额外自动放行当前请求同源
 * （便于同 Worker 托管前端或自建反代）。
 */

export const DEFAULT_CORS_ORIGINS = [
    'https://sub-store.vercel.app',
    'https://sub.xream.eu.org',
    'http://substore.stash',
    'https://substore.stash',
];

const WILDCARD = '*';
const LOCAL_HTTP_HOSTS = ['localhost', '127.0.0.1'];

function stripQuotes(value) {
    return value.replace(/^["']|["']$/g, '');
}

export function normalizeOrigin(origin) {
    if (typeof origin !== 'string') return '';
    const value = stripQuotes(origin.trim());
    if (!value) return '';
    if (value === WILDCARD) return WILDCARD;
    try {
        return new URL(value).origin;
    } catch {
        return value;
    }
}

function isLocalHttpOrigin(origin) {
    try {
        const url = new URL(origin);
        return (
            url.protocol === 'http:' && LOCAL_HTTP_HOSTS.includes(url.hostname)
        );
    } catch {
        return false;
    }
}

/**
 * 解析当前请求的 CORS 策略。
 *
 * @param {Record<string, unknown>} env - Worker env
 * @param {string} [requestOrigin] - 当前 Worker 自身 origin（如 https://example.workers.dev）
 */
export function resolveWorkersCorsPolicy(env = {}, requestOrigin = '') {
    const raw = env?.SUB_STORE_CORS_ALLOWED_ORIGINS;
    const hasConfigured = typeof raw === 'string' && raw.trim() !== '';
    const source = hasConfigured
        ? 'env:SUB_STORE_CORS_ALLOWED_ORIGINS'
        : 'default:workers';

    const items = (hasConfigured ? raw : DEFAULT_CORS_ORIGINS.join(','))
        .split(/[,\s，]+/)
        .map((s) => s.trim())
        .filter(Boolean);

    if (items.includes(WILDCARD)) {
        return {
            wildcard: true,
            origins: [],
            allowLocalOrigins: false,
            source,
        };
    }

    const originSet = new Set(items.map(normalizeOrigin).filter(Boolean));
    if (originSet.size === 0) {
        for (const def of DEFAULT_CORS_ORIGINS) {
            originSet.add(normalizeOrigin(def));
        }
    }

    const normalizedSelf = normalizeOrigin(requestOrigin);
    if (normalizedSelf && normalizedSelf !== WILDCARD) {
        originSet.add(normalizedSelf);
    }

    const allowLocalOrigins =
        !hasConfigured && Boolean(env?.SUB_STORE_BACKEND_CUSTOM_NAME);

    return {
        wildcard: false,
        origins: [...originSet],
        allowLocalOrigins,
        source,
    };
}

/**
 * 判断某个浏览器 Origin 是否被策略放行。
 */
export function isOriginAllowed(policy, origin) {
    if (!origin) return true;
    if (policy?.wildcard) return true;
    const normalized = normalizeOrigin(origin);
    if (!normalized) return false;
    if (policy?.allowLocalOrigins && isLocalHttpOrigin(normalized)) {
        return true;
    }
    return Boolean(policy?.origins?.includes(normalized));
}

/**
 * 构造响应所需的 CORS 头。
 * 未匹配白名单的跨域请求不返回 Access-Control-Allow-Origin（浏览器拦截）。
 */
export function getWorkersCorsHeaders(policy, origin) {
    if (policy?.wildcard) {
        return { 'Access-Control-Allow-Origin': WILDCARD };
    }
    if (!origin || !isOriginAllowed(policy, origin)) {
        return {};
    }
    return {
        'Access-Control-Allow-Origin': normalizeOrigin(origin),
        Vary: 'Origin',
    };
}

/**
 * 构造 OPTIONS 预检响应头。
 */
export function getPreflightCorsHeaders(policy, origin) {
    const base = getWorkersCorsHeaders(policy, origin);
    if (!base['Access-Control-Allow-Origin']) {
        return base;
    }
    return {
        ...base,
        'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,HEAD,OPTIONS',
        'Access-Control-Allow-Headers':
            'Origin, X-Requested-With, Content-Type, Accept, Authorization, Cache-Control',
        'Access-Control-Max-Age': '86400',
    };
}

/**
 * 生成可暴露在 /api/utils/worker-status 的策略摘要。
 */
export function describeCorsPolicy(policy) {
    if (policy?.wildcard) {
        return { mode: 'wildcard', source: policy.source, origins: ['*'] };
    }
    return {
        mode: 'allowlist',
        source: policy?.source || 'default:workers',
        origins: policy?.origins || [],
        allowLocalOrigins: Boolean(policy?.allowLocalOrigins),
    };
}
