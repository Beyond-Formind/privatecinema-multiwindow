# 配置、GM 键与权限

## Amane 海报播放（0.4.1）

脚本：`scripts/amane-poster-play.user.js`

Tampermonkey GM 键：

- `amane_poster_play_token`：Amane API token。可通过脚本菜单“设置 Amane 令牌”填写；登录后脚本也可能自动捕获。
- `amane_helper_token`：本地多窗助手 token。通过脚本菜单“设置多窗助手令牌”填写。
- `amane_default_multi`：布尔值，设置页“默认多窗播放”开关。当前开关默认关闭，用户可在 Amane 设置页切换。

权限：

- `GM_getValue`
- `GM_setValue`
- `GM_registerMenuCommand`
- `GM_xmlhttpRequest`
- `@connect 127.0.0.1`
- 匹配 `http://192.168.112.43:18000/*` 和 `http://private-cinema-amane:18000/*`

## Javdb全能助手 / JavdbBuddy（1.0.6 定制版）

脚本：`scripts/javdbbuddy.patched.user.js`

关键 GM 键：

- `emby_servers`：包含 Jellyfin 服务器配置的 JSON 数组。
- `jellyfin_library_index`：Jellyfin 入库索引，Javdb 卡片播放按钮依赖此索引。
- `jellyfin_last_sync`：最近同步时间。
- `amane_helper_token`：本地多窗助手 token。当前脚本没有设置入口，需要添加菜单命令或通过 Tampermonkey GM 存储写入。

在 JavdbBuddy 设置对话框中配置 Jellyfin：

- 类型：Jellyfin
- 地址：`http://192.168.112.43:18097`
- API Key：用户提供
- 完成后执行全量同步。

权限：

- `@connect *`、`localhost`、`127.0.0.1`、`192.168.0.0/16` 等
- JavdbBuddy 还需要允许访问 `192.168.112.43`（Jellyfin API）。

## Jellyfin 多窗播放（0.1.0）

脚本：`scripts/jellyfin-card-play.user.js`

GM 键：

- `amane_helper_token`：本地多窗助手 token。通过脚本菜单“设置多窗助手令牌”填写。
- `jellyfin_api_key`：可选 fallback。正常优先使用 Jellyfin 网页 localStorage 中的 `jellyfin_credentials`；只有没有网页会话时才需要这个 fallback。

权限：

- `GM_getValue`
- `GM_setValue`
- `GM_registerMenuCommand`
- `GM_xmlhttpRequest`
- `@connect 127.0.0.1`
- 匹配 `http://192.168.112.43:18097/*` 和 `http://private-cinema-jellyfin:8096/*`

## ThePornDB 刮削（0.4.1）

脚本：`scripts/theporndb刮削.user.js`

GM 键：

- `tpd_jf_url`：Jellyfin 地址。默认 `http://192.168.112.43:18097`。
- `tpd_jf_api_key`：Jellyfin API Key。0.4.1 已移除源码里的默认 API Key，必须在设置页或 GM 中配置。
- `tpd_jf_library`：Jellyfin 媒体库缓存。
- `tpd_jf_last_sync`：最近同步时间。
- `amane_helper_token`：本地多窗助手 token。

设置方式：

- 打开 ThePornDB 脚本的“Jellyfin 设置”，填写 Jellyfin 地址、API Key 和多窗助手令牌，保存并同步。
- 或者通过 Tampermonkey 菜单“▶ 设置多窗助手令牌”设置 token。
- 同步完成后，Jellyfin 已入库的 ThePornDB 影片会显示“Jellyfin已入库”和“▶ 多窗”按钮；未入库影片不显示播放按钮。

权限：

- `@connect *`，目标 Edge 至少需要允许 `127.0.0.1` 和 `192.168.112.43`。

## 本地助手配置

`helper/config.example.json` 中的字段：

- `token`：必须与四个脚本的 `amane_helper_token` 一致。建议目标电脑生成新的 48 位 hex 随机值。
- `port`：8766，监听 `127.0.0.1`。
- `mpv`：目标电脑 mpv 的绝对路径。
- `width` / `height`：默认 760 / 428。
- `initial_x` / `initial_y`：初始位置。
- `cascade_step` / `cascade_per_row`：多窗口错位。
- `allowed_url_prefixes`：只允许以下前缀：
  - `http://192.168.112.43:18000/api/playback/`
  - `http://192.168.112.43:18097/`

## 权限提示

Tampermonkey 可能弹出“一个用户脚本试图访问跨源资源”：

- Amane 脚本需要允许 `127.0.0.1`。
- Jellyfin 脚本需要允许 `127.0.0.1`。
- JavdbBuddy 需要允许 `127.0.0.1` 和 Jellyfin 地址 `192.168.112.43`。
- ThePornDB 脚本需要允许 `127.0.0.1` 和 `192.168.112.43`。

选择“总是允许此域名”后，跨源权限会保存在 Tampermonkey 脚本权限中。安装或更新脚本时不要覆盖这些权限；安装器已针对本包中的脚本做了保留处理，但目标电脑仍建议使用 Tampermonkey 界面安装并确认。

## 敏感信息

不要将这些值写入 README、prompt、源码、压缩包或日志：

- Amane API token
- Jellyfin API Key
- Jellyfin 用户令牌
- 多窗助手 token
- SSH 密码
