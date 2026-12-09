/**
 * Status HUD — pure helpers (no DOM, no host API).
 */

export const KIND_GAUGE = 'gauge';
export const KIND_COUNTER = 'counter';
export const KIND_TEXT = 'text';

export function defaultFields() {
    return [
        { id: 'energy', label: '精力', kind: KIND_GAUGE, value: 6, max: 6 },
        { id: 'insomnia', label: '失眠', kind: KIND_COUNTER, value: 0, max: 0 },
        { id: 'train', label: '锻炼', kind: KIND_COUNTER, value: 0, max: 3 },
        { id: 'familiar', label: '眷属', kind: KIND_COUNTER, value: 0, max: 3 },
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
    const label = String(raw.label || '').trim() || '属性';
    const max = Math.max(0, clampInt(raw.max, 0, 999));
    const value = kind === KIND_TEXT
        ? String(raw.value ?? '')
        : clampInt(raw.value, 0, max > 0 ? max : 999);
    return {
        id: typeof raw.id === 'string' && raw.id ? raw.id : `f${Math.random().toString(36).slice(2, 8)}`,
        label,
        kind,
        value,
        max,
    };
}

export function normalizeState(raw) {
    const fields = Array.isArray(raw?.fields)
        ? raw.fields.map(normalizeField).filter(Boolean)
        : null;
    return { fields: fields && fields.length ? fields : defaultFields() };
}

const PATTERNS = {
    energy: /精力[^\d\n]{0,24}?(\d{1,3})\s*[\/／]\s*(\d{1,3})/,
    insomnia: /失眠[^\d\n]{0,24}?(\d{1,3})/,
    train: /锻炼[^\d\n]{0,24}?(\d{1,3})\s*[\/／]\s*(\d{1,3})/,
    familiar: /眷属[^\d\n]{0,24}?(\d{1,3})\s*[\/／]\s*(\d{1,3})/,
};

/**
 * 从一条消息里读取「状态栏」文本。
 * @param {string} text
 * @returns {{energy?:{value:number,max:number}, insomnia?:{value:number}, train?:{value:number,max:number}, familiar?:{value:number,max:number}}}
 */
export function parseStatusBar(text) {
    const src = String(text || '');
    const out = {};
    let m = src.match(PATTERNS.energy);
    if (m) out.energy = { value: +m[1], max: +m[2] };
    m = src.match(PATTERNS.insomnia);
    if (m) out.insomnia = { value: +m[1] };
    m = src.match(PATTERNS.train);
    if (m) out.train = { value: +m[1], max: +m[2] };
    m = src.match(PATTERNS.familiar);
    if (m) out.familiar = { value: +m[1], max: +m[2] };
    return out;
}

export function applyParsed(state, parsed) {
    const fields = state.fields.map(f => ({ ...f }));
    const byId = id => fields.find(f => f.id === id);
    if (parsed.energy) {
        const f = byId('energy');
        if (f) {
            if (parsed.energy.max > 0) f.max = clampInt(parsed.energy.max, 1, 999);
            f.value = clampInt(parsed.energy.value, 0, f.max);
        }
    }
    for (const id of ['insomnia', 'train', 'familiar']) {
        const hit = parsed[id];
        const f = byId(id);
        if (!hit || !f) continue;
        if (typeof hit.max === 'number' && hit.max > 0) f.max = clampInt(hit.max, 0, 999);
        f.value = clampInt(hit.value, 0, f.max > 0 ? f.max : 999);
    }
    return { fields };
}
