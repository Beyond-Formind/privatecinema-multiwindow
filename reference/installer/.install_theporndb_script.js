const { Level } = require('level');
const fs = require('fs');
const crypto = require('crypto');

const DB = process.argv[2];
const SOURCE_FILE = process.argv[3] || 'theporndb刮削.user.js';
const SCRIPT_NAME = 'theporndb刮削';
const SCRIPT_NAMESPACE = 'theporndb-jellyfin';

function parseHeader(source) {
  const m = source.match(/^\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==/m);
  if (!m) throw new Error('userscript header not found');
  return m[0];
}

function parseLines(header, key) {
  const re = new RegExp('^// @' + key + '\\s+(.+)$', 'gm');
  return [...header.matchAll(re)].map(x => x[1].trim());
}

(async () => {
  const source = fs.readFileSync(SOURCE_FILE, 'utf8');
  const header = parseHeader(source);
  const matches = parseLines(header, 'match');
  const grants = parseLines(header, 'grant');
  const connects = parseLines(header, 'connect');
  const name = (parseLines(header, 'name')[0] || SCRIPT_NAME);
  const namespace = (parseLines(header, 'namespace')[0] || SCRIPT_NAMESPACE);
  const version = (parseLines(header, 'version')[0] || '0.1.0');
  const author = (parseLines(header, 'author')[0] || 'DSH');
  const description = (parseLines(header, 'description')[0] || '');
  const runAt = (parseLines(header, 'run-at')[0] || 'document-start');
  const nameEn = (parseLines(header, 'name:en')[0] || '');

  const db = new Level(DB, { valueEncoding: 'utf8' });

  // 查找同名脚本，避免重复安装
  let existingUuid = null;
  let existingMeta = null;
  const existingNames = [];
  for await (const [key, value] of db.iterator({ gte: '!extdb.@meta#', lt: '!extdb.@meta$' })) {
    try {
      const meta = JSON.parse(value).value;
      existingNames.push(meta.name + ' (' + meta.uuid + ')');
      if (meta.name === name || (meta.name === SCRIPT_NAME && meta.namespace === namespace)) {
        existingUuid = meta.uuid;
        existingMeta = meta;
      }
    } catch (_) {}
  }

  const uuid = existingUuid || crypto.randomUUID();
  const now = Date.now();
  const options = {
    check_for_updates: false,
    comment: null,
    compat_foreach: false,
    compat_metadata: false,
    compat_powerful_this: null,
    compat_wrappedjsobject: false,
    compatopts_for_requires: true,
    noframes: null,
    override: {
      merge_connects: true,
      merge_excludes: true,
      merge_includes: true,
      merge_matches: true,
      orig_connects: connects,
      orig_excludes: [],
      orig_includes: [],
      orig_matches: matches,
      orig_noframes: null,
      orig_run_at: runAt,
      orig_run_in: [],
      orig_tags: [],
      use_blockers: [],
      use_connects: [],
      use_excludes: [],
      use_includes: [],
      use_matches: []
    },
    run_at: null,
    run_in: null,
    sandbox: null,
    tags: [],
    unwrap: null,
    user_modified: null
  };

  // Preserve Tampermonkey's per-script user settings (host permissions,
  // match exclusions, update/comment preferences) across source updates.
  if (existingMeta && existingMeta.options) {
    const previous = existingMeta.options;
    const previousOverride = previous.override || {};
    const userKeys = [
      'use_connects', 'use_blockers', 'use_matches', 'use_excludes',
      'use_includes', 'use_requires', 'use_runs', 'use_temp_connects'
    ];
    for (const key of userKeys) {
      if (previous[key] !== undefined) options[key] = previous[key];
      if (previousOverride[key] !== undefined) options.override[key] = previousOverride[key];
    }
    for (const key of ['comment', 'check_for_updates', 'user_modified']) {
      if (previous[key] !== undefined) options[key] = previous[key];
    }
  }

  const meta = {
    antifeatures: {},
    author: author,
    blockers: [],
    connects: connects,
    copyright: null,
    description: description,
    description_i18n: {},
    downloadURL: null,
    enabled: true,
    evilness: 0,
    excludes: [],
    fileURL: null,
    grant: grants,
    header: header,
    homepage: null,
    icon: null,
    icon64: null,
    includes: [],
    lastModified: now,
    matches: matches,
    name: name,
    name_i18n: nameEn ? { en: nameEn } : {},
    namespace: namespace,
    options: options,
    position: 2,
    requires: [],
    resources: [],
    supportURL: null,
    sync: {},
    tfd: {},
    updateURL: null,
    uuid: uuid,
    version: version,
    webRequest: null
  };

  const entries = {
    ['!extdb.@source#' + uuid]: JSON.stringify({ origin: 'normal', value: source }),
    ['!extdb.@meta#' + uuid]: JSON.stringify({ origin: 'normal', value: meta }),
    ['!extdb.@uid#' + uuid]: JSON.stringify({ origin: 'normal', value: name }),
    ['!extdb.@re#' + uuid]: JSON.stringify({ origin: 'normal', value: { exc: [], inc: [], match: matches } })
  };

  if (!existingUuid) {
    entries['!extdb.@st#' + uuid] = JSON.stringify({ origin: 'normal', value: { data: {}, ts: now } });
  }

  for (const [key, value] of Object.entries(entries)) {
    await db.put(key, value);
  }

  console.log('installed:', name);
  console.log('uuid:', uuid);
  console.log('namespace:', namespace, '| version:', version);
  console.log('matches:', JSON.stringify(matches));
  console.log('grants:', JSON.stringify(grants));
  console.log('connects:', JSON.stringify(connects));
  console.log('source chars:', source.length);
  console.log('existing scripts:', JSON.stringify(existingNames));
  console.log('gm storage pre-created:', !existingUuid);
  await db.close();
})().catch(e => { console.error('INSTALL ERROR', e); process.exit(1); });
