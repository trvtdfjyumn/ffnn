/**
 * 状态面板 v2 — 纯函数层（无 DOM、无宿主 API）
 *
 * 负责：字段模型、状态栏解析、序列化、提示词构造、API 响应解析。
 */

export const KIND_GAUGE = 'gauge';
export const KIND_COUNTER = 'counter';
export const KIND_TEXT = 'text';

const SEP = /[\s\u3000|｜·•、,，]+/;
const BLOCK = /^[█▓▒░▰▱■□◼◻●○◆◇#=＝+*]+$/u;
const LABEL = /^[\p{L}][\p{L}\p{N}_]{0,9}$/u;

export function defaultFields() {
    return [
        { id: 'energy', label: '精力', kind: KIND_GAUGE, value: 8, max: 8 },
        { id: 'insomnia', label: '失眠', kind: KIND_COUNTER, value: 0, max: 0 },
        { id: 'train', label: '锻炼', kind: KIND_COUNTER, value: 0, max: 3 },
        { id: 'kin', label: '眷属', kind: KIND_COUNTER, value: 0, max: 6 },
    ];
}

export function clampInt(n, min, max) {
    const value = Number.isFinite(Number(n)) ? Math.round(Number(n)) : 0;
    if (value < min) return min;
    if (Number.isFinite(max) && max > 0 && value > max) return max;
    return value;
}

export function normalizeField(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const kind = [KIND_GAUGE, KIND_COUNTER, KIND_TEXT].includes(raw.kind) ? raw.kind : KIND_COUNTER;
    const label = String(raw.label || '').trim().slice(0, 12) || '属性';
    const max = Math.max(0, clampInt(raw.max, 0, 999));
    let value;
    if (kind === KIND_TEXT) {
        value = String(raw.value ?? '').slice(0, 80);
    } else {
        value = clampInt(raw.value, 0, max > 0 ? max : 999);
    }
    return {
        id: typeof raw.id === 'string' && raw.id ? raw.id : `f${Math.random().toString(36).slice(2, 8)}`,
        label,
        kind,
        value,
        max: kind === KIND_GAUGE ? Math.max(1, max) : max,
        suffix: String(raw.suffix || '').slice(0, 4),
    };
}

export function normalizeState(raw) {
    const fields = Array.isArray(raw?.fields) ? raw.fields.map(normalizeField).filter(Boolean) : null;
    return {
        fields: fields && fields.length ? fields : defaultFields(),
        plot: String(raw?.plot || ''),
        updatedAt: Number(raw?.updatedAt) || 0,
    };
}

/* ------------------------------------------------------------------ *
 * 解析
 * ------------------------------------------------------------------ */

const MARKER = /(?:^|\n)\s*(?:【状态】|\[状态\]|【状态栏】|状态栏[:：]?)\s*\n?/u;

export function statusChunk(text) {
    const src = String(text || '');
    const hit = src.match(MARKER);
    if (hit) return src.slice(hit.index + hit[0].length);
    // 没有标记：只取末尾 8 个非空行，避免把叙述当数据
    const lines = src.split(/\r?\n/).filter(line => line.trim());
    return lines.slice(-8).join('\n');
}

function isBlock(token) {
    return BLOCK.test(token) || /^[█▓▒░]{2,}$/.test(token);
}

function push(list, label, kind, value, max, suffix) {
    const clean = String(label).trim();
    if (!clean) return;
    const at = list.findIndex(item => item.label === clean);
    const entry = { label: clean, kind, value, max: max || 0, suffix: suffix || '' };
    if (at >= 0) list[at] = entry;
    else list.push(entry);
}

/**
 * 从一段文本里读取状态。
 * 支持：
 *   精力 ████░░ 4/8        格子
 *   失眠 3                 数字
 *   空间 4㎡               数字带单位
 *   疾病 无                短文本
 *   疾病《低烧 第2天》      长文本
 *   状态：掌心发潮，心跳过快  冒号整行文本
 */
export function parseStatusBar(text, opts = {}) {
    const known = new Set((opts.known || []).map(String));
    const acceptLabel = label => LABEL.test(label) && (label.length >= 2 || known.has(label));
    const body = statusChunk(text);
    const out = [];
    for (const raw of body.split(/\r?\n/)) {
        let line = raw.trim().replace(/^[-*>·•]+\s*/, '');
        if (!line) continue;

        const quoted = line.match(/^([^\s《》「」:：]{1,12})\s*(?:《([^》]{1,80})》|「([^」]{1,80})」)/u);
        if (quoted) {
            push(out, quoted[1], KIND_TEXT, (quoted[2] || quoted[3] || '').trim(), 0, '');
            continue;
        }

        const colon = line.match(/^([^\s:：]{1,12})[:：]\s*(.+)$/u);
        if (colon && !/\d\s*[\/／]\s*\d/.test(colon[2])) {
            const value = colon[2].trim().slice(0, 80);
            if (value) {
                push(out, colon[1], KIND_TEXT, value, 0, '');
                continue;
            }
        }

        const tokens = line.split(SEP).filter(Boolean);
        let i = 0;
        while (i < tokens.length) {
            const label = tokens[i];
            if (!acceptLabel(label)) { i += 1; continue; }

            let j = i + 1;
            while (j < tokens.length && isBlock(tokens[j])) j += 1;
            const token = tokens[j];
            if (!token) { i += 1; continue; }

            const ratio = token.match(/^(\d{1,4})\s*[\/／]\s*(\d{1,4})$/);
            const number = token.match(/^(\d{1,4})([^\d]{0,3})$/);
            const quoted = token.match(/^《(.+)》$/u) || token.match(/^「(.+)」$/u) || token.match(/^"(.+)"$/u);

            if (ratio) {
                push(out, label, KIND_GAUGE, +ratio[1], +ratio[2]);
            } else if (quoted) {
                push(out, label, KIND_TEXT, quoted[1].slice(0, 80));
            } else if (number) {
                push(out, label, KIND_COUNTER, +number[1], 0, number[2] || '');
            } else if (!/\d/.test(token) && token.length <= 12 && !/[。！？；，、…]$/.test(token)) {
                push(out, label, KIND_TEXT, token);
            } else {
                i += 1;
                continue;
            }
            i = j + 1;
        }
    }
    return out;
}

/**
 * 把解析结果写回字段表。
 * @returns {{fields:Array, changed:number, added:string[]}}
 */
export function applyParsed(state, parsed, opts = {}) {
    const autoAdd = opts.autoAdd !== false;
    const fields = state.fields.map(field => ({ ...field }));
    const added = [];
    let changed = 0;

    for (const item of parsed) {
        const label = String(item?.label || '').trim();
        if (!label) continue;
        const field = fields.find(f => f.label === label);

        if (!field) {
            if (!autoAdd || label.length < 2 || label.length > 6) continue;
            const fresh = normalizeField({
                id: `f${Math.random().toString(36).slice(2, 8)}`,
                label,
                kind: item.kind,
                value: item.value,
                max: item.max,
                suffix: item.suffix,
            });
            if (!fresh) continue;
            fields.push(fresh);
            added.push(fresh.label);
            changed += 1;
            continue;
        }

        if (item.kind === KIND_TEXT || typeof item.value === 'string') {
            const next = String(item.value ?? '').slice(0, 80);
            if (field.value !== next || field.kind !== KIND_TEXT) changed += 1;
            field.kind = KIND_TEXT;
            field.value = next;
            field.max = 0;
            continue;
        }

        if (item.kind === KIND_GAUGE && item.max > 0) {
            field.max = clampInt(item.max, 1, 999);
            if (field.kind !== KIND_GAUGE) field.kind = KIND_GAUGE;
        } else if (field.kind === KIND_TEXT) {
            field.kind = KIND_COUNTER;
        }
        if (field.kind === KIND_GAUGE && field.max <= 0) field.max = 1;
        if (item.suffix) field.suffix = item.suffix;

        const cap = field.max > 0 ? field.max : 999;
        const next = clampInt(item.value, 0, cap);
        if (field.value !== next) changed += 1;
        field.value = next;
    }

    return { fields, changed, added };
}

export function formatField(field) {
    if (field.kind === KIND_TEXT) return `${field.label} ${field.value || '—'}`;
    if (field.kind === KIND_GAUGE) return `${field.label} ${field.value}/${field.max}`;
    return `${field.label} ${field.value}${field.suffix || ''}`;
}

export function serializeState(fields, perLine = 5) {
    const parts = fields.map(formatField);
    const lines = [];
    for (let i = 0; i < parts.length; i += perLine) lines.push(parts.slice(i, i + perLine).join('　'));
    return `【状态】\n${lines.join('\n')}`;
}

/* ------------------------------------------------------------------ *
 * 提示词与 API
 * ------------------------------------------------------------------ */

export function stripHtml(text) {
    return String(text || '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .trim();
}

export function buildTranscript(messages, limit = 6) {
    return messages
        .slice(-limit)
        .map((m, i) => `#${i + 1} ${m.isUser ? '用户' : '角色'}\n${stripHtml(m.text).slice(0, 1800)}`)
        .join('\n\n');
}

export function buildStatusPrompt(messages, fields, depth = 6) {
    const schema = fields.map(f => {
        if (f.kind === KIND_TEXT) return `{"label":"${f.label}","value":"文本"}`;
        if (f.kind === KIND_GAUGE) return `{"label":"${f.label}","value":0,"max":${f.max}}`;
        return `{"label":"${f.label}","value":0,"max":${f.max || 0}}`;
    });
    return [
        '你是角色扮演游戏的状态栏生成器。阅读对话，输出此刻的最新状态。',
        '只输出一个 JSON 对象，不要解释、不要代码块标记。格式：',
        '{"fields":[{"label":"名称","value":数字或文本,"max":上限或0}],"plot":"一句话剧情摘要"}',
        `已有字段（保持顺序，数值必须与剧情一致）：${schema.join(',')}`,
        '规则：数字类字段给整数；文本类字段给 2–12 个字的短描述；状态只能前进不能被凭空回满；没有变化就照抄原值。',
        `对话（最近 ${Math.min(depth, messages.length)} 条）：`,
        buildTranscript(messages, depth),
        '只输出 JSON。',
    ].join('\n');
}

export function buildPlotPrompt(messages, depth = 8) {
    return [
        '把下面的角色扮演对话压缩成剧情锚点。',
        '要求：3–5 行；只写事实（谁做了什么、达成或失败了什么、数值与关系的变化）；不写评价、不写「接下来」；中文。',
        buildTranscript(messages, depth),
    ].join('\n');
}

export function extractJson(text) {
    const src = String(text || '');
    const fenced = src.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const target = fenced ? fenced[1] : src;
    const start = target.indexOf('{');
    if (start < 0) return null;
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = start; i < target.length; i += 1) {
        const ch = target[i];
        if (escape) { escape = false; continue; }
        if (ch === '\\') { escape = true; continue; }
        if (ch === '"') { inString = !inString; continue; }
        if (inString) continue;
        if (ch === '{') depth += 1;
        if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
                try {
                    return JSON.parse(target.slice(start, i + 1));
                } catch {
                    return null;
                }
            }
        }
    }
    return null;
}

export function mergeAiResult(state, payload, opts = {}) {
    const list = Array.isArray(payload?.fields) ? payload.fields : [];
    const items = [];
    for (const raw of list) {
        const label = String(raw?.label || '').trim();
        if (!label) continue;
        const max = Math.max(0, Number(raw?.max) || 0);
        const isText = typeof raw?.value === 'string';
        items.push({
            label,
            kind: isText ? KIND_TEXT : (max > 0 ? KIND_GAUGE : KIND_COUNTER),
            value: isText ? raw.value.slice(0, 80) : Number(raw?.value) || 0,
            max,
        });
    }
    const applied = applyParsed(state, items, opts);
    return { fields: applied.fields, added: applied.added, plot: String(payload?.plot || '').trim() };
}

export function buildApiRequest(cfg, prompt) {
    return {
        url: String(cfg.endpoint || '').trim(),
        init: {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
            },
            body: JSON.stringify({
                model: cfg.model || 'gpt-4o-mini',
                temperature: Number(cfg.temperature ?? 0.6),
                max_tokens: Number(cfg.maxTokens ?? 700),
                messages: [
                    { role: 'system', content: '你只输出 JSON，不解释。' },
                    { role: 'user', content: prompt },
                ],
            }),
        },
    };
}

export function parseApiResponse(json) {
    const choice = json?.choices?.[0];
    if (choice) {
        if (typeof choice.message?.content === 'string') return choice.message.content;
        if (Array.isArray(choice.message?.content)) {
            return choice.message.content.map(part => part?.text || '').join('');
        }
        if (typeof choice.text === 'string') return choice.text;
    }
    if (typeof json?.content === 'string') return json.content;
    return '';
}
