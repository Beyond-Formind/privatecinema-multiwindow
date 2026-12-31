"""Amane 播放源插件: 把 Jellyfin 中的对应影片接成 Amane 播放源。

插件只使用 ``amane.plugin`` 公共接口。Jellyfin 直连流由 Amane 反向代理后交给浏览器,
插件不直接向浏览器输出字节。
"""

from __future__ import annotations

import asyncio
import re
import time
import unicodedata
from pathlib import Path
from typing import Any, override
from urllib.parse import urlencode

from pydantic import BaseModel, ConfigDict, Field

from amane.plugin import (
    FailureReason,
    PlaybackOffer,
    PlaybackPlugin,
    PlaybackProvider,
    PlaybackQuery,
    PluginContext,
    SourceCapability,
    SourceDescriptor,
    SourceError,
    SubtitleTrack,
    UpstreamPlaybackTarget,
)

PLUGIN_ID = "privatecinema.jellyfin"

_STOP = frozenset(
    {
        "the",
        "a",
        "an",
        "of",
        "and",
        "to",
        "in",
        "on",
        "for",
        "with",
        "at",
        "by",
        "is",
        "it",
        "this",
        "that",
        "from",
        "or",
        "as",
        "be",
        "are",
        "was",
        "were",
        "her",
        "his",
        "she",
        "he",
        "they",
        "their",
        "you",
        "your",
        "my",
        "me",
        "we",
        "us",
        "its",
        "into",
        "than",
        "then",
        "so",
        "if",
        "not",
        "no",
        "yes",
    }
)

_JF_FIELDS = (
    "Name,Path,ProviderIds,OriginalTitle,PremiereDate,ProductionYear,Studios,People,"
    "Genres,Tags,Overview,SortName,RunTimeTicks,MediaSources"
)


class JellyfinConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str = Field(
        default="http://192.168.112.43:18097",
        description="Jellyfin 地址，必须能从 Amane 容器访问",
    )
    api_key: str = Field(default="", description="Jellyfin API Key")
    cache_ttl: float = Field(default=300.0, ge=0.0, le=300.0, description="解析结果缓存秒数")
    library_cache_seconds: float = Field(default=30.0, ge=0.0, le=3600.0, description="Jellyfin 索引缓存秒数")


def _norm(text: object) -> str:
    value = unicodedata.normalize("NFKD", str(text or ""))
    value = "".join(ch for ch in value if not unicodedata.combining(ch))
    return value.casefold()


def _tokens(text: object) -> list[str]:
    return re.findall(r"[^\W_]+", _norm(text), flags=re.UNICODE)


def _sig(text: object) -> frozenset[str]:
    return frozenset(token for token in _tokens(text) if token not in _STOP and len(token) > 1)


def _compact(text: object) -> str:
    return "".join(_tokens(text))


def _norm_code(text: object) -> str:
    return re.sub(r"[^a-z0-9]+", "", _norm(text))


def _basename(path: object) -> str:
    return str(path or "").replace("\\", "/").rsplit("/", 1)[-1]


def _strip_phrases(text: str, phrases: list[str] | tuple[str, ...]) -> str:
    out = str(text or "")
    for phrase in phrases:
        if not phrase:
            continue
        words = re.findall(r"[^\W_]+", str(phrase), flags=re.UNICODE)
        if not words:
            continue
        pattern = r"[\s._'’\-/,]+".join(re.escape(word) for word in words)
        out = re.sub(pattern, " ", out, flags=re.IGNORECASE)
    return re.sub(r"\s+", " ", out).strip()


def _clean_generic(text: str) -> str:
    """去掉 ``Site.YY.MM.DD`` / ``Site.YYYY.MM.DD`` 这类文件名式前缀。"""
    cleaned = re.sub(
        r"^\s*[A-Za-z0-9][A-Za-z0-9._ -]*?[._ -](?:\d{2}|\d{4})[._ -]\d{2}[._ -]\d{2}[,._ -]*",
        "",
        str(text or ""),
    )
    return re.sub(r"\s+", " ", cleaned).strip()


def _clean_with_date(text: str, date: str | None) -> str:
    out = str(text or "")
    if date:
        try:
            year, month, day = (part for part in date.split("-")[:3])
            for sep in (".", "-", "_", " "):
                prefix = f"{year}{sep}{month}{sep}{day}"
                out = re.sub(rf"^{re.escape(prefix)}[\s,._-]*", "", out, flags=re.IGNORECASE)
        except ValueError:
            pass
    return re.sub(r"\s+", " ", out).strip()


def _title_variants_scene(query: PlaybackQuery) -> list[str]:
    raw = str(query.title or "")
    actors = list(query.actors or [])
    sites = [value for value in (query.studio, query.publisher) if value]
    site_actor = [*sites, *actors]
    number = str(query.number or "")
    variants = [
        raw,
        _clean_generic(raw),
        _strip_phrases(raw, sites),
        _strip_phrases(raw, actors),
        _strip_phrases(raw, site_actor),
        _strip_phrases(_clean_generic(raw), actors),
        _clean_with_date(raw, query.release),
        _clean_with_date(_strip_phrases(raw, actors), query.release),
    ]
    if number:
        variants.append(f"{number} {raw}")
        variants.append(f"{number} {_clean_generic(raw)}")
    return [variant for variant in dict.fromkeys(variants) if variant and variant.strip()]


def _title_variants_item(item: dict[str, Any], query: PlaybackQuery) -> list[str]:
    actors = list(query.actors or [])
    sites = [value for value in (query.studio, query.publisher) if value]
    number = str(query.number or "")
    raws = [
        str(item.get("Name") or ""),
        str(item.get("OriginalTitle") or ""),
        str(item.get("SortName") or ""),
        _basename(item.get("Path")),
    ]
    for source in item.get("MediaSources") or []:
        if isinstance(source, dict):
            raws.append(_basename(source.get("Path")))
    variants: list[str] = []
    for raw in raws:
        candidates = [
            raw,
            _clean_generic(raw),
            _clean_with_date(raw, query.release),
            _strip_phrases(raw, sites),
            _strip_phrases(raw, actors),
            _strip_phrases(raw, [*sites, *actors]),
            _strip_phrases(_clean_generic(raw), actors),
            _strip_phrases(_clean_with_date(raw, query.release), actors),
        ]
        variants.extend(candidates)
    if number:
        for raw in raws:
            variants.append(_strip_phrases(raw, [number]))
    return [variant for variant in dict.fromkeys(variants) if variant and variant.strip()]


def _levenshtein(a: str, b: str) -> int:
    if a == b:
        return 0
    if not a:
        return len(b)
    if not b:
        return len(a)
    previous = list(range(len(b) + 1))
    for i, ca in enumerate(a, start=1):
        current = [i]
        for j, cb in enumerate(b, start=1):
            current.append(min(current[-1] + 1, previous[j] + 1, previous[j - 1] + (ca != cb)))
        previous = current
    return previous[-1]


def _title_match(query: PlaybackQuery, item: dict[str, Any]) -> tuple[float, bool]:
    scene = _title_variants_scene(query)
    item_variants = _title_variants_item(item, query)
    best = 0.0
    best_exact = False
    scene_token_sets = [(variant, _sig(variant)) for variant in scene]
    item_token_sets = [(variant, _sig(variant)) for variant in item_variants]
    for scene_text, scene_sig in scene_token_sets:
        if not scene_sig:
            continue
        scene_key = " ".join(sorted(scene_sig))
        for _item_text, item_sig in item_token_sets:
            if not item_sig:
                continue
            overlap = len(scene_sig & item_sig)
            if not overlap:
                continue
            union = len(scene_sig | item_sig)
            dice = (2 * overlap) / (len(scene_sig) + len(item_sig))
            jaccard = overlap / union
            exact = scene_sig == item_sig
            subset = scene_sig <= item_sig or item_sig <= scene_sig
            if exact:
                score = 1.0
            elif subset:
                score = 0.92
            else:
                score = max(dice * 0.88, jaccard * 0.82)
            if score < 0.9:
                item_key = " ".join(sorted(item_sig))
                distance = _levenshtein(scene_key, item_key)
                fuzzy = 1.0 - distance / max(len(scene_key), len(item_key), 1)
                score = max(score, fuzzy * 0.88)
            if score > best:
                best = score
                best_exact = exact
    return best, best_exact


def _item_text_blob(item: dict[str, Any]) -> str:
    parts = [
        str(item.get("Name") or ""),
        str(item.get("OriginalTitle") or ""),
        str(item.get("SortName") or ""),
        str(item.get("Path") or ""),
    ]
    for source in item.get("MediaSources") or []:
        if isinstance(source, dict):
            parts.append(str(source.get("Path") or ""))
    provider_ids = item.get("ProviderIds") or {}
    if isinstance(provider_ids, dict):
        parts.extend(str(value) for value in provider_ids.values())
    return " ".join(parts)


def _extract_codes(text: object) -> set[str]:
    value = str(text or "")
    found = set()
    for match in re.finditer(
        r"\b(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9]{2,12}[-_][A-Za-z0-9]{2,10}\b"
        r"|\b[A-Za-z]{2,10}\d{3,6}\b",
        value,
        flags=re.IGNORECASE,
    ):
        found.add(_norm_code(match.group(0)))
    return found


def _code_match(query: PlaybackQuery, item: dict[str, Any]) -> float:
    number = _norm_code(query.number)
    blob = _norm_code(_item_text_blob(item))
    if number and len(number) >= 4 and number in blob:
        return 1.0
    query_codes = _extract_codes(query.title) | _extract_codes(query.number)
    item_codes = _extract_codes(_item_text_blob(item))
    if query_codes and item_codes and query_codes & item_codes:
        return 1.0
    provider_ids = item.get("ProviderIds") or {}
    if isinstance(provider_ids, dict):
        for value in provider_ids.values():
            normalized = _norm_code(value)
            if number and normalized and (number == normalized or number in normalized):
                return 1.0
    return 0.0


def _file_match(query: PlaybackQuery, item: dict[str, Any]) -> float:
    scene_files = {_norm(_basename(file.path)) for file in (query.files or ()) if file.path}
    if not scene_files:
        return 0.0
    item_files = {_norm(_basename(item.get("Path")))}
    for source in item.get("MediaSources") or []:
        if isinstance(source, dict):
            item_files.add(_norm(_basename(source.get("Path"))))
    item_files.discard("")
    if scene_files & item_files:
        return 1.0
    return 0.0


def _actor_match(query: PlaybackQuery, item: dict[str, Any]) -> tuple[float, int]:
    scene_actors = [_norm(actor) for actor in (query.actors or []) if actor]
    if not scene_actors:
        return 0.0, 0
    item_actors = [
        _norm(people.get("Name"))
        for people in (item.get("People") or [])
        if isinstance(people, dict) and str(people.get("Type") or "") == "Actor" and people.get("Name")
    ]
    if not item_actors:
        return 0.0, 0
    matched = 0
    for scene_actor in scene_actors:
        if any(
            scene_actor == item_actor or scene_actor in item_actor or item_actor in scene_actor
            for item_actor in item_actors
        ):
            matched += 1
    return min(1.0, matched / min(len(scene_actors), 2)), matched


def _studio_match(query: PlaybackQuery, item: dict[str, Any]) -> float:
    scene_studios = [value for value in (query.studio, query.publisher) if value]
    if not scene_studios:
        return 0.0
    item_studios = [
        str(studio.get("Name") or "")
        for studio in (item.get("Studios") or [])
        if isinstance(studio, dict) and studio.get("Name")
    ]
    if not item_studios:
        return 0.0
    blob = _compact(" ".join(item_studios))
    best = 0.0
    for scene_studio in scene_studios:
        compact = _compact(scene_studio)
        if compact and compact in blob:
            best = 1.0
            break
        scene_tokens = _sig(scene_studio)
        item_tokens = set().union(*(_sig(value) for value in item_studios))
        if scene_tokens and item_tokens:
            best = max(best, len(scene_tokens & item_tokens) / min(len(scene_tokens), len(item_tokens)))
    return min(1.0, best)


def _release_match(query: PlaybackQuery, item: dict[str, Any]) -> float:
    if not query.release:
        return 0.0
    item_date = str(item.get("PremiereDate") or "")[:10]
    return 1.0 if item_date and item_date == str(query.release)[:10] else 0.0


def _runtime_match(query: PlaybackQuery, item: dict[str, Any]) -> float:
    if not query.runtime:
        return 0.0
    ticks = item.get("RunTimeTicks")
    if not ticks:
        return 0.0
    try:
        minutes = float(ticks) / 600_000_000
    except (TypeError, ValueError):
        return 0.0
    difference = abs(minutes - float(query.runtime))
    if difference <= max(2.0, minutes * 0.05):
        return 1.0
    if difference <= max(8.0, minutes * 0.15):
        return 0.5
    return 0.0


def _tag_match(query: PlaybackQuery, item: dict[str, Any]) -> float:
    scene_tags = {_norm(tag) for tag in (query.tags or []) if tag}
    if not scene_tags:
        return 0.0
    item_tags = {
        _norm(tag)
        for tag in [*(item.get("Tags") or []), *(item.get("Genres") or [])]
        if tag
    }
    if not item_tags:
        return 0.0
    overlap = len(scene_tags & item_tags)
    return min(1.0, overlap / min(len(scene_tags), 8))


def _plot_match(query: PlaybackQuery, item: dict[str, Any]) -> float:
    scene_tokens = _sig(query.plot or "")
    item_tokens = _sig(item.get("Overview") or "")
    if not scene_tokens or not item_tokens:
        return 0.0
    return min(1.0, len(scene_tokens & item_tokens) / min(len(scene_tokens), len(item_tokens)))


def _external_match(query: PlaybackQuery, item: dict[str, Any]) -> float:
    provider_ids = item.get("ProviderIds") or {}
    if not isinstance(provider_ids, dict) or not provider_ids:
        return 0.0
    values = [_norm_code(value) for value in provider_ids.values() if value]
    for external in (query.external_ids or {}).values():
        normalized = _norm_code(external)
        if normalized and any(normalized in value or value in normalized for value in values if value):
            return 1.0
    for source_url in (query.source_urls or {}).values():
        normalized = _norm_code(source_url)
        if normalized and any(value and value in normalized for value in values):
            return 1.0
    return 0.0


def _score_item(query: PlaybackQuery, item: dict[str, Any]) -> tuple[float, bool, float]:
    title_score, title_exact = _title_match(query, item)
    file_score = _file_match(query, item)
    code_score = _code_match(query, item)
    actor_score, _ = _actor_match(query, item)
    studio_score = _studio_match(query, item)
    release_score = _release_match(query, item)
    runtime_score = _runtime_match(query, item)
    tag_score = _tag_match(query, item)
    plot_score = _plot_match(query, item)
    external_score = _external_match(query, item)

    score = 0.0
    if file_score >= 1.0:
        score += 200
    if code_score >= 1.0:
        score += 120
    score += title_score * 70
    score += actor_score * 25
    score += studio_score * 15
    score += release_score * 10
    score += runtime_score * 10
    score += tag_score * 10
    score += plot_score * 10
    score += external_score * 10

    accepted = False
    if file_score >= 1.0 or code_score >= 1.0:
        accepted = True
    elif title_score >= 0.55 and score >= 50:
        accepted = True
    elif (
        title_score >= 0.30
        and studio_score >= 0.8
        and actor_score >= 0.5
        and (release_score >= 0.9 or runtime_score >= 0.7 or plot_score >= 0.5 or external_score >= 0.8)
    ):
        accepted = True
    elif plot_score >= 0.75 and studio_score >= 0.8 and actor_score >= 0.5:
        accepted = True
    return score, accepted, title_score


class JellyfinProvider(PlaybackProvider):
    def __init__(self, context: PluginContext, config: JellyfinConfig) -> None:
        self._http = context.http_client
        self._web = context.web_client
        self._config = config
        self._base = config.url.rstrip("/")
        self._items: list[dict[str, Any]] = []
        self._items_at = 0.0
        self._lock = asyncio.Lock()

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f'MediaBrowser Token="{self._config.api_key}"',
            "Accept": "application/json",
        }

    def _require_key(self) -> None:
        if not self._config.api_key:
            raise SourceError(FailureReason.NO_USABLE_METADATA, detail="未配置 Jellyfin API Key")

    async def _get_json(self, path: str, params: dict[str, Any] | None = None) -> Any:
        url = f"{self._base}{path}"
        if params:
            url = f"{url}?{urlencode(params)}"
        # Jellyfin 是本机 Docker 服务，必须绕过 Amane 的全局代理；否则容器名会被代理接管并返回空响应。
        return await self._web.get_json(url, headers=self._headers(), use_proxy=False)

    async def _load_items(self) -> list[dict[str, Any]]:
        self._require_key()
        now = time.monotonic()
        if self._items and now - self._items_at < self._config.library_cache_seconds:
            return self._items
        async with self._lock:
            now = time.monotonic()
            if self._items and now - self._items_at < self._config.library_cache_seconds:
                return self._items
            gathered: list[dict[str, Any]] = []
            start = 0
            limit = 500
            while True:
                data = await self._get_json(
                    "/Items",
                    {
                        "Recursive": "true",
                        "IncludeItemTypes": "Movie",
                        "Fields": _JF_FIELDS,
                        "StartIndex": start,
                        "Limit": limit,
                    },
                )
                if not isinstance(data, dict):
                    raise SourceError(FailureReason.PARSE_ERROR, detail="Jellyfin 返回格式异常")
                items = data.get("Items") or []
                if not isinstance(items, list):
                    raise SourceError(FailureReason.PARSE_ERROR, detail="Jellyfin 条目列表格式异常")
                gathered.extend(item for item in items if isinstance(item, dict))
                start += len(items)
                total = data.get("TotalRecordCount")
                if not items or len(items) < limit or (isinstance(total, int) and start >= total) or start >= 100_000:
                    break
            self._items = gathered
            self._items_at = time.monotonic()
            return self._items

    def _matches(self, query: PlaybackQuery, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        scored: list[tuple[float, bool, dict[str, Any]]] = []
        for item in items:
            score, accepted, _ = _score_item(query, item)
            if accepted:
                scored.append((score, True, item))
        scored.sort(key=lambda row: row[0], reverse=True)
        if not scored:
            return []
        top_score, _, top = scored[0]
        if len(scored) == 1:
            return [top]
        second = scored[1][0]
        if top_score - second >= 12:
            return [top]
        # 同分时优先精确番号/文件名, 再优先标题更接近的条目.
        top_title, top_exact = _title_match(query, top)
        second_title, _ = _title_match(query, scored[1][2])
        if _code_match(query, top) >= 1.0 and _code_match(query, scored[1][2]) < 1.0:
            return [top]
        if top_exact and not _title_match(query, scored[1][2])[1]:
            return [top]
        if top_title >= second_title + 0.1:
            return [top]
        return [top]

    def _media_sources(self, item: dict[str, Any]) -> list[dict[str, Any]]:
        sources = [source for source in (item.get("MediaSources") or []) if isinstance(source, dict)]
        return sources

    def _offer_key(self, item: dict[str, Any], index: int) -> str:
        item_id = str(item.get("Id") or "")
        if not item_id:
            raise SourceError(FailureReason.NO_USABLE_METADATA, detail="Jellyfin 条目缺少 ID")
        return item_id if index == 0 else f"{item_id}-{index}"

    def _parse_offer_key(self, key: str) -> tuple[str, int]:
        match = re.fullmatch(r"([0-9a-fA-F]{32})(?:-(\d+))?", str(key or "").strip())
        if not match:
            raise SourceError(FailureReason.NO_USABLE_METADATA, detail="未知的 Jellyfin 流")
        return match.group(1), int(match.group(2) or 0)

    def _content_type(self, source: dict[str, Any]) -> str:
        container = str(source.get("Container") or "").lower()
        first = container.split(",", 1)[0].strip()
        mapping = {
            "mp4": "video/mp4",
            "m4v": "video/mp4",
            "mov": "video/quicktime",
            "webm": "video/webm",
            "mkv": "video/x-matroska",
            "avi": "video/x-msvideo",
            "ts": "video/mp2t",
            "m2ts": "video/mp2t",
        }
        return mapping.get(first, "video/mp4")

    def _subtitles(self, item: dict[str, Any], source: dict[str, Any], source_index: int) -> tuple[SubtitleTrack, ...]:
        tracks: list[SubtitleTrack] = []
        for stream in source.get("MediaStreams") or []:
            if not isinstance(stream, dict) or stream.get("Type") != "Subtitle":
                continue
            index = stream.get("Index")
            if index is None:
                continue
            item_id = str(item.get("Id") or "")
            label = str(stream.get("DisplayTitle") or stream.get("Language") or "字幕")
            language = str(stream.get("Language") or "") or None
            tracks.append(
                SubtitleTrack(
                    id=f"{item_id}-{source_index}-{index}",
                    label=label,
                    language=language,
                )
            )
        return tuple(tracks)

    async def probe(self, query: PlaybackQuery) -> tuple[PlaybackOffer, ...]:
        self._require_key()
        items = await self._load_items()
        matched = self._matches(query, items)
        if not matched:
            raise SourceError(FailureReason.NO_USABLE_METADATA, detail="未在 Jellyfin 中找到对应影片")
        offers: list[PlaybackOffer] = []
        seen: set[str] = set()
        for item in matched:
            for index, source in enumerate(self._media_sources(item)):
                key = self._offer_key(item, index)
                if key in seen:
                    continue
                seen.add(key)
                offers.append(
                    PlaybackOffer(
                        key=key,
                        name=str(item.get("Name") or "Jellyfin 影片"),
                        content_type=self._content_type(source),
                        seekable=True,
                        subtitles=self._subtitles(item, source, index),
                    )
                )
        if not offers:
            raise SourceError(FailureReason.NO_USABLE_METADATA, detail="Jellyfin 条目没有可用的媒体源")
        return tuple(offers)

    async def resolve(self, query: PlaybackQuery) -> UpstreamPlaybackTarget | None:
        self._require_key()
        if query.selected_key:
            key = query.selected_key
        else:
            matches = self._matches(query, await self._load_items())
            if not matches:
                raise SourceError(FailureReason.NO_USABLE_METADATA, detail="未在 Jellyfin 中找到对应影片")
            key = self._offer_key(matches[0], 0)
        item_id, index = self._parse_offer_key(key)
        item = next((row for row in await self._load_items() if str(row.get("Id") or "") == item_id), None)
        if item is None:
            raise SourceError(FailureReason.NO_USABLE_METADATA, detail="Jellyfin 条目已不存在")
        sources = self._media_sources(item)
        if index >= len(sources):
            raise SourceError(FailureReason.NO_USABLE_METADATA, detail="所选 Jellyfin 流不存在")
        source = sources[index]
        source_id = str(source.get("Id") or item_id)
        url = (
            f"{self._base}/Videos/{item_id}/stream?static=true&"
            f"{urlencode({'MediaSourceId': source_id})}"
        )
        return UpstreamPlaybackTarget(
            url=url,
            headers=self._headers(),
            content_type=self._content_type(source),
            cache_ttl=self._config.cache_ttl if self._config.cache_ttl > 0 else None,
        )

    async def subtitle(self, query: PlaybackQuery, track_id: str) -> UpstreamPlaybackTarget | None:
        self._require_key()
        match = re.fullmatch(r"([0-9a-fA-F]{32})-(\d+)-(\d+)", str(track_id or ""))
        if not match:
            return None
        item_id, source_index, stream_index = match.group(1), int(match.group(2)), match.group(3)
        item = next((row for row in await self._load_items() if str(row.get("Id") or "") == item_id), None)
        if item is None:
            return None
        sources = self._media_sources(item)
        if source_index >= len(sources):
            return None
        source_id = str(sources[source_index].get("Id") or item_id)
        url = f"{self._base}/Videos/{item_id}/{source_id}/Subtitles/{stream_index}/Stream.vtt"
        return UpstreamPlaybackTarget(
            url=url,
            headers={**self._headers(), "Accept": "text/vtt"},
            content_type="text/vtt",
        )


class Plugin(PlaybackPlugin):
    config_model = JellyfinConfig

    @classmethod
    @override
    def descriptor(cls) -> SourceDescriptor:
        return SourceDescriptor(
            id=PLUGIN_ID,
            name="Jellyfin",
            version="0.1.1",
            capabilities=frozenset({SourceCapability.PLAYBACK}),
            urls=("http://192.168.112.43:18097",),
        )

    @override
    def build_playback(self, context: PluginContext, config: BaseModel) -> PlaybackProvider:
        if not isinstance(config, JellyfinConfig):
            raise TypeError("unexpected config type")
        return JellyfinProvider(context, config)
