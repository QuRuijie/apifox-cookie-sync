# Apifox Cookie Sync

纯 Chrome Manifest V3 扩展，**零本地服务、零后台进程、加载即用**（Mac / Windows / Linux 通用）。

## 核心特性

1. **真正的多对多映射（N 个网页 ↔ M 个项目/环境）**：
   - 一条映射可绑定**多个共用 Cookie 的来源网址**（例如 `dev` / `qa` / `本地` 页面），在其中任意一个网页打开插件都能命中，并优先使用当前页面的 Cookie 同步；
   - 一条映射也可同时绑定**多个 Apifox 项目的多个环境**，且每个项目各自独立匹配变量名（如 `cookie` / `Cookie`），一键同步全部目标。
2. **三个极简 Tab，聚焦核心操作**：
   - **当前页**：只展示当前页面命中的映射与一键同步，未命中时提供快捷添加当前页映射与一键复制 Cookie。
   - **映射配置**：按 **团队 / 项目**（以及跨项目共用）自动分组展示全部映射，支持导入/导出不含任何 Token 与 Cookie 的团队配置 JSON。
   - **设置**：配置 Apifox Personal Access Token、自动同步开关及最近同步记录。
3. **三步联动配置（Team → 项目 → 环境）**：
   - 直连 Apifox OpenAPI 拉取你的全部团队、项目与环境（自动隐藏 Mock 环境）；
   - 提供通用的 **「全选 / 反选 / 清空」** 环境选择，自动匹配目标环境已有变量名大小写并完整保留环境其余字段。

---

## 1 分钟上手

1. **加载扩展**：Chrome 打开 `chrome://extensions/` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择本仓库的 `extension/` 目录。
2. **填写令牌**：前往 Apifox「头像 → Personal Access Tokens」新建 `APS-` 令牌，在插件 **「设置」** Tab 粘贴并点击 **「保存并验证」**。
3. **配置多对多映射并同步**：打开目标网页，点开插件 → 点击 **「+ 添加当前页映射」** → 可添加多个来源网址 → 依次选择 **团队 → 项目 → 环境**（如需跨项目再点「+ 加入目标列表」继续选下一个项目）→ 保存后点 **「同步」** 即可。

---

## 目录结构

```text
apifox-cookie-sync/
├── README.md
├── SKILL.md
├── config/
│   └── default-mappings.example.json # 多对多共享映射模板（不含凭据）
└── extension/                        # Chrome Manifest V3 扩展（加载此目录）
    ├── manifest.json
    ├── icons/
    ├── shared/storage.js
    ├── background/service-worker.js
    └── popup/
```

## 安全说明

- Apifox `APS-` Token 仅保存在你本机 Chrome 的 `chrome.storage.local`，导出配置时绝不包含任何 Token 或 Cookie。
- 本地私有映射可命名为 `config/*.local.json`，已被 `.gitignore` 忽略。
