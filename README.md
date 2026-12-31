# Apifox Cookie Sync（纯 Chrome 插件，零本地服务）

纯 Chrome Manifest V3 扩展，**不需要启动任何本地进程、不需要 Python/Node、不需要配置 Apifox 前置脚本**，下载/加载即可使用（Mac / Windows / Linux 全平台通用）。

## 核心特性

1. **零后台进程，下载即用**：浏览器扩展通过 `chrome.cookies` 读取当前网页完整 Cookie（含 `HttpOnly`），直连 Apifox 官方 OpenAPI 更新目标环境变量。
2. **可视化配置「网址 ↔ Apifox 项目 & 环境」映射**：
   - 支持按完整网址、域名或路径前缀匹配；
   - 直连拉取你的所有 Apifox 项目和环境列表（带关键字搜索）；
   - 一键 **「只选线上」** / **「全选线下」**，轻松让 `Dev / QA / 本地 / 开发机 / mirror` 共用同一份线下 Cookie；
   - 自动识别目标环境已有的 `cookie` / `Cookie` 变量名大小写，不重复建变量，并完整保留环境的 `baseUrls`、`parameters` 及其他变量。
3. **团队一键共享配置**：支持导出/导入不含任何 Token 和 Cookie 的映射 JSON 文件，同事导入即用。
4. **一键复制备用**：每条映射旁均提供「复制」按钮，若个别敏感环境不想覆盖云端 `Shared Value`，可一键复制 Cookie 粘贴到 Apifox 的 `Local Value`。

---

## 1 分钟上手

### 第 1 步：加载 Chrome 插件

1. Chrome 地址栏打开 `chrome://extensions/`
2. 打开右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择本目录下的 `extension/` 文件夹。

### 第 2 步：填写 Apifox 访问令牌（仅一次）

1. 登录 Apifox → 左上角头像 **「账号设置」→「API 访问令牌」→「新建令牌」**，复制 `APS-` 开头的令牌。
2. 点开 Chrome 扩展 → 切到 **「设置 & 记录」** → 粘贴令牌 → 点击 **「保存并验证连接」**。
3. 顶部亮绿灯显示 **「● 已连接 Apifox」** 即就绪。

### 第 3 步：配置映射 & 同步 Cookie

1. 在 **「网址映射」** Tab 点击 **「+ 新增网址映射」**（或直接在业务网页上点 **「+ 绑定当前网址」**），也可直接导入团队分享的映射 JSON。
2. 选择 Apifox 项目并勾选目标环境，保存后点 **「同步」** 即可将最新 Cookie 写入目标环境。
3. 如需在页面重新登录后自动同步：打开顶部 **「自动同步」** 开关，并在对应映射里勾选 **「Cookie 变动时自动同步」**（默认线下勾选、线上不自动同步防误操作）。

---

## 目录结构

```text
apifox-cookie-sync/
├── SKILL.md                          # Agent Skill 指引
├── README.md                         # 使用说明
├── config/
│   └── default-mappings.example.json # 团队共享映射模板（不含任何凭据）
└── extension/                        # Chrome Manifest V3 扩展（直接加载此目录）
    ├── manifest.json
    ├── icons/
    ├── shared/storage.js
    ├── background/service-worker.js
    └── popup/
```

## 安全说明

- 你的 Apifox `APS-` Token 仅保存在你本机 Chrome 的 `chrome.storage.local` 中，**导出团队配置时绝不会导出任何 Token 或 Cookie**。
- 更新 Apifox 云端环境会修改对应环境的 `Shared Value`（团队共享值）；如果某个正式环境不希望覆盖团队共享值，使用卡片上的 **「复制」** 按钮粘贴到 Apifox 的 `Local Value` 即可。
