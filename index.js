/**
 * 状态面板 v2 — 可拖动、可折叠、可被 AI 生成、可读写剧情的面板
 *
 * 三个页签：
 *   状态  字段表（格子 / 数字 / 文本），自动读聊天里的【状态】块
 *   剧情  读最近对话、AI 摘要、保存到本聊天、作为系统消息插入
 *   设置  使用酒馆已连模型，或自带 OpenAI 兼容 API
 */

import {
    KIND_COUNTER,
    KIND_GAUGE,
    KIND_TEXT,
    applyParsed,
    buildApiRequest,
    buildPlotPrompt,
    buildStatusPrompt,
    buildTranscript,
    clampInt,
    defaultFields,
    extractJson,
    formatField,
    mergeAiResult,
    normalizeField,
    normalizeState,
    parseApiResponse,
    parseStatusBar,
    serializeState,
    stripHtml,
} from './lib.js';

const NS = 'status-hud';
const ROOT_ID = 'ttsh-root';
const LS_POS = 'ttsh.pos';
const LS_CFG = 'ttsh.cfg';

const DEFAULT_CFG = {
    autoParse: true,
    autoAdd: true,
    collapsed: false,
    tab: 'status',
    mode: 'tavern',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4o-mini',
    apiKey: '',
    temperature: 0.5,
    maxTokens: 700,
    depth: 8,
};

let ctx = null;
let state = null;
let cfg = { ...DEFAULT_CFG };
let pos = null;
let els = {};
let drag = null;
let toastTimer = null;
let editing = null;
let busy = false;
let plotDraft = '';

boot().catch(error => console.error('[status-hud] boot failed', error));

async function boot() {
    try {
        await (window.__TAURITAVERN__?.ready ?? window.__TAURITAVERN_MAIN_READY__);
    } catch (error) {
        console.warn('[status-hud] host ready rejected', error);
    }

    ctx = await waitFor(() => window.SillyTavern?.getContext?.(), 15000, 100);
    if (!ctx) console.warn('[status-hud] SillyTavern context unavailable');

    cfg = loadCfg();
    pos = loadPos();
    await loadState();

    buildUI();
    bindHostEvents();
    render();
    applyPos();
    applyCollapsed();
}

function waitFor(getter, timeout = 15000, step = 100) {
    return new Promise(resolve => {
        const started = Date.now();
        const tick = () => {
            let value = null;
            try { value = getter(); } catch { value = null; }
            if (value) return resolve(value);
            if (Date.now() - started >= timeout) return resolve(null);
            window.setTimeout(tick, step);
        };
        tick();
    });
}

/* ------------------------------------------------------------------ *
 * 存储
 * ------------------------------------------------------------------ */

function loadCfg() {
    try {
        const raw = window.localStorage.getItem(LS_CFG);
        return raw ? { ...DEFAULT_CFG, ...JSON.parse(raw) } : { ...DEFAULT_CFG };
    } catch {
        return { ...DEFAULT_CFG };
    }
}

function saveCfg() {
    try {
        window.localStorage.setItem(LS_CFG, JSON.stringify(cfg));
    } catch (error) {
        console.warn('[status-hud] save cfg failed', error);
    }
}

function loadPos() {
    try {
        const parsed = JSON.parse(window.localStorage.getItem(LS_POS) || 'null');
        if (parsed && typeof parsed.x === 'number') return parsed;
    } catch { /* ignore */ }
    return null;
}

function savePos() {
    try {
        window.localStorage.setItem(LS_POS, JSON.stringify(pos));
    } catch { /* ignore */ }
}

async function loadState() {
    state = normalizeState(ctx?.chatMetadata?.extensions?.[NS]);
    plotDraft = state.plot || '';
    if (!ctx?.chatMetadata?.extensions?.[NS]) persist();
}

function persist() {
    const metadata = ctx?.chatMetadata;
    if (!metadata) return;
    if (!metadata.extensions || typeof metadata.extensions !== 'object') metadata.extensions = {};
    metadata.extensions[NS] = {
        fields: state.fields,
        plot: state.plot,
        updatedAt: Date.now(),
    };
    try {
        (ctx.saveMetadataDebounced || ctx.saveMetadata)?.();
    } catch (error) {
        console.warn('[status-hud] save metadata failed', error);
    }
}

/* ------------------------------------------------------------------ *
 * 界面骨架
 * ------------------------------------------------------------------ */

function buildUI() {
    if (document.getElementById(ROOT_ID)) return;

    const root = document.createElement('div');
    root.id = ROOT_ID;
    root.innerHTML = `
<div class="ttsh-win" role="region" aria-label="状态面板">
    <div class="ttsh-head" data-act="drag">
        <span class="ttsh-title"><i class="fa-solid fa-heart-pulse"></i><span>状态</span></span>
        <span class="ttsh-mini" id="ttsh-mini"></span>
        <span class="ttsh-head-actions">
            <button type="button" class="ttsh-btn" data-act="collapse" title="收起 / 展开"><i class="fa-solid fa-chevron-up"></i></button>
            <button type="button" class="ttsh-btn" data-act="reset" title="重置本聊天"><i class="fa-solid fa-rotate-left"></i></button>
        </span>
    </div>
    <div class="ttsh-tabs" id="ttsh-tabs">
        <button type="button" data-tab="status">状态</button>
        <button type="button" data-tab="plot">剧情</button>
        <button type="button" data-tab="config">设置</button>
    </div>
    <div class="ttsh-body" id="ttsh-body"></div>
    <div class="ttsh-foot" id="ttsh-foot"></div>
</div>`;

    document.body.appendChild(root);
    els.root = root;
    els.body = root.querySelector('#ttsh-body');
    els.foot = root.querySelector('#ttsh-foot');
    els.mini = root.querySelector('#ttsh-mini');
    els.head = root.querySelector('.ttsh-head');
    els.tabs = root.querySelector('#ttsh-tabs');

    els.head.addEventListener('pointerdown', startDrag);
    root.addEventListener('click', onClickTab);
    els.tabs.addEventListener('click', event => {
        const hit = event.target.closest('[data-tab]');
        if (!hit) return;
        cfg.tab = hit.dataset.tab;
        saveCfg();
        render();
    });
}

function onClickTab(event) {
    const target = event.target.closest('[data-act]');
    if (!target) return;
    if (target.dataset.act === 'collapse') {
        cfg.collapsed = !cfg.collapsed;
        saveCfg();
        applyCollapsed();
    } else if (target.dataset.act === 'reset') {
        state = { fields: defaultFields(), plot: '', updatedAt: Date.now() };
        plotDraft = '';
        persist();
        render();
        toast('已重置本聊天');
    }
}

function applyCollapsed() {
    const root = document.getElementById(ROOT_ID);
    if (!root) return;
    root.classList.toggle('is-collapsed', Boolean(cfg.collapsed));
    const icon = root.querySelector('[data-act="collapse"] i');
    if (icon) icon.className = cfg.collapsed ? 'fa-solid fa-chevron-down' : 'fa-solid fa-chevron-up';
}

/* ------------------------------------------------------------------ *
 * 渲染
 * ------------------------------------------------------------------ */

function render() {
    if (!els.body) return;
    els.tabs.querySelectorAll('[data-tab]').forEach(btn => {
        btn.classList.toggle('is-on', btn.dataset.tab === cfg.tab);
    });
    els.body.innerHTML = '';
    els.foot.innerHTML = '';
    if (cfg.tab === 'status') renderStatus();
    else if (cfg.tab === 'plot') renderPlot();
    else renderConfig();

    const energy = state.fields.find(f => f.kind === KIND_GAUGE) || state.fields[0];
    if (els.mini) els.mini.textContent = energy ? formatField(energy) : '';
}

function button(text, handler, cls = '') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ttsh-act ${cls}`.trim();
    btn.textContent = text;
    btn.addEventListener('click', handler);
    return btn;
}

function renderStatus() {
    for (const field of state.fields) els.body.appendChild(renderRow(field));

    els.foot.appendChild(button('＋ 加一项', addField, 'is-ghost'));
    els.foot.appendChild(button('AI 生成', generateStatus, 'is-primary'));
    const label = document.createElement('label');
    label.className = 'ttsh-toggle';
    label.innerHTML = `<input type="checkbox" ${cfg.autoParse ? 'checked' : ''}><span>读状态栏</span>`;
    label.querySelector('input').addEventListener('change', event => {
        cfg.autoParse = event.target.checked;
        saveCfg();
        if (cfg.autoParse) syncFromChat();
    });
    els.foot.appendChild(label);
}

function renderRow(field) {
    const row = document.createElement('div');
    row.className = 'ttsh-row';
    row.dataset.id = field.id;

    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'ttsh-label';
    name.textContent = field.label;
    name.title = '点击编辑这一项';
    name.addEventListener('click', () => editField(field, row));
    row.appendChild(name);

    if (field.kind === KIND_GAUGE) {
        const blocks = document.createElement('div');
        blocks.className = 'ttsh-blocks';
        const max = Math.max(1, Math.min(field.max || 1, 20));
        for (let i = 0; i < max; i += 1) {
            const cell = document.createElement('button');
            cell.type = 'button';
            cell.className = `ttsh-block${i < field.value ? ' is-on' : ''}`;
            cell.dataset.set = String(i + 1);
            blocks.appendChild(cell);
        }
        blocks.addEventListener('click', event => {
            const hit = event.target.closest('.ttsh-block');
            if (!hit) return;
            field.value = clampInt(Number(hit.dataset.set), 0, field.max || max);
            commit();
        });
        row.appendChild(blocks);
    }

    if (field.kind === KIND_TEXT) {
        const input = document.createElement('input');
        input.className = 'ttsh-text';
        input.value = field.value || '';
        input.maxLength = 80;
        input.placeholder = '文本';
        input.addEventListener('change', () => {
            field.value = input.value.slice(0, 80);
            commit();
        });
        row.appendChild(input);
    } else {
        const num = document.createElement('span');
        num.className = 'ttsh-num';
        num.textContent = field.kind === KIND_GAUGE
            ? `${field.value}/${field.max}`
            : `${field.value}${field.suffix || ''}${field.max > 0 ? `/${field.max}` : ''}`;
        row.appendChild(num);

        row.appendChild(stepButton('−', () => {
            field.value = clampInt(field.value - 1, 0, field.max > 0 ? field.max : 999);
            commit();
        }));
        row.appendChild(stepButton('+', () => {
            field.value = clampInt(field.value + 1, 0, field.max > 0 ? field.max : 999);
            commit();
        }));
    }

    return row;
}

function stepButton(text, handler) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ttsh-step';
    btn.textContent = text;
    btn.addEventListener('click', handler);
    return btn;
}

function commit() {
    state.updatedAt = Date.now();
    persist();
    render();
}

function editField(field, row) {
    if (editing) return;
    editing = true;
    row.innerHTML = '';

    const nameInput = document.createElement('input');
    nameInput.className = 'ttsh-input';
    nameInput.value = field.label;
    nameInput.maxLength = 12;

    const kindSelect = document.createElement('select');
    kindSelect.className = 'ttsh-input ttsh-select';
    kindSelect.innerHTML = `
        <option value="gauge">格子</option>
        <option value="counter">数字</option>
        <option value="text">文本</option>`;
    kindSelect.value = field.kind;

    const maxInput = document.createElement('input');
    maxInput.className = 'ttsh-input ttsh-input-max';
    maxInput.type = 'number';
    maxInput.min = '0';
    maxInput.max = '999';
    maxInput.value = String(field.max || 0);
    maxInput.title = '上限（0 = 不限）';

    const save = stepButton('✓', () => {
        field.label = String(nameInput.value || '').trim().slice(0, 12) || field.label;
        field.kind = kindSelect.value;
        field.max = Math.max(0, clampInt(maxInput.value, 0, 999));
        if (field.kind === KIND_GAUGE && field.max === 0) field.max = 1;
        if (field.kind === KIND_TEXT) field.value = String(field.value ?? '');
        else field.value = clampInt(field.value, 0, field.max > 0 ? field.max : 999);
        editing = null;
        commit();
    });
    const remove = stepButton('✕', () => {
        if (state.fields.length <= 1) {
            editing = null;
            render();
            toast('至少保留一项');
            return;
        }
        state.fields = state.fields.filter(item => item.id !== field.id);
        editing = null;
        commit();
    });
    const cancel = stepButton('↺', () => {
        editing = null;
        render();
    });

    const wrap = document.createElement('div');
    wrap.className = 'ttsh-edit';
    wrap.append(nameInput, kindSelect, maxInput, save, remove, cancel);
    row.appendChild(wrap);
    nameInput.focus();
}

function addField() {
    if (editing) return;
    editing = true;

    const box = document.createElement('div');
    box.className = 'ttsh-addform';

    const name = document.createElement('input');
    name.className = 'ttsh-input';
    name.placeholder = '名称，如 饱食 / 疾病';
    name.maxLength = 12;

    const kind = document.createElement('select');
    kind.className = 'ttsh-input ttsh-select';
    kind.innerHTML = '<option value="counter">数字</option><option value="gauge">格子</option><option value="text">文本</option>';

    const max = document.createElement('input');
    max.className = 'ttsh-input ttsh-input-max';
    max.type = 'number';
    max.min = '0';
    max.max = '999';
    max.value = '0';
    max.placeholder = '上限';

    const ok = stepButton('添加', () => {
        const label = String(name.value || '').trim();
        if (!label) { toast('先填个名字'); return; }
        const kindValue = kind.value;
        const cap = Math.max(0, clampInt(max.value, 0, 999));
        state.fields.push(normalizeField({
            id: `f${Date.now().toString(36)}`,
            label,
            kind: kindValue,
            value: kindValue === KIND_TEXT ? '' : 0,
            max: kindValue === KIND_TEXT ? 0 : cap,
        }));
        editing = null;
        box.remove();
        commit();
    });
    const no = stepButton('取消', () => {
        editing = null;
        box.remove();
    });

    box.append(name, kind, max, ok, no);
    els.body.appendChild(box);
    name.focus();
}

/* ------------------------------------------------------------------ *
 * 剧情页
 * ------------------------------------------------------------------ */

function renderPlot() {
    const area = document.createElement('textarea');
    area.className = 'ttsh-plot';
    area.value = plotDraft;
    area.placeholder = '剧情锚点：AI 摘要或自己写。保存后随本聊天存档。';
    area.addEventListener('input', () => { plotDraft = area.value; });
    els.body.appendChild(area);

    const tools = document.createElement('div');
    tools.className = 'ttsh-tools';
    tools.append(
        button('读取最近', () => {
            const recent = recentMessages(4);
            plotDraft = recent.map(m => `[${m.isUser ? '我' : m.name || '角色'}] ${stripHtml(m.text).slice(0, 120)}`).join('\n');
            area.value = plotDraft;
            toast('已读取最近 4 条');
        }),
        button('AI 摘要', generatePlot, 'is-primary'),
        button('保存', () => {
            state.plot = plotDraft;
            persist();
            toast('剧情已存入本聊天');
        }),
        button('插入聊天', insertPlot),
        button('复制', async () => {
            try {
                await navigator.clipboard.writeText(plotDraft);
                toast('已复制');
            } catch {
                toast('复制失败');
            }
        }),
    );
    els.body.appendChild(tools);
}

async function generatePlot() {
    if (busy) return;
    const messages = recentMessages(cfg.depth);
    if (!messages.length) { toast('这个聊天还没有消息'); return; }
    busy = true;
    toast('正在生成剧情摘要…');
    try {
        const text = await callModel(buildPlotPrompt(messages, cfg.depth));
        plotDraft = String(text || '').trim().slice(0, 1200);
        state.plot = plotDraft;
        persist();
        render();
        toast('剧情摘要已更新');
    } catch (error) {
        console.error('[status-hud] plot failed', error);
        toast(`生成失败：${error.message || error}`);
    } finally {
        busy = false;
    }
}

function insertPlot() {
    const text = String(plotDraft || '').trim();
    if (!text) { toast('先写点东西'); return; }
    if (!window.confirm('把这段剧情作为系统消息插入本聊天？')) return;
    const chat = ctx?.chat;
    if (!Array.isArray(chat)) { toast('读不到聊天'); return; }
    chat.push({
        name: '剧情锚点',
        is_user: false,
        is_system: true,
        send_date: Date.now(),
        mes: `【剧情锚点】\n${text}`,
        extra: {},
    });
    try {
        ctx?.saveChat?.();
        ctx?.reloadCurrentChat?.();
        toast('已插入聊天');
    } catch (error) {
        console.warn('[status-hud] insert failed', error);
        toast('插入后需要刷新页面');
    }
}

/* ------------------------------------------------------------------ *
 * 设置页
 * ------------------------------------------------------------------ */

function renderConfig() {
    const box = document.createElement('div');
    box.className = 'ttsh-cfg';

    const row = (labelText, node) => {
        const wrap = document.createElement('label');
        wrap.className = 'ttsh-cfgrow';
        const span = document.createElement('span');
        span.textContent = labelText;
        wrap.append(span, node);
        box.appendChild(wrap);
        return node;
    };

    const mode = document.createElement('select');
    mode.className = 'ttsh-input';
    mode.innerHTML = '<option value="tavern">用酒馆已连的模型</option><option value="api">自定义 API</option>';
    mode.value = cfg.mode;
    mode.addEventListener('change', () => { cfg.mode = mode.value; saveCfg(); render(); });
    row('通道', mode);

    if (cfg.mode === 'api') {
        const endpoint = document.createElement('input');
        endpoint.className = 'ttsh-input';
        endpoint.value = cfg.endpoint;
        endpoint.placeholder = 'https://…/v1/chat/completions';
        endpoint.addEventListener('change', () => { cfg.endpoint = endpoint.value.trim(); saveCfg(); });
        row('接口', endpoint);

        const model = document.createElement('input');
        model.className = 'ttsh-input';
        model.value = cfg.model;
        model.addEventListener('change', () => { cfg.model = model.value.trim(); saveCfg(); });
        row('模型', model);

        const key = document.createElement('input');
        key.className = 'ttsh-input';
        key.type = 'password';
        key.value = cfg.apiKey;
        key.placeholder = 'sk-…（存在本机）';
        key.addEventListener('change', () => { cfg.apiKey = key.value.trim(); saveCfg(); });
        row('密钥', key);
    }

    const depth = document.createElement('input');
    depth.className = 'ttsh-input ttsh-input-max';
    depth.type = 'number';
    depth.min = '1';
    depth.max = '30';
    depth.value = String(cfg.depth);
    depth.addEventListener('change', () => { cfg.depth = clampInt(depth.value, 1, 30); saveCfg(); });
    row('读几条', depth);

    const autoAdd = document.createElement('input');
    autoAdd.type = 'checkbox';
    autoAdd.checked = Boolean(cfg.autoAdd);
    autoAdd.addEventListener('change', () => { cfg.autoAdd = autoAdd.checked; saveCfg(); });
    row('自动新增字段', autoAdd);

    const tools = document.createElement('div');
    tools.className = 'ttsh-tools';
    tools.append(
        button('测试连接', testConnection, 'is-primary'),
        button('写回消息', writeBackToMessage),
        button('导出状态', () => {
            const text = serializeState(state.fields);
            navigator.clipboard?.writeText(text);
            toast('状态栏已复制');
        }),
    );
    box.appendChild(tools);
    els.body.appendChild(box);
}

async function testConnection() {
    if (busy) return;
    busy = true;
    toast('测试中…');
    try {
        const text = await callModel('回复两个字：正常');
        toast(`连接正常：${String(text).trim().slice(0, 20)}`);
    } catch (error) {
        toast(`连接失败：${error.message || error}`);
    } finally {
        busy = false;
    }
}

function writeBackToMessage() {
    const chat = ctx?.chat;
    if (!Array.isArray(chat) || !chat.length) { toast('读不到聊天'); return; }
    const last = chat[chat.length - 1];
    if (last.is_user) { toast('最后一条不是角色消息'); return; }
    const block = serializeState(state.fields);
    const cleaned = stripHtml(last.mes).replace(/【状态】[\s\S]*$/, '').trimEnd();
    last.mes = `${cleaned}\n\n${block}`;
    try {
        ctx?.saveChat?.();
        toast('已写回最后一条消息');
    } catch (error) {
        console.warn('[status-hud] write back failed', error);
        toast('写回后需要刷新页面');
    }
}

/* ------------------------------------------------------------------ *
 * AI 生成状态栏
 * ------------------------------------------------------------------ */

async function generateStatus() {
    if (busy) return;
    const messages = recentMessages(cfg.depth);
    if (!messages.length) { toast('这个聊天还没有消息'); return; }
    busy = true;
    toast('正在生成状态栏…');
    try {
        const text = await callModel(buildStatusPrompt(messages, state.fields, cfg.depth));
        const payload = extractJson(text);
        if (!payload) throw new Error('模型没有返回 JSON');
        const merged = mergeAiResult(state, payload, { autoAdd: cfg.autoAdd });
        state.fields = merged.fields.map(normalizeField).filter(Boolean);
        if (merged.plot) {
            state.plot = merged.plot;
            plotDraft = merged.plot;
        }
        state.updatedAt = Date.now();
        persist();
        render();
        toast(`已更新${merged.added.length ? `，新增 ${merged.added.join('、')}` : ''}`);
    } catch (error) {
        console.error('[status-hud] generate failed', error);
        toast(`生成失败：${error.message || error}`);
    } finally {
        busy = false;
    }
}

/* ------------------------------------------------------------------ *
 * 模型调用
 * ------------------------------------------------------------------ */

function recentMessages(limit) {
    const chat = ctx?.chat;
    if (!Array.isArray(chat) || !chat.length) return [];
    return chat
        .filter(m => m && typeof m.mes === 'string' && m.mes.trim() && !m.is_system)
        .slice(-limit)
        .map(m => ({ isUser: Boolean(m.is_user), name: m.name || '', text: m.mes }));
}

async function callModel(prompt) {
    if (cfg.mode === 'api') {
        const request = buildApiRequest(cfg, prompt);
        if (!request.url) throw new Error('还没填接口地址');
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 60000);
        try {
            const response = await fetch(request.url, { ...request.init, signal: controller.signal });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const json = await response.json();
            return parseApiResponse(json);
        } finally {
            window.clearTimeout(timer);
        }
    }

    const generate = ctx?.generateQuietPrompt;
    if (typeof generate !== 'function') throw new Error('酒馆没提供 generateQuietPrompt');
    try {
        const out = await generate({ quietPrompt: prompt, quietName: '状态面板', responseLength: cfg.maxTokens });
        if (out) return String(out);
    } catch (error) {
        console.warn('[status-hud] quiet prompt object form failed', error);
    }
    const fallback = await generate(prompt, false, '状态面板');
    return String(fallback || '');
}

/* ------------------------------------------------------------------ *
 * 同步聊天
 * ------------------------------------------------------------------ */

function syncFromChat() {
    if (!ctx?.chat?.length) return;
    const last = ctx.chat[ctx.chat.length - 1];
    if (!last || last.is_user) return;
    const parsed = parseStatusBar(last.mes || '', { known: state.fields.map(f => f.label) });
    if (!parsed.length) return;
    const applied = applyParsed(state, parsed, { autoAdd: cfg.autoAdd });
    if (!applied.changed && !applied.added.length) return;
    state.fields = applied.fields;
    state.updatedAt = Date.now();
    persist();
    render();
}

function bindHostEvents() {
    const events = ctx?.eventSource;
    const types = ctx?.eventTypes;
    if (!events || !types) return;

    if (types.CHAT_CHANGED) {
        events.on(types.CHAT_CHANGED, async () => {
            editing = null;
            await loadState();
            render();
            window.setTimeout(syncFromChat, 300);
        });
    }
    if (types.MESSAGE_RECEIVED) {
        events.on(types.MESSAGE_RECEIVED, () => {
            if (cfg.autoParse) window.setTimeout(syncFromChat, 150);
        });
    }
}

/* ------------------------------------------------------------------ *
 * 拖动
 * ------------------------------------------------------------------ */

function startDrag(event) {
    if (event.target.closest('button')) return;
    const win = document.querySelector(`#${ROOT_ID} .ttsh-win`);
    if (!win) return;
    const rect = win.getBoundingClientRect();
    drag = { dx: event.clientX - rect.left, dy: event.clientY - rect.top, w: rect.width, h: rect.height };
    document.getElementById(ROOT_ID).classList.add('is-dragging');
    window.addEventListener('pointermove', onDrag);
    window.addEventListener('pointerup', endDrag, { once: true });
    window.addEventListener('pointercancel', endDrag, { once: true });
    event.preventDefault();
}

function onDrag(event) {
    if (!drag) return;
    const maxX = Math.max(4, window.innerWidth - drag.w - 8);
    const maxY = Math.max(4, window.innerHeight - drag.h - 8);
    pos = { x: clampInt(event.clientX - drag.dx, 4, maxX), y: clampInt(event.clientY - drag.dy, 4, maxY) };
    applyPos();
}

function endDrag() {
    if (!drag) return;
    drag = null;
    document.getElementById(ROOT_ID)?.classList.remove('is-dragging');
    window.removeEventListener('pointermove', onDrag);
    savePos();
}

function applyPos() {
    const root = document.getElementById(ROOT_ID);
    if (!root) return;
    if (!pos) {
        const y = Math.max(70, Math.round(window.innerHeight * 0.16));
        pos = { x: Math.max(8, window.innerWidth - 310), y };
    }
    const win = root.querySelector('.ttsh-win');
    const width = win ? win.offsetWidth || 300 : 300;
    const height = win ? win.offsetHeight || 70 : 70;
    pos = {
        x: clampInt(pos.x, 4, Math.max(4, window.innerWidth - width - 4)),
        y: clampInt(pos.y, 4, Math.max(4, window.innerHeight - height - 4)),
    };
    root.style.left = `${pos.x}px`;
    root.style.top = `${pos.y}px`;
}

/* ------------------------------------------------------------------ *
 * 提示
 * ------------------------------------------------------------------ */

function toast(text) {
    let node = document.getElementById('ttsh-toast');
    if (!node) {
        node = document.createElement('div');
        node.id = 'ttsh-toast';
        document.body.appendChild(node);
    }
    node.textContent = text;
    node.classList.add('is-show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => node.classList.remove('is-show'), 2200);
}
