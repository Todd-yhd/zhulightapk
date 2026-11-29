'use strict';

/*
 * 本文件保留自 ApkStart（https://github.com/RoutineMiku/apkstart）。
 * Copyright (c) 2026 ApkStart contributors — MIT License。
 * 完整许可文本见项目根目录的 LICENSE 文件。
 * 修改时请保留本声明。
 */

/**
 * 下载来源与测速（**只服务运行时组件下载**，不含在线更新）。
 *
 * 国内直连 Google 官方源和 GitHub 都有坑：
 *   1. dl.google.com 的 emulator 与系统镜像偶尔只有几十 KB/s，1.1GB 要下几小时；
 *   2. GitHub 资产（objects.githubusercontent.com）单连接限速，常在 100KB/s 上下。
 *
 * 所以这里不预设「谁是主源」，而是列出候选地址后用真实字节测速：
 *   把「直连 / 镜像前缀拼接」全部列出来，每个地址真下 256KB，
 *   按实测速度排序，取最快的那个。失败自动换下一条。
 *
 * 测速结果在内存里缓存 30 分钟（同一进程内下多个组件不必重复测）。
 *
 * 注意：组件本身的地址常量（adb / emulator / 系统镜像 / 仓库地址）定义在
 * provision.js 的 SOURCES 里，这个文件只负责「怎么选一条快的路去下」。
 */
const https = require('https');
const http = require('http');
const { URL } = require('url');

/** 已知可用的 GitHub 加速前缀。只在用户开启 autoMirror 且未自定义时参与测速。 */
const KNOWN_MIRRORS = [
  'https://ghfast.top/',
  'https://gh-proxy.com/',
];

/**
 * 一次测速的采样字节数。
 * 128KB 太小：握手 + TLS 就有几百毫秒，测出来的「速度」其实主要在测延迟，
 * 会把「延迟高但带宽大」的源误判成慢。256KB 能把两者分开，流量也可以接受。
 */
const SAMPLE_BYTES = 256 * 1024;

function openUrl(url, { timeout = 10000, headers = {}, redirects = 0, followRedirect = true } = {}) {
  return new Promise((resolve, reject) => {
    if (redirects > 6) return reject(new Error('重定向次数过多'));
    let u;
    try { u = new URL(url); } catch (_) { return reject(new Error('地址无效')); }
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.request(url, {
      method: 'GET',
      timeout,
      headers: {
        'User-Agent': 'zhulightapk/0.3 (Windows)',
        'Accept-Encoding': 'identity',
        ...headers,
      },
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && followRedirect) {
        res.resume();
        const next = new URL(res.headers.location, url).href;
        openUrl(next, { timeout, headers, redirects: redirects + 1, followRedirect }).then(resolve, reject);
        return;
      }
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('连接超时')));
    req.on('error', reject);
    req.end();
  });
}

/** 取一小段 JSON（带重定向、超时、大小上限） */
async function getJson(url, timeout = 10000) {
  const res = await openUrl(url, { timeout });
  if (res.statusCode < 200 || res.statusCode >= 300) {
    res.resume();
    throw new Error(`${new URL(url).host} ${res.statusCode}`);
  }
  const chunks = [];
  let len = 0;
  await new Promise((resolve, reject) => {
    res.on('data', (c) => {
      len += c.length;
      if (len > 4 * 1024 * 1024) { res.destroy(); resolve(); return; }
      chunks.push(c);
    });
    res.on('end', resolve);
    res.on('error', reject);
  });
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * 真下载一小段字节来测速度。
 * @returns {Promise<{url:string, ok:boolean, speed:number, got:number, ms:number, error?:string}>}
 */
function measure(url, { bytes = SAMPLE_BYTES, timeoutMs = 9000 } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let firstAt = 0;
    let got = 0;
    let settled = false;
    let req = null;
    const done = (ok, error) => {
      if (settled) return;
      settled = true;
      try { req?.destroy(); } catch (_) { /* ignore */ }
      const now = Date.now();
      // 吞吐只算「开始收到字节之后」的时间：TLS 握手 + DNS 那几百毫秒是固定开销，
      // 对 1.4GB 的包几乎不影响总耗时，混进速度里会把判断带偏。
      const span = Math.max(1, now - (firstAt || t0));
      resolve({
        url,
        ok: ok && got > 0,
        got,
        ms: now - t0,
        ttfb: firstAt ? firstAt - t0 : 0,
        speed: ok && got > 0 ? (got / span) * 1000 : 0,
        error,
      });
    };
    const timer = setTimeout(() => done(got > 0), timeoutMs);
    if (timer.unref) timer.unref();

    openUrl(url, {
      timeout: timeoutMs,
      headers: { Range: `bytes=0-${bytes - 1}` },
    }).then((res) => {
      req = res;
      if (res.statusCode >= 400) {
        res.resume();
        clearTimeout(timer);
        done(false, `HTTP ${res.statusCode}`);
        return;
      }
      res.on('data', (c) => {
        if (!firstAt) firstAt = Date.now();
        got += c.length;
        if (got >= bytes) { clearTimeout(timer); done(true); }
      });
      // 资产本身比样本还小：读到 EOF 也算成功
      res.on('end', () => { clearTimeout(timer); done(got > 0); });
      res.on('error', (e) => { clearTimeout(timer); done(false, e.message); });
    }).catch((e) => { clearTimeout(timer); done(false, e.message); });
  });
}

/** 把 GitHub 资产地址套上镜像前缀 */
function withMirror(url, prefix) {
  if (!prefix || !/^https?:\/\//i.test(prefix)) return '';
  const p = prefix.endsWith('/') ? prefix : `${prefix}/`;
  return `${p}${url}`;
}

/**
 * Gitee 发行版附件单文件上限 100MB，安装包 105~110MB 装不下，所以发布时切成
 * xxx.zip.part1 / xxx.zip.part2。这里把分片还原成一个逻辑资产：
 *   { name: 'xxx.zip', size: 总和, parts: [{index, size, urls:[...]}] }
 * 分片必须从 part1 开始连续，否则视为残缺、丢弃（宁可用整包，也不下一个坏包）。
 */
function groupParts(assets) {
  const groups = new Map();
  const out = [];
  for (const a of assets) {
    const m = /^(.*)\.part(\d+)$/i.exec(String(a.name || ''));
    if (!m) { out.push(a); continue; }
    const base = m[1];
    const idx = Number(m[2]);
    let g = groups.get(base);
    if (!g) {
      g = { name: base, size: 0, parts: [], partial: true };
      groups.set(base, g);
      out.push(g);
    }
    let p = g.parts.find((x) => x.index === idx);
    if (!p) {
      p = { index: idx, size: Number(a.size) || 0, urls: [] };
      g.parts.push(p);
    }
    if (a.url && !p.urls.includes(a.url)) p.urls.push(a.url);
    if (!p.size) p.size = Number(a.size) || 0;
  }
  for (const g of groups.values()) {
    g.parts.sort((x, y) => x.index - y.index);
    const contiguous = g.parts.every((p, i) => p.index === i + 1);
    g.size = g.parts.reduce((n, p) => n + (Number(p.size) || 0), 0);
    // 注意：Gitee 的发行版资产条目只有 name/url，**没有 size**。
    // 以「size>0」作为完整性条件会把整组分片判成残缺而丢弃（实测踩过），
    // 所以这里只要求「分片连续 + 每个分片有地址」；大小未知时进度按已收字节显示。
    if (!contiguous || !g.parts.every((p) => p.urls.length)) g.broken = true;
  }
  return { list: out.filter((a) => !a.broken), broken: [...groups.values()].filter((g) => g.broken).map((g) => g.name) };
}

/** mirrors 列表：用户自定义优先，其次内置（autoMirror 关掉就只用自定义的） */
function mirrorList(settings) {
  const r = (settings && settings.runtime) || {};
  const custom = String(r.mirrorPrefix || process.env.ZHULIGHTAPK_MIRROR || '').trim();
  if (custom) return [custom];
  if (r.autoMirror === false) return [];
  return KNOWN_MIRRORS.slice();
}

class Sources {
  constructor(settingsFn) {
    this.settings = typeof settingsFn === 'function' ? settingsFn : () => ({});
    this._rankCache = new Map();   // url -> {at, speed, ok}
    this._rankTtl = 30 * 60 * 1000;
    // 版本检查结果缓存：Gitee 的匿名调用限流很紧（连续几次就 403），
    // 而「有没有新版本」本来也不需要秒级新鲜度。
    this._relCache = { at: 0, key: '', value: null };
    this._relTtl = 10 * 60 * 1000;
    // 熔断：某个源被限流/报错后，一段时间内直接跳过它，不再每次启动都撞墙
    this._blocked = new Map();     // sourceId -> until(ms)
    this._blockMs = 15 * 60 * 1000;
  }

  /** 该源是否处于熔断期；返回 null 表示可用，否则返回给用户看的原因 */
  /** 各源的最新 release（并发，任何一个失败都不影响另一个） */
  /**
   * 不依赖 API 的兜底：直接跟随 `/releases/latest` 的 302 拿到 tag。
   *
   * 为什么必须有这一条：GitHub 的匿名 API 每个 IP 每小时只有 60 次，
   * Gitee 的匿名 API 更紧（实测连点几次就 403 Rate Limit Exceeded）。
   * 公司/校园网、运营商 NAT 出口下，用户很容易「检查更新失败」——
   * 而 `releases/latest` 这个网页跳转是走 CDN 的，不消耗 API 额度。
   *
   * 拿到 tag 之后资产名可以按发布约定拼出来：
   *   zhulightapk-<tag>-win64-portable.zip / zhulightapk-<version>-Setup.exe / zhulightapk-runtime-<tag>.zip
   */

  /** 用 tag 拼一份「最小可用」的 release（没有 API 时用） */
  /**
   * 合并两边的最新版本：版本号更高的胜出，但**资产列表取并集**，
   * 这样即使 Gitee 只放了元数据、资产在 GitHub，也能两条路都试。
   */

  /**
   * 某个资产在所有源 + 镜像下的候选地址（去重、保序：源站优先，其次镜像）。
   * 镜像只套在 GitHub 的地址上：ghfast / gh-proxy 只代理 GitHub，
   * 把 Gitee 的链接拼上去只会得到一个 403，白白多测一次速。
   */
  candidates(assetOrUrl) {
    // 支持三种入参：单个地址、资产对象（url）、合并后的资产对象（urls 数组，含两个源）
    const urls = (typeof assetOrUrl === 'string'
      ? [assetOrUrl]
      : (assetOrUrl && (assetOrUrl.urls && assetOrUrl.urls.length ? assetOrUrl.urls : [assetOrUrl.url])))
      .filter(Boolean);
    const out = [];
    if (!urls.length) return out;
    const mirrors = mirrorList(this.settings());
    for (const url of urls) {
      if (out.includes(url)) continue;
      out.push(url);
      let host = '';
      try { host = new URL(url).host.toLowerCase(); } catch (_) { continue; }
      const isGithub = /(^|\.)github\.com$/.test(host) || /(^|\.)githubusercontent\.com$/.test(host);
      if (!isGithub) continue;
      for (const m of mirrors) {
        const u = withMirror(url, m);
        if (u && !out.includes(u)) out.push(u);
      }
    }
    return out;
  }

  /**
   * 按实测速度排序候选地址。测速结果缓存 30 分钟；
   * 全部测速失败就退回原始顺序（保证「最坏情况还是能下」）。
   */
  async rank(urls, { onProgress } = {}) {
    const list = (urls || []).filter(Boolean);
    if (list.length <= 1) return list;
    const now = Date.now();
    const need = [];
    for (const u of list) {
      const c = this._rankCache.get(u);
      if (!c || now - c.at > this._rankTtl) need.push(u);
    }
    if (need.length) {
      onProgress?.({ stage: 'probe', message: `正在测速 ${need.length} 个下载源…` });
      // 顺序测而不是并发测：并发会互相抢带宽，测出来的名次变成「谁抢得凶」，
      // 而不是「谁真的快」。每个源 256KB，正常也就一秒左右。
      // 单个源最多等 6 秒就放弃（旧版 9 秒 × 4 个源 = 最长 36 秒没有任何字节进度，
      // 用户看到的就是「卡在准备运行时」）；测速失败只会排到最后，不影响能下载。
      let i = 0;
      for (const u of need) {
        i += 1;
        let host = u;
        try { host = new URL(u).host; } catch (_) { /* 地址不合法就原样显示 */ }
        onProgress?.({ stage: 'probe', message: `正在测速第 ${i}/${need.length} 个源：${host}…` });
        // eslint-disable-next-line no-await-in-loop
        const r = await measure(u, { timeoutMs: 6000 });
        this._rankCache.set(u, { at: Date.now(), ok: r.ok, speed: r.speed });
      }
    }
    const score = (u) => {
      const c = this._rankCache.get(u);
      return c && c.ok ? c.speed : -1;
    };
    const sorted = list.slice().sort((a, b) => score(b) - score(a));
    const best = sorted[0];
    const s = score(best);
    if (s > 0) {
      onProgress?.({
        stage: 'probe',
        message: `已选最快的源：${new URL(best).host}（约 ${(s / 1048576).toFixed(2)} MB/s）`,
      });
    }
    return sorted;
  }

  /** 测速缓存清空（用户改了镜像前缀 / 换了网络后调用） */
}

module.exports = { Sources, measure, KNOWN_MIRRORS, withMirror, mirrorList };
