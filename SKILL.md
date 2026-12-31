---
name: apifox-cookie-sync
description: >
  纯 Chrome 插件（零本地服务）自动将网页 Cookie 同步到 Apifox 项目环境。
  当用户提到 Apifox 同步 Cookie、Chrome Cookie 放到 Apifox、安装或更新 Apifox Cookie 插件、
  配置网址到 Apifox 项目环境映射、或导出导入团队映射配置时触发。
---

# Apifox Cookie Sync Skill

本技能内置一个**纯 Chrome Manifest V3 扩展**（零后台线程、零本地桥接、Mac/Windows/Linux 通用），支持在插件内可视化配置「网页网址/域名 → Apifox 项目 & 环境」映射，并直连 Apifox OpenAPI 同步 Cookie。

## 组件位置

- Chrome 扩展（加载到 `chrome://extensions/`）：`extension/`
- 团队共享网址映射模板（不含凭据）：`config/default-mappings.example.json`
- 使用手册：`README.md`

## 安装与使用指引

1. Chrome 打开 `chrome://extensions/` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择本技能目录下的 `extension/`。
2. 在 Apifox「账号设置 → API 访问令牌」生成一个 `APS-` Token，粘贴到插件「设置 & 记录」页点击「保存并验证连接」。
3. 在「网址映射」页可视化管理「网址 → Apifox 项目 & 环境」映射（支持筛选项目、一键全选线下环境共用 Cookie、自动识别 `cookie`/`Cookie` 变量名大小写、导出/导入不含凭据的团队 JSON）。
4. 点击「同步」即更新对应 Apifox 环境的变量；也可开启「自动同步」在登录态变动时自动同步，或点击「复制」按钮手动粘贴到 Apifox `Local Value`。

## 安全红线

- 严禁将任何个人 Cookie 或 `APS-` Token 写入本仓库文件或团队共享 JSON。
- 提醒用户：直连更新的是 Apifox 云端 `Shared Value`（团队可见），正式环境建议仅按需手动点击同步，或用「复制」粘贴到 `Local Value`。
