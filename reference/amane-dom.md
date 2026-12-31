# Amane DOM 与实现要点

## 设置页

- 页面：`/settings`
- 脚本在页面标题 `h2`（“设置”）后插入一个独立卡片：
  - 容器 id：`amane-play-settings`
  - 标题：“播放设置”
  - 开关：“默认多窗播放”，`input[role=switch]`
  - 状态行：“多窗助手：运行中/未运行/未配置”
- 设置卡是脚本注入的，不属于 Amane 原生 React 表单；它位于原生设置标签页之前。

## 片库页

- 页面：`/meta`
- 每张影片卡片是一个指向 `/meta/<id>` 的 `<a>`，封面在其中的 `.AspectRatio-root` 或图片父容器内。
- 脚本在封面容器上追加：
  - 播放按钮：`.amane-card-play-button`
  - 点击后如果默认多窗关闭，会在卡片封面内创建 `.amane-poster-play-overlay`
- 播放层在卡片详情链接 `<a>` 内，因此播放层的“多窗”和“关闭”按钮必须调用：
  - `event.preventDefault()`
  - `event.stopPropagation()`
- 播放层按钮：
  - 关闭
  - 多窗
  - 不包含 Jellyfin 原生小窗/画中画按钮

## 详情页

- 页面：`/meta/<id>`
- 海报中央的播放按钮 id：`amane-poster-play-button`
- 点击后：
  - 默认多窗关闭：在海报位置打开 `.amane-poster-play-overlay`
  - 默认多窗开启：直接调用本地助手打开 mpv
- 播放层同样只有关闭和多窗按钮。

## 多窗助手调用

- 助手地址：`http://127.0.0.1:8766`
- Amane 脚本读取 Amane API 的 Jellyfin 播放流，然后传给助手。
- 助手启动 mpv 后窗口独立于 Edge，刷新或关闭页面不会关闭。
- 当前默认窗口：760×428，始终置顶，可同时打开多个。

## 关键 GM 键/配置

见包根目录 `CONFIGURATION.md`。
