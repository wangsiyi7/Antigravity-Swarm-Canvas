<div align="center">
  <img src="./assets/logo.svg" alt="Antigravity Swarm Canvas Logo" width="76" height="76" />
  <h1>Antigravity Swarm Canvas</h1>
  <p><strong>把全部 AI 对话与项目重构为可交互的 3D 旋涡星系空间画布（Excalidraw UX · 原生 Swarm 蜂巢看板 · 高度 DIY · 多 CLI 兼容底座）</strong></p>

  <p>
    <img src="https://img.shields.io/badge/MCP_App-ui%3A%2F%2F-38bdf8?style=flat-square" alt="MCP App" />
    <img src="https://img.shields.io/badge/Node.js-%E2%89%A522-34d399?style=flat-square&logo=node.js&logoColor=white" alt="Node >= 22" />
    <img src="https://img.shields.io/badge/Zero_Overlap-6_Layouts-fbbf24?style=flat-square" alt="Zero Overlap" />
    <img src="https://img.shields.io/badge/3D_Galaxy-Canvas2D-f97316?style=flat-square" alt="3D Galaxy" />
    <img src="https://img.shields.io/badge/License-MIT-a78bfa?style=flat-square" alt="MIT License" />
  </p>

  <p>
    <a href="./README.md"><strong>简体中文</strong></a> ·
    <a href="./README.en.md">English</a> ·
    <a href="https://wangsiyi7.github.io/Antigravity-Swarm-Canvas/"><strong>在线交互展示页</strong></a> ·
    <a href="./docs/DIY_CUSTOMIZATION.md">DIY 定制指南</a> ·
    <a href="./docs/ADAPTERS_SPEC.md">多 CLI 适配规范</a> ·
    <a href="./AGENTS.md">AGENTS.md</a>
  </p>
</div>

---

## 系统架构与数据流

```mermaid
flowchart LR
    U["用户 / Antigravity 宿主"] --> UI["MCP App 单文件画布 (dist/app.html)"]
    UI -->|"tools/call (app-only)"| MCP["MCP Server (server/index.mjs)"]
    AGENT["AI Agent 模型"] -->|"3 个粗粒度工具"| MCP
    MCP --> ENG["图谱引擎 (graph-engine.mjs)"]
    ENG --> LS["官方 ConversationService RPC"]
    ENG --> DB["conversation_summaries.db (只读 SQLite)"]
    ENG --> SW["原生 /swarm 目录 (board/members/plan)"]
    ENG --> CFG["canvas.config.json (DIY 配置)"]
    ENG --> ADP["多 CLI 适配器 (Codex / Claude Code 骨架)"]
    UI -.->|"无 LS 环境变量时官方联动"| BRIDGE["app.sendMessage / agy CLI / ls-bridge.mjs"]
```

## 核心特性矩阵

| 维度 | 核心能力 |
| --- | --- |
| **空间布局引擎** | 6 大模式：`项目星域` / `蜂巢图` / `通信图` / `执行空间` / `S1–S4 分层` / `业务域`；内置两阶段确定性防重叠求解器（实测 **0 节点重叠 / 0 星域重叠**）。 |
| **3D 旋涡星系视觉** | 零外链纯 Canvas2D 离屏预烘焙纹理引擎，支持 **5 套星空皮肤**（默认深黑「知识星云」）、**3 种星系形态**（旋涡星系 / 银河地平线 / 纯粹深空）、400 颗视差星野与 30fps 智能节流。 |
| **Excalidraw 交互** | 顶部编号浮动工具栏（`1–6`）、工具锁定（`Q`）、双向 Undo/Redo（`Ctrl+Z / Y`）、右键上下文菜单、多选对齐/串联、**5 色空间便签**（可一键转为对话任务）、`?` 快捷键速查表。 |
| **对称新建 Session** | 与 Antigravity 原生 `CreateConversation` 1:1 对称，支持**立即派发任务**与**0 Token 空白空闲对话**双模式，支持双击空白、星域 `+`、`4` 印章、快捷键 `N` 精确落点创建。 |
| **原生 Swarm 看板** | 内置 4-Tab 看板（Overview / Hive+Mentions 双图 `#seq` 回放 / Board 留言板 / Members 名册）与像素风蜂精灵动效。 |
| **额度观测与安全收纳** | 基于物理步数、体积与子代理的 `costScore` 估算 + `/usage` 水位读取；左侧原生列表支持**一键无损归档收纳与双写快照还原**（零删除）。 |
| **聚焦边 & 流畅引擎 (v5.0)** | 默认**聚焦边**三态切换（`聚焦边` → `全量边` → `仅手动`）+ 悬停揭示一跳关联；收紧通用词权重降低边噪音；移除卡片级 `backdrop-filter` 并在拖拽/缩放时暂停星空与动画，彻底消除卡顿。 |
| **Obsidian Excalidraw 镜像 (v6.0)** | 内置 `session-analyzer.mjs` 解析真实 `transcript.jsonl` 长链，按会话自动切换**去模板化拓扑**（蛇形演进长河 / 原生 `/swarm` 蜂巢星座 / 思维导图 / 全局 5-Frame 图谱）；内嵌 **离线 SVG 数据图**、`groupIds` 整卡分组、六/八边形与 `freedraw` 荧光圈；支持 **Live Draw 动态逐节拍绘制**（Daemon 流式 + Obsidian `Antigravity Live Draw.md` 脚本）、`EBUSY` 重试、`LZ-String` 兼容与双向指令回传。 |
| **官方合规双通道桥接** | stdio MCP 子进程无 `ANTIGRAVITY_LS_ADDRESS` 时，自动通过官方 `app.sendMessage(target: "new")`、`agy -p` 与审计级 `server/ls-bridge.mjs` 完成联动，绝不探测宿主进程。 |

---

## 通道 A · 30 秒一行命令极速部署

> 前置要求：已安装 **Node.js ≥ 22**、**Git** 与 **Antigravity**。

### Windows PowerShell

```powershell
irm https://raw.githubusercontent.com/wangsiyi7/Antigravity-Swarm-Canvas/main/scripts/install.ps1 | iex
```

### macOS / Linux

```bash
curl -fsSL https://raw.githubusercontent.com/wangsiyi7/Antigravity-Swarm-Canvas/main/scripts/install.sh | bash
```

安装完成后，在 Antigravity 任意对话右上角点击 **`+` → `A2A 蜂群画布`**（或从左侧全局入口打开）。

---

## 通道 B · 高度 DIY 定制与 AI / 多 CLI 扩展

1. **零改代码定制分类与默认皮肤**：复制 `canvas.config.example.json` 为 `canvas.config.json`，自由修改分层、业务域正则规则、语义连线词库与默认星系皮肤（详见 [docs/DIY_CUSTOMIZATION.md](./docs/DIY_CUSTOMIZATION.md)）。
2. **让 AI 帮你改代码 / 接新工具**：仓库根目录内置面向 AI 助手的 [AGENTS.md](./AGENTS.md)，直接把需求发给 Antigravity、Codex 或 Claude Code 即可按架构红线增量演进。
3. **兼容 Codex & Claude Code**：`server/adapters/` 已提供统一 `CanonicalSession` 模型及两套只读适配骨架（详见 [docs/ADAPTERS_SPEC.md](./docs/ADAPTERS_SPEC.md)）：
   - `codex-stub.mjs`：`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`
   - `claude-code-stub.mjs`：`~/.claude/projects/<encoded-cwd>/*.jsonl`（含 `parentUuid` 树形分支与 token usage）

<details>
<summary><strong>展开查看：MCP 工具清单（严格 3 个模型可见）</strong></summary>

| 可见性 | 工具名 | 作用 |
| --- | --- | --- |
| Model + App | `open_swarm_canvas` | 打开画布面板并返回初始化图谱 |
| Model + App | `canvas_graph_read` | 只读查询 `full_graph` / `node_card` / `neighbors` / `context_bundle` / `search` / `swarm_detail` |
| Model + App | `canvas_a2a_dispatch` | 执行连线、移动、归位、新建任务/空白会话、蜂群管家、刷新额度、无损收纳/还原 |
| App-only | `app_get_graph` / `app_get_node_detail` / `app_get_swarm_detail` / `app_save_layout` / `app_manage_edge` / `app_reassign_zone` / `app_a2a_action` | 仅供画布前端 UI 直接调用，不占用模型上下文工具槽 |

</details>

<details>
<summary><strong>展开查看：快捷键速查 & 排障 FAQ</strong></summary>

- **工具**：`1/H` 抓手 · `2/V` 选择 · `3/B` 框选 · `4` 新建印章 · `N` 全局新建对话 · `5/C` 连线 · `6/T` 便签 · `Q` 锁定工具 · `?` 速查表
- **画布**：`双击空白` 在该处新建 · `双击节点` 直达对话 · `右键` 上下文菜单 · `Space` 临时抓手 · `F/0` 适配全图 · `Ctrl+K` 搜索 · `Ctrl+Z / Y` 撤销重做
- **Q：为什么全局视图点「隐藏左侧」提示复制命令？**  
  Antigravity 仅向 Agent 终端注入 `ANTIGRAVITY_LS_ADDRESS`，不注入给 stdio MCP 子进程。在任意对话的**右侧辅助面板**打开画布即可自动走官方 `app.sendMessage` 宿主联动；在全局视图下复制 `ls-bridge.mjs` 命令发给任意对话即可执行。
- **Q：会删除我的历史对话吗？**  
  绝不会。所有“隐藏左侧”操作仅设置官方 `archived: true` 并双写回滚快照，可随时一键还原。

</details>

## License

[MIT License](./LICENSE)
