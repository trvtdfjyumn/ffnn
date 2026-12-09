/**
 * Status HUD — 可拖动的状态悬浮窗
 *
 * 一个常驻的小窗口，显示精力格和任意自定义属性。
 * - 拖动标题栏移动位置，位置记在本机
 * - 点精力格快速设定，＋/－ 一格一格调
 * - 可自动读最后一条消息里的状态栏（如「精力 ███░░░ 3/6」）
 * - 状态跟着聊天走，每个聊天各自一份
 */

import {
    KIND_COUNTER,
    KIND_GAUGE,
    applyParsed,
    clampInt,
    defaultFields,
    normalizeState,
    parseStatusBar,
} from './lib.js';

const NS = 'status-hud';
const ROOT_ID = 'ttsh-root';
const LS_POS = 'ttsh.pos';
const LS_CFG = 'ttsh.cfg';

let ctx = null;
let state = null;
let cfg = { autoParse: true, collapsed: false };
let pos = null;
let els = {};
let drag = null;
let toastTimer = null;
let editing = null;

boot().catch(error => console.error('[status-hud] boot failed', error));

async function boot() {
    try {
        await (window.__TAURITAVERN__?.ready ?? window.__TAURITAVERN_MAIN_READY__);
    } catch (error) {
        console.warn('[status-hud] host ready rejected', error);
    }

    ctx = await waitFor(() => window.SillyTavern?.getContext?.(), 15000, 100);
    if (!ctx) {
        console.warn('[status-hud] SillyTavern context unavailable');
    }

    cfg = loadCfg();
    pos = loadPos();
    await loadState();

    buildUI();
    bindHostEvents();
    render();
    applyPos();
    applyCollapsed();
    updateAutoParseBox();

    window.addEventListener('resize', () => {
        if (!pos) return;
        applyPos();
    });
}

function waitFor(getter, timeout = 15000, step = 100) {
    return new Promise(resolve => {
        const started = Date.now();
        const tick = () => {
            let value = null;
            try {
                value = getter();
            } catch {
                value = null;
            }
            if (value) return resolve(value);
            if (Date.now() - started >= timeout) return resolve(null);
            window.setTimeout(tick, step);
        };
        tick();
    });
}

/* ------------------------------------------------------------------ *
 * 设置与本机存储
 * ------------------------------------------------------------------ */

function loadCfg() {
    try {
        const raw = window.localStorage.getItem(LS_CFG);
        if (!raw) return { autoParse: true, collapsed: false };
        const parsed = JSON.parse(raw);
        return { autoParse: parsed?.autoParse !== false, collapsed: Boolean(parsed?.collapsed) };
    } catch {
        return { autoParse: true, collapsed: false };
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
        const raw = window.localStorage.getItem(LS_POS);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (typeof parsed?.x === 'number' && typeof parsed?.y === 'number') {
            return { x: parsed.x, y: parsed.y };
        }
    } catch {
        /* ignore */
    }
    return null;
}

function savePos() {
    if (!pos) return;
    try {
        window.localStorage.setItem(LS_POS, JSON.stringify(pos));
    } catch (error) {
        console.warn('[status-hud] save pos failed', error);
    }
}

/* ------------------------------------------------------------------ *
 * 聊天内状态
 * ------------------------------------------------------------------ */

async function loadState() {
    const meta = readChatMeta();
    state = normalizeState(meta);

    if (!meta) {
        state = { fields: defaultFields() };
        writeChatMeta({ fields: state.fields });
    }
}

function readChatMeta() {
    try {
        return ctx?.chatMetadata?.extensions?.[NS] || null;
    } catch {
        return null;
    }
}

function writeChatMeta(value) {
    const metadata = ctx?.chatMetadata;
    if (!metadata) return;
    if (!metadata.extensions || typeof metadata.extensions !== 'object') {
        metadata.extensions = {};
    }
    metadata.extensions[NS] = value;
    try {
        (ctx.saveMetadataDebounced || ctx.saveMetadata)?.();
    } catch (error) {
        console.warn('[status-hud] save metadata failed', error);
    }
}

function persist() {
    writeChatMeta({ fields: state.fields });
}

/* ------------------------------------------------------------------ *
 * 界面
 * ------------------------------------------------------------------ */

function buildUI() {
    if (document.getElementById(ROOT_ID)) return;

    const root = document.createElement('div');
    root.id = ROOT_ID;
    root.innerHTML = `
<div class="ttsh-win" role="region" aria-label="状态悬浮窗">
    <div class="ttsh-head" data-act="drag">
        <span class="ttsh-title"><i class="fa-solid fa-heart-pulse"></i><span>状态</span></span>
        <span class="ttsh-mini" id="ttsh-mini"></span>
        <span class="ttsh-head-actions">
            <button type="button" class="ttsh-btn" data-act="collapse" title="收起 / 展开" aria-label="收起或展开"><i class="fa-solid fa-chevron-up"></i></button>
            <button type="button" class="ttsh-btn" data-act="reset" title="重置本聊天的状态" aria-label="重置"><i class="fa-solid fa-rotate-left"></i></button>
        </span>
    </div>
    <div class="ttsh-body" id="ttsh-body"></div>
    <div class="ttsh-foot" id="ttsh-foot">
        <button type="button" class="ttsh-btn ttsh-add" data-act="add"><i class="fa-solid fa-plus"></i><span>加一项</span></button>
        <label class="ttsh-toggle"><input type="checkbox" id="ttsh-autoparse"><span>读状态栏</span></label>
    </div>
</div>`;

    document.body.appendChild(root);
    els.root = root;
    els.body = root.querySelector('#ttsh-body');
    els.foot = root.querySelector('#ttsh-foot');
    els.mini = root.querySelector('#ttsh-mini');
    els.autoparse = root.querySelector('#ttsh-autoparse');
    els.head = root.querySelector('.ttsh-head');

    els.head.addEventListener('pointerdown', startDrag);
    root.addEventListener('click', onClick);
    els.autoparse.addEventListener('change', () => {
        cfg.autoParse = els.autoparse.checked;
        saveCfg();
        if (cfg.autoParse) syncFromChat();
        toast(cfg.autoParse ? '已开启：自动读取状态栏' : '已关闭自动读取');
    });
}

function onClick(event) {
    const target = event.target.closest('[data-act]');
    if (!target) return;
    const act = target.dataset.act;
    if (act === 'collapse') {
        cfg.collapsed = !cfg.collapsed;
        saveCfg();
        applyCollapsed();
    } else if (act === 'reset') {
        resetState();
    } else if (act === 'add') {
        showAddForm();
    }
}

function applyCollapsed() {
    const root = document.getElementById(ROOT_ID);
    if (!root) return;
    root.classList.toggle('is-collapsed', Boolean(cfg.collapsed));
    const icon = root.querySelector('[data-act="collapse"] i');
    if (icon) icon.className = cfg.collapsed ? 'fa-solid fa-chevron-down' : 'fa-solid fa-chevron-up';
}

function updateAutoParseBox() {
    if (els.autoparse) els.autoparse.checked = cfg.autoParse;
}

function render() {
    if (!els.body) return;
    els.body.innerHTML = '';
    for (const field of state.fields) {
        els.body.appendChild(renderRow(field));
    }
    const energy = state.fields.find(f => f.id === 'energy');
    if (els.mini) els.mini.textContent = energy ? `精力 ${energy.value}/${energy.max}` : '';
    els.root.classList.toggle('is-collapsed', Boolean(cfg.collapsed));
}

function renderRow(field) {
    const row = document.createElement('div');
    row.className = 'ttsh-row';
    row.dataset.id = field.id;

    const label = document.createElement('button');
    label.type = 'button';
    label.className = 'ttsh-label';
    label.title = '点击编辑这一项';
    label.textContent = field.label;
    label.addEventListener('click', () => editField(field, row));
    row.appendChild(label);

    if (field.kind === KIND_GAUGE) {
        const blocks = document.createElement('div');
        blocks.className = 'ttsh-blocks';
        const max = Math.max(1, field.max || 1);
        for (let i = 0; i < max; i++) {
            const block = document.createElement('button');
            block.type = 'button';
            block.className = `ttsh-block${i < field.value ? ' is-on' : ''}`;
            block.dataset.set = String(i + 1);
            block.setAttribute('aria-label', `设为 ${i + 1}`);
            blocks.appendChild(block);
        }
        blocks.addEventListener('click', event => {
            const hit = event.target.closest('.ttsh-block');
            if (!hit) return;
            field.value = clampInt(Number(hit.dataset.set), 0, field.max || max);
            commit();
        });
        row.appendChild(blocks);
    }

    const num = document.createElement('span');
    num.className = 'ttsh-num';
    num.textContent = field.kind === KIND_GAUGE
        ? `${field.value}/${field.max}`
        : (field.max > 0 ? `${field.value}/${field.max}` : String(field.value));
    row.appendChild(num);

    if (field.kind !== 'text') {
        const minus = smallBtn('−', () => {
            field.value = clampInt(field.value - 1, 0, field.max > 0 ? field.max : 999);
            commit();
        });
        const plus = smallBtn('+', () => {
            field.value = clampInt(field.value + 1, 0, field.max > 0 ? field.max : 999);
            commit();
        });
        row.appendChild(minus);
        row.appendChild(plus);
    }

    if (field.max > 0 && field.kind === KIND_GAUGE) {
        const total = document.createElement('span');
        total.className = 'ttsh-hint';
        total.textContent = '格';
        row.appendChild(total);
    }

    return row;
}

function smallBtn(text, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ttsh-step';
    button.textContent = text;
    button.addEventListener('click', handler);
    return button;
}

function commit() {
    persist();
    render();
}

async function editField(field, row) {
    if (editing) return;
    editing = true;

    row.innerHTML = '';
    const nameInput = document.createElement('input');
    nameInput.className = 'ttsh-input';
    nameInput.value = field.label;
    nameInput.maxLength = 12;
    nameInput.setAttribute('aria-label', '属性名');

    const maxInput = document.createElement('input');
    maxInput.className = 'ttsh-input ttsh-input-max';
    maxInput.type = 'number';
    maxInput.min = '0';
    maxInput.max = '999';
    maxInput.value = String(field.max || 0);
    maxInput.setAttribute('aria-label', '上限，0 表示不限');
    maxInput.title = '上限（0 = 不限）';

    const save = smallBtn('✓', () => {
        field.label = String(nameInput.value || '').trim() || field.label;
        field.max = Math.max(0, clampInt(maxInput.value, 0, 999));
        if (field.kind === KIND_GAUGE && field.max === 0) field.max = 1;
        field.value = clampInt(field.value, 0, field.max > 0 ? field.max : 999);
        editing = null;
        commit();
    });
    const remove = smallBtn('✕', () => {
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
    const cancel = smallBtn('↺', () => {
        editing = null;
        render();
    });

    const wrap = document.createElement('div');
    wrap.className = 'ttsh-edit';
    wrap.appendChild(nameInput);
    wrap.appendChild(maxInput);
    wrap.appendChild(save);
    wrap.appendChild(remove);
    wrap.appendChild(cancel);
    row.appendChild(wrap);
    nameInput.focus();
    nameInput.select();
}

function showAddForm() {
    if (editing) return;
    editing = true;

    const box = document.createElement('div');
    box.className = 'ttsh-addform';

    const name = document.createElement('input');
    name.className = 'ttsh-input';
    name.placeholder = '属性名，如 理智 / 体力';
    name.maxLength = 12;

    const kind = document.createElement('select');
    kind.className = 'ttsh-input ttsh-select';
    kind.innerHTML = '<option value="counter">计数</option><option value="gauge">格子条</option>';

    const max = document.createElement('input');
    max.className = 'ttsh-input ttsh-input-max';
    max.type = 'number';
    max.min = '0';
    max.max = '999';
    max.placeholder = '上限';
    max.value = '0';
    max.title = '上限，0 表示不限';

    const ok = smallBtn('添加', () => {
        const label = String(name.value || '').trim();
        if (!label) {
            toast('先填个名字');
            return;
        }
        const kindValue = kind.value === KIND_GAUGE ? KIND_GAUGE : KIND_COUNTER;
        const cap = Math.max(0, clampInt(max.value, 0, 999));
        state.fields.push({
            id: `f${Date.now().toString(36)}`,
            label,
            kind: kindValue,
            value: 0,
            max: kindValue === KIND_GAUGE ? Math.max(1, cap) : cap,
        });
        editing = null;
        box.remove();
        commit();
    });
    const no = smallBtn('取消', () => {
        editing = null;
        box.remove();
    });

    box.appendChild(name);
    box.appendChild(kind);
    box.appendChild(max);
    box.appendChild(ok);
    box.appendChild(no);
    els.foot.parentElement.insertBefore(box, els.foot);
    name.focus();
}

function resetState() {
    state = { fields: defaultFields() };
    editing = null;
    persist();
    render();
    toast('已重置本聊天状态');
}

/* ------------------------------------------------------------------ *
 * 拖动
 * ------------------------------------------------------------------ */

function startDrag(event) {
    if (event.target.closest('button')) return;
    const win = document.querySelector(`#${ROOT_ID} .ttsh-win`);
    if (!win) return;
    const rect = win.getBoundingClientRect();
    drag = {
        dx: event.clientX - rect.left,
        dy: event.clientY - rect.top,
        w: rect.width,
        h: rect.height,
    };
    document.getElementById(ROOT_ID).classList.add('is-dragging');
    window.addEventListener('pointermove', onDrag);
    window.addEventListener('pointerup', endDrag, { once: true });
    window.addEventListener('pointercancel', endDrag, { once: true });
    event.preventDefault();
}

function onDrag(event) {
    if (!drag) return;
    const root = document.getElementById(ROOT_ID);
    if (!root) return;
    const maxX = Math.max(4, window.innerWidth - drag.w - 8);
    const maxY = Math.max(4, window.innerHeight - drag.h - 8);
    pos = {
        x: clampInt(event.clientX - drag.dx, 4, maxX),
        y: clampInt(event.clientY - drag.dy, 4, maxY),
    };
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
        const y = Math.max(80, Math.round(window.innerHeight * 0.18));
        pos = { x: Math.max(8, window.innerWidth - 300), y };
    }
    const win = root.querySelector('.ttsh-win');
    const width = win ? win.offsetWidth || 272 : 272;
    const height = win ? win.offsetHeight || 60 : 60;
    pos = {
        x: clampInt(pos.x, 4, Math.max(4, window.innerWidth - width - 4)),
        y: clampInt(pos.y, 4, Math.max(4, window.innerHeight - height - 4)),
    };
    root.style.left = `${pos.x}px`;
    root.style.top = `${pos.y}px`;
}

/* ------------------------------------------------------------------ *
 * 与宿主事件
 * ------------------------------------------------------------------ */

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
            if (cfg.autoParse) syncFromChat();
        });
    }
}

function syncFromChat() {
    if (!ctx?.chat?.length) return;
    const last = ctx.chat[ctx.chat.length - 1];
    const text = last?.mes || '';
    const parsed = parseStatusBar(text);
    if (!Object.keys(parsed).length) return;
    state = applyParsed(state, parsed);
    persist();
    render();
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
    toastTimer = window.setTimeout(() => node.classList.remove('is-show'), 1800);
}
