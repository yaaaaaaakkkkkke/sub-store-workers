/**
 * 前端可见的 SUB_STORE_* 环境变量白名单。
 *
 * 绝不可按 /^SUB_STORE_/ 盲目透传，否则会把 SUB_STORE_FRONTEND_BACKEND_PATH、
 * SUB_STORE_PUSH_SERVICE（含 Bark Key / Webhook Token）等敏感凭据暴露给
 * /api/utils/env。
 */
export const PUBLIC_SUB_STORE_ENV_KEYS = Object.freeze([
    'SUB_STORE_BACKEND_CUSTOM_NAME',
    'SUB_STORE_BACKEND_CUSTOM_ICON',
    'SUB_STORE_BACKEND_SYNC_CRON',
    'SUB_STORE_BACKEND_UPLOAD_CRON',
    'SUB_STORE_BACKEND_DOWNLOAD_CRON',
    'SUB_STORE_PRODUCE_CRON',
    'SUB_STORE_MMDB_CRON',
    'SUB_STORE_BACKEND_MERGE',
    'SUB_STORE_BACKEND_PREFIX',
]);

const PUBLIC_KEY_SET = new Set(PUBLIC_SUB_STORE_ENV_KEYS);

/**
 * 从 workerEnv 中仅提取允许暴露给前端的 SUB_STORE_* 字符串变量。
 *
 * @param {Record<string, unknown>} workerEnv
 * @returns {Record<string, string>}
 */
export function pickPublicSubStoreEnv(workerEnv) {
    const exposed = {};
    if (!workerEnv || typeof workerEnv !== 'object') return exposed;
    for (const key of PUBLIC_KEY_SET) {
        const value = workerEnv[key];
        if (typeof value === 'string' && value.length > 0) {
            exposed[key] = value;
        }
    }
    return exposed;
}

/**
 * 判断环境变量值是否为真值（'true' / '1' / 'yes' / 'on'，大小写不敏感）。
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isTruthyEnv(value) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value === 1;
    if (typeof value !== 'string') return false;
    return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}
