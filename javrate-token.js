// JavRate 分片补签名 v5：签名约 30 秒过期，剩余 15 秒即提前续签。
// v5 修复（2026-12-25 SNOS-422 1080P 403）：旧版只存一部影片的签名（单槽），
// Rex 缓存资源后点播另一部片时，过期 playlist 因目录与已存签名不一致被直接
// 放行 → 403。改多槽映射 javrate_map：目录前缀 -> {q:签名query, p:player页URL}。
// 1) player 页响应：解析签名 playlist，存映射（模块取资源时必然先抓 player 页）。
// 2) playlist 带签名且未过期：更新映射后放行。
// 3) playlist 过期/无签名、分片无签名：按目录查映射，签名新鲜直接拼/重写，
//    过期则用该片自己的 player 页刷新（校验目录一致才套用）。
(function () {
  var url = ($request && $request.url) || "";
  var isPlayer = /^https:\/\/(www\.)?javrate\.com\/player\/v2/.test(url);

  function rootPrefix(p) {
    var dir = p.slice(0, p.lastIndexOf("/") + 1);
    return dir.replace(/\/(720p|1080p|480p|360p)\/$/, "/");
  }
  function expiresOf(queryStr) {
    var m = /(?:^|&)expires=(\d+)/.exec(queryStr || "");
    if (!m) return 0;
    var v = parseInt(m[1], 10);
    if (v > 1000000000000) v = Math.floor(v / 1000);
    return v;
  }
  function loadMap() {
    try { return JSON.parse($persistentStore.read("javrate_map") || "{}") || {}; }
    catch (e) { return {}; }
  }
  function saveMap(map) {
    var keys = Object.keys(map);
    if (keys.length > 8) { // 只留最近 8 部
      keys.sort(function (a, b) { return (map[a].t || 0) - (map[b].t || 0); });
      for (var i = 0; i < keys.length - 8; i++) delete map[keys[i]];
    }
    $persistentStore.write(JSON.stringify(map), "javrate_map");
  }
  function putEntry(prefix, query, playerUrl) {
    if (!prefix || !query) return;
    var map = loadMap();
    var old = map[prefix] || {};
    map[prefix] = { q: query, p: playerUrl || old.p || "", t: Math.floor(Date.now() / 1000) };
    saveMap(map);
    // 兼容旧单槽（旧版脚本/回滚时仍可用）
    $persistentStore.write(prefix + "\n" + query, "javrate_token");
  }
  function parseSigned(html) {
    html = String(html || "").replace(/\\\//g, "/").replace(/\\u0026/gi, "&").replace(/&amp;/g, "&");
    var m = /https:\/\/cloud-hot-\d+\.avking\.xyz\/[^\s"'<>\\]+?\.m3u8\?[^\s"'<>\\]+/.exec(html);
    if (!m) return null;
    var nq = m[0].indexOf("?");
    var query = m[0].slice(nq + 1);
    if (query.indexOf("token=") < 0) return null;
    return { prefix: rootPrefix(m[0].slice(0, nq)), query: query };
  }

  // ---- player 页响应：存映射 ----
  if (isPlayer && typeof $response !== "undefined" && $response && $response.body) {
    var found = parseSigned($response.body);
    if (found) putEntry(found.prefix, found.query, url);
    $done({});
    return;
  }
  // ---- player 页请求：存 URL（兼容旧逻辑） ----
  if (isPlayer) {
    $persistentStore.write(url, "javrate_player_url");
    $done({});
    return;
  }

  var q = url.indexOf("?");
  var path = q >= 0 ? url.slice(0, q) : url;
  var query = q >= 0 ? url.slice(q + 1) : "";
  var root = rootPrefix(path);
  var now = Math.floor(Date.now() / 1000);
  var replaceQuery = false;

  function applyQuery(prefix, queryStr) {
    var rel = path.slice(root.length);
    $done({ url: prefix + rel + "?" + queryStr + (!replaceQuery && query ? "&" + query : "") });
  }

  // ---- playlist 带签名且新鲜：更新映射放行 ----
  if (query.indexOf("token=") >= 0) {
    var exp0 = expiresOf(query);
    if (path.slice(-5) !== ".m3u8" || !exp0 || exp0 - now > 15) {
      if (path.slice(-5) === ".m3u8") putEntry(root, query, "");
      $done({});
      return;
    }
    replaceQuery = true; // 过期 playlist：重写 query
  }

  // ---- 查映射（无则退回旧单槽） ----
  var map = loadMap();
  var entry = map[root] || null;
  if (!entry) {
    var legacy = ($persistentStore.read("javrate_token") || "").split("\n");
    if (legacy[0] === root && legacy[1]) {
      entry = { q: legacy[1], p: $persistentStore.read("javrate_player_url") || "" };
    }
  }
  if (!entry || !entry.q) { $done({}); return; }
  if (expiresOf(entry.q) - now > 15) { applyQuery(root, entry.q); return; }

  // ---- 过期：用该片 player 页刷新；并发只让一个刷 ----
  var lockKey = "javrate_refresh_at";
  var lockAt = parseInt($persistentStore.read(lockKey) || "0", 10);
  if (now - lockAt < 6 && typeof setTimeout === "function") {
    var waited = 0;
    (function poll() {
      var e2 = loadMap()[root];
      if (e2 && expiresOf(e2.q) - Math.floor(Date.now() / 1000) > 15) {
        applyQuery(root, e2.q); return;
      }
      waited += 200;
      if (waited >= 3000) { applyQuery(root, entry.q); return; }
      setTimeout(poll, 200);
    })();
    return;
  }
  var failAt = parseInt($persistentStore.read("javrate_refresh_fail_at") || "0", 10);
  if (now - failAt < 4 || !entry.p) { applyQuery(root, entry.q); return; }
  $persistentStore.write(String(now), lockKey);

  $httpClient.get({
    url: entry.p,
    headers: {
      "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "zh-CN,zh-Hans;q=0.9",
      "Referer": "https://www.javrate.com/"
    }
  }, function (error, response, data) {
    var fresh = (!error && data) ? parseSigned(data) : null;
    if (fresh && fresh.prefix === root) {
      putEntry(fresh.prefix, fresh.query, entry.p);
      applyQuery(root, fresh.query);
      return;
    }
    if (fresh) putEntry(fresh.prefix, fresh.query, entry.p); // 目录变了也存下，下次对上
    $persistentStore.write(String(Math.floor(Date.now() / 1000)), "javrate_refresh_fail_at");
    applyQuery(root, entry.q);
  });
})();
