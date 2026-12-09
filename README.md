# 状态悬浮窗（Status HUD）

给 TauriTavern / SillyTavern 用的**可拖动状态小窗**。常驻在界面上，一眼看到精力格和任意自定义属性，不用再往上翻状态栏。

## 能做什么

- **精力格**：一格一格显示，点格子直接设定，`＋ / －` 一格一格加减
- **自定义属性**：理智、体力、眷属数、失眠天数……想加几项加几项；计数或格子条两种样式
- **自动读状态栏**：勾上「读状态栏」，AI 每回复一条，就自动从消息里读
  `精力 ███░░░ 3/6　失眠 1　锻炼 2/3　眷属 1/3`
- **可拖动**：按住标题栏拖到任意位置，位置记在本机
- **可收起**：点标题栏的 `⌃` 收成一条，只剩「精力 3/6」
- **每个聊天各自一份**：状态跟着聊天走，换聊天自动切换

## 安装

### TauriTavern

扩展抽屉 → **安装扩展** → 填本目录所在的 Git 地址；或手动把整个 `status-hud/` 文件夹放到：

```
<数据目录>/default-user/extensions/status-hud/
```

刷新页面。扩展菜单里会出现「状态悬浮窗」。

### SillyTavern

把 `status-hud/` 放进 `public/scripts/extensions/third-party/status-hud/`，刷新。

## 用法

1. 装好后界面上会出现一个小窗，拖到顺手的位置
2. 点属性名 → 改名 / 改上限 / 删除
3. 点「加一项」→ 新属性（计数或格子条），上限填 `0` 表示不限
4. 勾「读状态栏」→ 自动跟随 AI 的状态栏
5. 点标题栏 `↺` → 重置本聊天状态

## 数据存在哪

- 当前属性值：写进**聊天自己的 metadata**（`chat_metadata.extensions['status-hud']`），随聊天文件走
- 窗口位置、是否收起、是否自动读状态栏：本机 `localStorage`

## 开发

```
status-hud/
├── manifest.json
├── index.js       # 窗口、拖动、渲染、事件
├── lib.js         # 解析状态栏、字段规范化（纯函数）
├── style.css
└── tests/lib.test.mjs
```

```bash
node --test tests/lib.test.mjs
```
