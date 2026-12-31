# Jellyfin 网页卡片 DOM 与实现要点

目标 Jellyfin Server 12.4.0（来源 NAS 上的 Web UI）。登录后，首页卡片结构大致为：

```html
<div class="card overflowBackdropCard card-hoverable card-withuserdata"
     data-id="<item-id>"
     data-type="Movie"
     data-mediatype="Video"
     data-isfolder="false">
  <div class="cardBox cardBox-bottompadded">
    <div class="cardScalable">
      <div class="cardPadder cardPadder-overflowBackdrop"></div>
      <a class="cardImageContainer cardContent itemAction" href="#/details?id=...">...</a>
      <div class="cardOverlayContainer itemAction" data-action="link">
        <button class="cardOverlayButton ... cardOverlayFab-primary" data-action="resume" title="播放">...</button>
        <div class="cardOverlayButton-br flex">
          <button ... title="已观看">...</button>
          <button ... title="加入收藏夹">...</button>
          <button ... title="更多">...</button>
        </div>
      </div>
    </div>
    <div class="cardText cardTextCentered cardText-first">...</div>
    <div class="cardText cardTextCentered cardText-secondary">2026</div>
  </div>
</div>
```

## 当前脚本 (0.1.0) 的注入方式

- 目标：所有 `.card[data-id][data-type]`，类型属于 `Movie`、`Episode`、`Video`、`MusicVideo`、`Trailer`、`Recording`
- 排除：`data-isfolder="true"` 的文件夹/合集卡片
- 按钮：`.jellyfin-multiwindow-btn`
- 文本：`▶ 多窗`
- 追加位置：卡片最后一个 `.cardText`（通常是 `.cardText-secondary` 年份行）
- 不放入 `.cardImageContainer` 封面区
- 点击阻止卡片自身跳转，然后调用本地助手打开 mpv

## 数据/认证

- 默认从 Jellyfin 网页 localStorage 的 `jellyfin_credentials` 读取当前会话的 AccessToken、ManualAddress 和 userId。
- 如果网页会话不可用，回退读取脚本 GM 键 `jellyfin_api_key`。
- 直接流地址：
  `/Videos/<itemId>/stream?static=true&MediaSourceId=<itemId>`
- 请求头：
  `Authorization: MediaBrowser Token="<token>"`

## 适配提示

- 如果目标 Jellyfin UI 版本不同，先看 `reference/jellyfin-web/` 中的提取文件，或重新打开目标网页检查 `.card`、`.cardText`、`.cardImageContainer`。
- 如果目标使用不同主机名/IP，脚本 `@match`、Jellyfin 服务器配置和助手 `allowed_url_prefixes` 都要同步修改。
- 文件夹卡片不能添加播放按钮。
- 原生 Jellyfin 播放按钮保留；本脚本额外提供一个多窗按钮。
