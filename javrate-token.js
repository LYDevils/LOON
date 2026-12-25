// JavRate 分片补签名 v4：签名约 30 秒过期，剩余 15 秒即提前续签（减少拉进度撞上续签等待），过期时自动重抓 player 页刷新。
// 1) 拦截 www.javrate.com/player/v2*：存下 player URL（刷新签名用）。
// 2) cloud-hot playlist 带 token 且未过期：存 "目录前缀\nquery"（query 含 expires）。
// 3) playlist 带 token 但已过期/将过期（Rex 缓存资源后切清晰度）：刷新签名并重写 URL query。
// 4) 分片/子 playlist 无 token：签名未过期直接拼；已过期/将过期则
//    用存下的 player URL 重新请求，解析新 playlist 的 query 后再拼。
(function () {
  var url = ($request && $request.url) || "";

  // ---- player 页：只存 URL ----
  if (/^https:\/\/(www\.)?javrate\.com\/player\/v2/.test(url)) {
    $persistentStore.write(url, "javrate_player_url");
    $done({});
    return;
  }

  var q = url.indexOf("?");
  var path = q >= 0 ? url.slice(0, q) : url;
  var query = q >= 0 ? url.slice(q + 1) : "";

  function rootPrefix(p) {
    var dir = p.slice(0, p.lastIndexOf("/") + 1);
    return dir.replace(/\/(720p|1080p|480p|360p)\/$/, "/");
  }
  function expiresOf(queryStr) {
    var m = /(?:^|&)expires=(\d+)/.exec(queryStr || "");
    if (!m) return 0;
    var v = parseInt(m[1], 10);
    if (v > 1000000000000) v = Math.floor(v / 1000); // 毫秒转秒
    return v;
  }
  var replaceQuery = false; // 原请求已带旧签名时，重写 query 而不是追加
  function applyQuery(prefix, queryStr, relBase) {
    // 用新目录前缀 + 相对路径，目录变化时也能对上
    var rel = path.slice((relBase || prefix).length);
    $done({ url: prefix + rel + "?" + queryStr + (!replaceQuery && query ? "&" + query : "") });
  }
  // 存储格式：目录前缀\nquery[\n旧目录前缀(刷新后目录变化时的别名)]
  function parseSaved(raw) {
    var parts = (raw || "").split("\n");
    return { prefix: parts[0] || "", query: parts[1] || "", alias: parts[2] || "" };
  }
  function relBaseOf(rec) {
    if (rec.prefix && path.indexOf(rec.prefix) === 0) return rec.prefix;
    if (rec.alias && path.indexOf(rec.alias) === 0) return rec.alias;
    return "";
  }

  var now0 = Math.floor(Date.now() / 1000);
  // ---- playlist 带签名：未过期存下来；已过期/将过期走刷新重写 ----
  var expiredPlaylist = false;
  if (query.indexOf("token=") >= 0) {
    var exp0 = expiresOf(query);
    if (path.slice(-5) !== ".m3u8" || !exp0 || exp0 - now0 > 15) {
      if (path.slice(-5) === ".m3u8") {
        $persistentStore.write(rootPrefix(path) + "\n" + query, "javrate_token");
      }
      $done({});
      return;
    }
    expiredPlaylist = true;
    replaceQuery = true;
  }

  // ---- 无签名请求拼签名 / 过期 playlist 重写签名：过期先刷新 ----
  var rec = parseSaved($persistentStore.read("javrate_token"));
  var prefix = rec.prefix;
  var savedQuery = rec.query;
  var relBase = relBaseOf(rec);
  if (expiredPlaylist) {
    // 只刷新与已存签名同目录的 playlist，避免把别部影片的签名套过来；
    // 已存签名本身更新时直接用它重写，不必再抓 player 页。
    if (!relBase) { $done({}); return; }
    if (savedQuery && expiresOf(savedQuery) - now0 > 15) {
      applyQuery(prefix, savedQuery, relBase);
      return;
    }
    prefix = rootPrefix(path);
    savedQuery = query;
    relBase = prefix;
  }
  if (!prefix || !savedQuery || !relBase) { $done({}); return; }

  var exp = expiresOf(savedQuery);
  var now = Math.floor(Date.now() / 1000);
  if (!exp || exp - now > 15) { // 剩余 >15 秒直接拼；<=15 提前续签，避开 seek 时才续
    applyQuery(prefix, savedQuery, relBase);
    return;
  }

  // 已过期/将过期：刷新。并发分片只让一个去刷，其余等结果。
  var lockAt = parseInt($persistentStore.read("javrate_refresh_at") || "0", 10);
  if (now - lockAt < 6 && typeof setTimeout === "function") {
    var waited = 0;
    (function poll() {
      var r2 = parseSaved($persistentStore.read("javrate_token"));
      if (r2.query && expiresOf(r2.query) - Math.floor(Date.now() / 1000) > 15) {
        applyQuery(r2.prefix, r2.query, relBase);
        return;
      }
      var failAt = parseInt($persistentStore.read("javrate_refresh_fail_at") || "0", 10);
      if (Math.floor(Date.now() / 1000) - failAt < 6) { applyQuery(prefix, savedQuery, relBase); return; }
      waited += 200;
      if (waited >= 3000) { applyQuery(prefix, savedQuery, relBase); return; }
      setTimeout(poll, 200);
    })();
    return;
  }

  var failAt0 = parseInt($persistentStore.read("javrate_refresh_fail_at") || "0", 10);
  if (now - failAt0 < 4) { applyQuery(prefix, savedQuery, relBase); return; } // 刚失败过，快速回退不干等
  var playerUrl = $persistentStore.read("javrate_player_url") || "";
  if (!playerUrl) { applyQuery(prefix, savedQuery, relBase); return; }
  $persistentStore.write(String(now), "javrate_refresh_at");

  $httpClient.get({
    url: playerUrl,
    headers: {
      "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "zh-CN,zh-Hans;q=0.9",
      "Referer": "https://www.javrate.com/"
    }
  }, function (error, response, data) {
    var html = (!error && data) ? String(data) : "";
    // 还原转义：\/ 、\u0026 、&amp;
    html = html.replace(/\\\//g, "/").replace(/\\u0026/gi, "&").replace(/&amp;/g, "&");
    var m = /https:\/\/cloud-hot-\d+\.avking\.xyz\/[^\s"'<>\\]+?\.m3u8\?[^\s"'<>\\]+/.exec(html);
    if (m) {
      var newUrl = m[0];
      var nq = newUrl.indexOf("?");
      var newPrefix = rootPrefix(newUrl.slice(0, nq));
      var newQuery = newUrl.slice(nq + 1);
      if (newQuery.indexOf("token=") >= 0) {
        $persistentStore.write(newPrefix + "\n" + newQuery + "\n" + relBase, "javrate_token");
        applyQuery(newPrefix, newQuery, relBase);
        return;
      }
    }
    // 刷新失败：拼旧签名（可能 403，但不比不拼差）；记失败时间让并发分片快速回退
    $persistentStore.write(String(Math.floor(Date.now() / 1000)), "javrate_refresh_fail_at");
    applyQuery(prefix, savedQuery, relBase);
  });
})();
