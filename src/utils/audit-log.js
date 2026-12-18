/**
 * 轻量安全审计日志（滚动保留最近 200 条，存独立 KV Key `audit_logs`）。
 *
 * 记录范围：
 *   - 401/403 鉴权拒绝、无效或过期 /share/ token 探测
 *   - 管理写操作（POST / PUT / PATCH / DELETE）
 *
 * 设计约束：
 *   - 绝不阻塞主请求路径：写入由外层 ctx.waitUntil() 异步执行
 *   - 绝不记录完整密码/Token：自动脱敏 ?token= 与敏感前缀
 *   - 支持高频异常告警（单实例短时间多次 401/403 时通过通知通道告警）
 */

import { dispatchNotifications } from '@/utils/notify';
import { createStorageAdapter } from '@/vendor/storage';

export const AUDIT_LOG_KEY = 'audit_logs';
const MAX_AUDIT_ENTRIES = 200;
const ALERT_WINDOW_MS = 5 * 60 * 1000;
const ALERT_THRESHOLD = 5;

const recentFailures = new Map();

/**
 * 脱敏请求路径与查询参数，隐藏 token / key / secret 类参数值。
 *
 * @param {string} rawUrl
 * @param {string} [backendPath]
 * @returns {string}
 */
export function sanitizeAuditPath(rawUrl, backendPath = '') {
    try {
        const u = new URL(rawUrl);
        let path = u.pathname;
        if (backendPath && (path === backendPath || path.startsWith(`${backendPath}/`))) {
            path = `/<prefix>${path.slice(backendPath.length)}`;
        }
        const maskedParams = new URLSearchParams();
        u.searchParams.forEach((val, key) => {
            if (/token|key|secret|pass|auth/i.test(key)) {
                maskedParams.set(key, val ? '***' : '');
            } else {
                maskedParams.set(key, val.slice(0, 64));
            }
        });
        const qs = maskedParams.toString();
        const combined = qs ? `${path}?${qs}` : path;
        return combined.length > 240 ? `${combined.slice(0, 237)}...` : combined;
    } catch {
        return String(rawUrl || '').slice(0, 120);
    }
}

/**
 * 从 Request 提取一条结构化审计记录。
 */
export function buildAuditEntry({ request, event, status, detail = '', backendPath = '' }) {
    const cf = request?.cf || {};
    const ip =
        request?.headers?.get('cf-connecting-ip') ||
        request?.headers?.get('x-forwarded-for')?.split(',')[0]?.trim() ||
        'unknown';
    const ua = (request?.headers?.get('user-agent') || '').slice(0, 120);
    return {
        ts: new Date().toISOString(),
        event,
        status,
        method: request?.method || 'GET',
        path: sanitizeAuditPath(request?.url || '', backendPath),
        ip,
        country: cf.country || '',
        asn: cf.asn || null,
        asOrg: cf.asOrganization || '',
        ua,
        ...(detail ? { detail: String(detail).slice(0, 160) } : {}),
    };
}

/**
 * 追加写入审计日志到 KV（滚动截断到 MAX_AUDIT_ENTRIES），并在高频异常时触发告警。
 */
export async function appendAuditLog(env, entry) {
    const store = createStorageAdapter(env);
    if (!store) return;

    try {
        const raw = await store.get(AUDIT_LOG_KEY, { type: 'text' });
        let list = [];
        if (raw) {
            try {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) list = parsed;
            } catch {
                list = [];
            }
        }
        list.unshift(entry);
        if (list.length > MAX_AUDIT_ENTRIES) {
            list.length = MAX_AUDIT_ENTRIES;
        }
        await store.put(AUDIT_LOG_KEY, JSON.stringify(list));
    } catch (e) {
        console.warn(`[Audit] 写入失败: ${e?.message ?? e}`);
    }

    // 高频 401/403 告警（同一 IP 在 5 分钟内达阈值触发一次）
    if (entry.status === 401 || entry.status === 403 || entry.event === 'invalid_share_token') {
        const now = Date.now();
        const key = entry.ip || 'unknown';
        const record = recentFailures.get(key) || { times: [], alertedAt: 0 };
        record.times = record.times.filter((t) => now - t <= ALERT_WINDOW_MS);
        record.times.push(now);
        if (
            record.times.length >= ALERT_THRESHOLD &&
            now - record.alertedAt > ALERT_WINDOW_MS
        ) {
            record.alertedAt = now;
            recentFailures.set(key, record);
            const promises = dispatchNotifications({
                title: '⚠️ Sub-Store Workers 安全告警',
                subtitle: `高频异常访问 (${entry.event})`,
                content: `IP: ${entry.ip} (${entry.country || 'N/A'} AS${entry.asn || '?'})\n路径: ${entry.method} ${entry.path}\n5 分钟内异常次数: ${record.times.length}`,
                env,
            });
            await Promise.allSettled(promises);
        } else {
            recentFailures.set(key, record);
        }
    }
}

export async function readAuditLogs(env, limit = 100) {
    const store = createStorageAdapter(env);
    if (!store) return [];
    try {
        const raw = await store.get(AUDIT_LOG_KEY, { type: 'text' });
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        const safeLimit = Math.max(1, Math.min(Number(limit) || 100, MAX_AUDIT_ENTRIES));
        return parsed.slice(0, safeLimit);
    } catch {
        return [];
    }
}

export async function clearAuditLogs(env) {
    const store = createStorageAdapter(env);
    if (!store) return;
    await store.put(AUDIT_LOG_KEY, '[]');
}
