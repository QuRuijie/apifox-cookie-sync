---
name: apifox-cookie-sync
description: >
  纯 Chrome 插件（零本地服务）自动将网页 Cookie 同步到 Apifox 项目环境。
  当用户提到 Apifox 同步 Cookie、Chrome Cookie 放到 Apifox、安装或更新 Apifox Cookie 插件、
  配置网址到 Apifox 项目环境映射、或导出导入团队映射配置时触发。
---

# Apifox Cookie Sync Skill

本技能内置一个**纯 Chrome Manifest V3 扩展**（零后台线程、零本地桥接、Mac/Windows/Linux 通用），按「团队 → 项目 → 环境」配置网址映射并直连 Apifox OpenAPI 同步 Cookie。

## 组件位置

- Chrome 扩展（加载到 `chrome://extensions/`）：`extension/`
- 团队共享网址映射模板（不含凭据）：`config/default-mappings.example.json`
- 使用手册：`README.md`

## 安装与使用指引

1. Chrome 打开 `chrome://extensions/` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择本目录下的 `extension/`。
2. 在 Apifox「Personal Access Tokens」生成 `APS-` 令牌，在插件「设置」页粘贴并点击「保存并验证」。
3. 打开业务网页，在「当前页」点「+ 添加当前页映射」（或在「映射配置」按团队/项目管理映射），依次选择团队 → 项目 → 环境后即可一键同步或开启自动同步。

## 安全红线

- 严禁将任何个人 Cookie 或 `APS-` Token 写入本仓库文件或团队共享 JSON。
- 直连更新的是 Apifox 云端 `Shared Value`，如不想覆盖共享值可使用「复制 Cookie」手动粘贴到 Apifox 的 `Local Value`。
