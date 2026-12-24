// JavRate 分片补签名（轻量版）：只存最近一条签名，避免 JSON 解析开销。
// playlist 带 token 时存 "目录前缀\nquery"；分片无 token 时直接拼上。
(function () {
  var url = ($request && $request.url) || "";
  var q = url.indexOf("?");
  var path = q >= 0 ? url.slice(0, q) : url;
  var query = q >= 0 ? url.slice(q + 1) : "";

  if (query.indexOf("token=") >= 0) {
    if (path.slice(-5) === ".m3u8") {
      var dir = path.slice(0, path.lastIndexOf("/") + 1);
      // 去掉画质子目录，得到视频根目录前缀，分片路径都以它开头
      var trimmed = dir.replace(/\/(720p|1080p|480p|360p)\/$/, "/");
      $persistentStore.write(trimmed + "\n" + query, "javrate_token");
    }
    $done({});
    return;
  }

  var saved = $persistentStore.read("javrate_token") || "";
  var nl = saved.indexOf("\n");
  if (nl > 0 && path.indexOf(saved.slice(0, nl)) === 0) {
    $done({ url: path + "?" + saved.slice(nl + 1) + (query ? "&" + query : "") });
    return;
  }
  $done({});
})();
