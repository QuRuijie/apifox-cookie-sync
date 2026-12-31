# Apifox Cookie Sync

纯 Chrome Manifest V3 扩展，**零本地服务、零后台进程、加载即用**（Mac / Windows / Linux 通用）。

## 核心特性

1. **三个极简 Tab，聚焦核心操作**：
   - **当前页**：自动展示当前页面命中的映射与一键同步，未命中时一键快捷添加当前页映射，并支持一键复制当前页 Cookie。
   - **映射配置**：按 **团队 / 项目** 自动分组展示全部映射，支持导入/导出不含任何 Token 与 Cookie 的团队配置 JSON。
   - **设置**：配置 Apifox Personal Access Token、自动同步开关及最近同步记录。
2. **三步联动配置（Team → 项目 → 环境）**：
   - 直连 Apifox OpenAPI 拉取你的全部团队、项目与环境（自动隐藏 Mock 环境）；
   - 支持任意多选环境共用同一份页面 Cookie（提供通用的「全选 / 反选 / 清空」）；
   - 自动匹配目标环境已有的 `cookie` / `Cookie` 变量名大小写，完整保留环境中的其他字段与变量。

---

## 1 分钟上手

1. **加载扩展**：Chrome 打开 `chrome://extensions/` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择本仓库的 `extension/` 目录。
2. **填写令牌**：前往 Apifox「头像 → Personal Access Tokens」新建 `APS-` 令牌，在插件 **「设置」** Tab 粘贴并点击 **「保存并验证」**。
3. **添加映射并同步**：打开目标网页，点开插件 → 点击 **「+ 添加当前页映射」** → 依次选择 **团队 → 项目 → 目标环境** → 保存后点 **「同步」** 即可。

---

## 目录结构

```text
apifox-cookie-sync/
├── README.md
├── SKILL.md
├── config/
│   └── default-mappings.example.json # 团队共享映射模板（不含凭据）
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
