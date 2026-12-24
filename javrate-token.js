// JavRate 分片补签名：playlist 请求时记录签名 query，.ts 分片请求自动拼上。
// 签名 TTL 约 30 秒，靠每次 playlist 请求刷新存储；分片校验若不查过期则可长播。
(function () {
  var url = ($request && $request.url) || "";
  var KEY = "javrate_token_queries";
  function load() {
    try { return JSON.parse($persistentStore.read(KEY) || "{}"); } catch (e) { return {}; }
  }
  var qIndex = url.indexOf("?");
  var path = qIndex >= 0 ? url.slice(0, qIndex) : url;
  var query = qIndex >= 0 ? url.slice(qIndex + 1) : "";

  if (/\.m3u8$/i.test(path) && /(^|&)token=/.test(query)) {
    var store = load();
    // 以目录为键：master 在 /<date>/<uuid>/，子 playlist 在 .../720p/，分片同目录下
    var dir = path.replace(/[^/]*$/, "");
    store[dir] = query;
    // 同时存父目录，覆盖子 playlist/分片在子目录的情况
    var parent = dir.replace(/[^/]+\/$/, "");
    if (parent !== dir) store[parent] = query;
    // 只保留最近 20 条
    var keys = Object.keys(store);
    if (keys.length > 20) { for (var i = 0; i < keys.length - 20; i++) delete store[keys[i]]; }
    $persistentStore.write(JSON.stringify(store), KEY);
    $done({});
    return;
  }

  if (/\.(ts|m4s|mp4|aac)$/i.test(path) && !/(^|&)token=/.test(query)) {
    var store2 = load();
    var best = "", bestLen = -1;
    for (var dir2 in store2) {
      if (path.indexOf(dir2) === 0 && dir2.length > bestLen) { best = store2[dir2]; bestLen = dir2.length; }
    }
    if (best) {
      var newUrl = path + "?" + best + (query ? "&" + query : "");
      $done({ url: newUrl });
      return;
    }
  }
  $done({});
})();
