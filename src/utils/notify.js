/**
 * Workers 推送通知适配器。
 *
 * 支持以下格式：
 *   1. 原生环境变量 TG_BOT_TOKEN + TG_CHAT_ID（Telegram Bot API POST）
 *   2. Shoutrrr Telegram URL: telegram://<bot_token>@telegram?chats=<chat_id> 或 telegram://<bot_token>@<chat_id>
 *   3. Shoutrrr Bark URL: bark://<device_key>@<host>[/path]
 *   4. Shoutrrr Discord Webhook: discord://<token>@<webhook_id>
 *   5. 传统 HTTP(S) URL 模板（兼容上游 Bark / Pushover 等）：含 [推送标题] / [推送内容] 占位符
 */

/**
 * 解析推送目标，生成待发送的 fetch 请求配置列表。
 *
 * @param {object} params
 * @param {string} params.title
 * @param {string} [params.subtitle]
 * @param {string} [params.content]
 * @param {Record<string, unknown>} [params.env]
 * @returns {Array<{ channel: string, url: string, init: RequestInit }>}
 */
export function buildPushRequests({ title, subtitle = '', content = '', env = {} }) {
    const requests = [];
    const safeTitle = String(title || 'Sub-Store');
    const bodyText = [subtitle, content].filter(Boolean).join('\n');
    const fullText = bodyText ? `${safeTitle}\n${bodyText}` : safeTitle;

    // 1. 独立 Telegram Bot 环境变量
    const tgToken = typeof env?.TG_BOT_TOKEN === 'string' ? env.TG_BOT_TOKEN.trim() : '';
    const tgChatId = typeof env?.TG_CHAT_ID === 'string' ? env.TG_CHAT_ID.trim() : '';
    if (tgToken && tgChatId) {
        requests.push(makeTelegramRequest(tgToken, tgChatId, fullText));
    }

    // 2. SUB_STORE_PUSH_SERVICE（支持逗号/换行分隔多个目标）
    const rawPush = typeof env?.SUB_STORE_PUSH_SERVICE === 'string'
        ? env.SUB_STORE_PUSH_SERVICE.trim()
        : '';
    if (rawPush) {
        const entries = rawPush
            .split(/[\r\n]+/)
            .map((s) => s.trim())
            .filter(Boolean);

        for (const entry of entries) {
            const req = parsePushServiceEntry(entry, safeTitle, bodyText, fullText);
            if (req) requests.push(req);
        }
    }

    return requests;
}

function makeTelegramRequest(token, chatId, text) {
    return {
        channel: 'telegram',
        url: `https://api.telegram.org/bot${token}/sendMessage`,
        init: {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: chatId,
                text,
                disable_web_page_preview: true,
            }),
        },
    };
}

function parsePushServiceEntry(entry, title, bodyText, fullText) {
    // telegram://token@telegram?chats=12345  或  telegram://token@12345
    if (/^telegram:\/\//i.test(entry)) {
        try {
            const withoutScheme = entry.replace(/^telegram:\/\//i, '');
            const atIdx = withoutScheme.lastIndexOf('@');
            if (atIdx <= 0) return null;
            const token = withoutScheme.slice(0, atIdx);
            const rest = withoutScheme.slice(atIdx + 1);
            const [hostPart, queryPart] = rest.split('?');
            const params = new URLSearchParams(queryPart || '');
            const chatsParam = params.get('chats') || params.get('chat_id') || '';
            const chatId = chatsParam.split(',')[0].trim() || (hostPart !== 'telegram' ? hostPart.replace(/\/.*$/, '') : '');
            if (!token || !chatId) return null;
            return makeTelegramRequest(token, chatId, fullText);
        } catch {
            return null;
        }
    }

    // bark://deviceKey@api.day.app
    if (/^bark:\/\//i.test(entry)) {
        try {
            const u = new URL(entry.replace(/^bark:\/\//i, 'https://'));
            const key = decodeURIComponent(u.username || '');
            const host = u.host || 'api.day.app';
            if (!key) return null;
            return {
                channel: 'bark',
                url: `https://${host}/${encodeURIComponent(key)}/${encodeURIComponent(title)}/${encodeURIComponent(bodyText || title)}`,
                init: { method: 'GET' },
            };
        } catch {
            return null;
        }
    }

    // discord://token@webhookId
    if (/^discord:\/\//i.test(entry)) {
        try {
            const withoutScheme = entry.replace(/^discord:\/\//i, '');
            const atIdx = withoutScheme.indexOf('@');
            if (atIdx <= 0) return null;
            const token = withoutScheme.slice(0, atIdx);
            const webhookId = withoutScheme.slice(atIdx + 1).replace(/[/?#].*$/, '');
            if (!token || !webhookId) return null;
            return {
                channel: 'discord',
                url: `https://discord.com/api/webhooks/${webhookId}/${token}`,
                init: {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: fullText }),
                },
            };
        } catch {
            return null;
        }
    }

    // 传统 HTTP(S) GET 模板（Bark / 自定义 Webhook）
    if (/^https?:\/\//i.test(entry)) {
        const url = entry
            .replace(/\[推送标题\]/g, encodeURIComponent(title))
            .replace(/\[推送内容\]/g, encodeURIComponent(bodyText || title));
        return {
            channel: 'http',
            url,
            init: { method: 'GET' },
        };
    }

    return null;
}

/**
 * 脱敏日志 URL（避免在 Workers 日志里打印 Bot Token / Bark Key）。
 */
export function maskPushUrl(url) {
    return String(url)
        .replace(/\/bot[^/]+\//i, '/bot***/')
        .replace(/(\/webhooks\/[^/]+\/)[^/?#]+/i, '$1***')
        .replace(/(api\.day\.app\/)[^/]+/i, '$1***');
}

/**
 * 执行推送并返回 Promise 数组（便于交给 ctx.waitUntil）。
 */
export function dispatchNotifications(params) {
    const requests = buildPushRequests(params);
    return requests.map((req) =>
        fetch(req.url, req.init)
            .then((resp) => {
                console.log(
                    `[Push:${req.channel}] ${maskPushUrl(req.url)} -> HTTP ${resp.status}`,
                );
            })
            .catch((e) => {
                console.log(
                    `[Push:${req.channel}] ${maskPushUrl(req.url)} -> ERROR: ${e?.message ?? e}`,
                );
            }),
    );
}
