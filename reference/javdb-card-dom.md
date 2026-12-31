# JavdbBuddy 卡片 DOM 与实现要点

## 列表卡结构

Javdb 列表页的卡片大致为：

```html
<div class="movie-list ...">
  <div class="item">
    <a href="/v/..." class="box" title="...">
      <div class="cover">
        <span class="tag-...">...</span>
        <img ...>
      </div>
      <div class="video-title"><strong>BBI-161</strong> ...</div>
      <div class="meta">2014-06-25</div>
      <div class="tags has-addons">...</div>
    </a>
  </div>
</div>
```

JavdbBuddy 会：

1. 从 `.video-title` 提取番号。
2. 把 `.meta` 日期包进 `.emby-status-wrap`。
3. 在状态行里插入 Emby/Jellyfin 状态标签 `.emby-status`。
4. 在 `.tags` 后插入工具行 `.emby-tools-container`。

## 1.0.6 版的播放按钮

当前脚本**不再把播放按钮放在 `.cover` 中央**：

- 播放按钮类：`.jb-jellyfin-play-btn`
- 文本：`▶ 播放`
- 父容器：`.emby-status-wrap`
- 位置：Jellyfin 已入库状态同一行
- 只在 `JELLYFIN_LIBRARY_INDEX[code]` 存在时显示
- 不使用独立开关
- 点击直接调用助手打开系统置顶 mpv

旧版本覆盖在封面上的圆形 `.jb-jellyfin-play-btn` 会在刷新后移除并替换到状态行。

## 依赖

- JavdbBuddy 设置中必须配置 Jellyfin 服务器并完成同步，否则没有入库索引。
- 当前 Jellyfin 服务器配置在 GM 键 `emby_servers`，入库索引在 `jellyfin_library_index`。
- JavdbBuddy 的助手 token 读取 `amane_helper_token`。
- 当前版本没有独立的助手 token 菜单；目标电脑可添加一个 Tampermonkey 菜单命令来设置该 key。

## 权限

JavdbBuddy 当前定制版已包含：

- `@connect 127.0.0.1`（本地多窗助手）
- `@connect 192.168.0.0/16`（Jellyfin API）
- `@grant GM_xmlhttpRequest`

目标 Edge 中需确认 Tampermonkey 已授予 `127.0.0.1` 和 `192.168.112.43`。
