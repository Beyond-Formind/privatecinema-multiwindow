# Amane / JavdbBuddy / Jellyfin / ThePornDB 多窗迁移仓库

这个仓库用于把 **Edge + Tampermonkey + mpv 系统置顶多窗** 功能迁移到另一台电脑。

## 仓库内容

- `scripts/amane-poster-play.user.js`：Amane 片库/详情页播放按钮、设置页“默认多窗播放”开关。
- `scripts/javdbbuddy.patched.user.js`：JavdbBuddy（Javdb全能助手）定制版，Javdb 已入库卡片上的“▶ 播放”按钮。
- `scripts/jellyfin-card-play.user.js`：Jellyfin 网页卡片上的“▶ 多窗”按钮。
- `scripts/theporndb刮削.user.js`：ThePornDB Jellyfin 入库状态和已入库影片的“▶ 多窗”按钮。
- `helper/amane-mini-helper.py`：本地 HTTP 助手，负责调用本机 mpv 并保持窗口系统置顶。
- `helper/config.example.json`：助手配置模板，`token` 为空，需要在目标电脑生成并填写。
- `helper/macos/privatecinema.amane-mini-helper.plist.template`：macOS LaunchAgent 模板。
- `helper/windows/README-WINDOWS.md`：Windows 自启、路径和 `start_new_session` 适配说明。
- `reference/`：服务端插件、安装器、Jellyfin 网页资源、Amane/Javdb/Jellyfin/ThePornDB 卡片 DOM 资料，仅供适配时参考。
- `prompt.txt`：给目标电脑上的 AI agent 的完整部署提示词。
- `CONFIGURATION.md`：脚本、GM 键、权限和助手字段说明。

## 不会包含的东西

包内不包含当前电脑上的这些敏感信息：

- Amane API token
- Jellyfin API Key / Jellyfin 网页登录令牌
- 多窗助手 token
- SSH 密码
- 浏览器 profile 或 Tampermonkey GM 数据

这些需要目标电脑上的 agent 向用户索取，或在目标电脑上生成。

## 目标电脑要求

- Edge 浏览器，并安装 Tampermonkey。
- 能访问同一台 NAS：
  - Amane：`http://192.168.112.43:18000`
  - Jellyfin：`http://192.168.112.43:18097`
- Python 3。
- `mpv`（目标系统可执行路径）。
- 每台电脑都独立运行一份本地助手，不能共用当前 Mac 上的助手进程。

## 使用方式

1. 在目标电脑拉取本仓库最新 `main`（或解压对应压缩包）。
2. 让目标电脑上的 agent 读取 `prompt.txt`，按提示完成：
   - 安装四个用户脚本
   - 部署本地助手和登录自启
   - 配置 token、权限和 Jellyfin 索引
   - 验证 Amane、Javdb、Jellyfin、ThePornDB 四处的多窗播放
3. 如果目标电脑是 Windows 或 Linux，仍需按 `prompt.txt` 里的平台适配要求处理助手自启和 `mpv` 路径。

## 安全说明

- 助手只监听 `127.0.0.1:8766`。
- 助手接口需要 `X-Amane-Helper-Token`。
- 请把临时生成的 helper token、Jellyfin API Key、Amane token 只保存在目标电脑的本地配置或 Tampermonkey GM 存储里，不要写回压缩包。
