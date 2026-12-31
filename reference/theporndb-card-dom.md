# ThePornDB 卡片 DOM 与实现要点

ThePornDB 页面是 Inertia/Vue 应用。影片卡片类为 `.w-scene-card`，标题结构为：

```html
<div class="w-scene-card ...">
  <div class="grow flex flex-col">
    <h2 class="p-3 text-xl truncate">
      <a href="/scenes/...">BBI-161 ...</a>
    </h2>
    <div class="...">
      <a href="/performers/...">演员</a>
      ...
    </div>
  </div>
</div>
```

## 当前脚本 (0.4.1) 的注入方式

- 入库状态徽章：`.tpd-jf-badge`，插入标题链接内。
- 多窗播放按钮：`.tpd-jf-play`，文本 `▶ 多窗`，插入在状态徽章之后。
- 只有 `Jellyfin已入库` 的影片显示播放按钮。
- 表格视图的链接 `td a.flex.group` 和详情页 `h2.text-3xl` 也会添加徽章和播放按钮。
- 播放按钮点击会阻止标题链接跳转，然后调用本地助手；不会打开 Jellyfin 页面。
- 标题提取函数会排除 `.tpd-jf-badge` 和 `.tpd-jf-play`，避免匹配标题被污染。

## 配置

Jellyfin 配置在脚本设置中：

- 地址：`http://192.168.112.43:18097`
- API Key：用户提供
- 多窗助手令牌：目标电脑 helper 的 token

GM 键：

- `tpd_jf_url`
- `tpd_jf_api_key`
- `tpd_jf_library`
- `tpd_jf_last_sync`
- `tpd_jf_last_error`
- `amane_helper_token`

ThePornDB 脚本原先硬编码了一个 Jellyfin API Key；0.4.1 已移除默认值，目标电脑必须通过设置页填入 API Key，不能依赖源码里的默认值。

## 权限

- `@connect *`
- `@grant GM_xmlhttpRequest`
- 目标 Edge 需允许访问 `127.0.0.1`（本地多窗助手）和 `192.168.112.43`（Jellyfin API）。

## 入库匹配

- 媒体库来自 Jellyfin `/Items`，保存为 `tpd_jf_library`。
- 脚本通过标题、番号、站点、演员、日期、时长、标签、简介和 external id 综合评分匹配。
- 目标电脑执行一次 Jellyfin 媒体库同步后，ThePornDB 的已入库卡片会显示状态徽章和“▶ 多窗”按钮。
