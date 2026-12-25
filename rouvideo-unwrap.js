// 肉视频 PNG-HLS 解包 v1：rou.video 的播放列表和分片都是 PNG 图片，
// 真数据藏在 roUd chunk 里（首字节 0=原始 TS，1=zlib 压缩的 m3u8），
// AVPlayer 直接播会黑屏且无法快进。本脚本只拦截 rou.video：
// 1) /api/hls/<id>：自己抓上游 PNG 播放列表，解包成 m3u8 返回，
//    分片地址改写到 rou.video/api/hls-seg?u=<原分片地址>；
// 2) /api/hls-seg?u=...：抓分片 PNG，解包成 TS 返回。
// 这样 MITM 只需要 rou.video 一个域名，不用管轮换的 CDN 域名池。
(function () {
  var url = ($request && $request.url) || "";

  // ---- PNG roUd chunk 提取 ----
  function roudPayload(bytes) {
    if (!bytes || bytes.length < 8) return null;
    // PNG signature
    if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
    var i = 8;
    while (i + 8 <= bytes.length) {
      var len = (bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3];
      var type = String.fromCharCode(bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]);
      if (type === "roUd") return bytes.subarray(i + 8, i + 8 + len);
      if (type === "IEND") break;
      i += 12 + len;
    }
    return null;
  }
  function unwrap(bytes) {
    var p = roudPayload(bytes);
    if (!p || !p.length) return null;
    if (p[0] === 0) return p.subarray(1); // 原始 TS
    if (p[0] === 1) return inflateZlib(p.subarray(1)); // zlib
    return null;
  }

  // ---- 纯 JS inflate（zlib 格式：2 字节头 + deflate + adler32）----
  function inflateZlib(data) {
    // 跳过 zlib 头 2 字节；deflate 流自带结束标记，尾部 adler 不校验
    return inflate(data.subarray(2));
  }
  function inflate(data) {
    var pos = 0, bitBuf = 0, bitCnt = 0;
    function bits(n) {
      while (bitCnt < n) {
        bitBuf |= (pos < data.length ? data[pos++] : 0) << bitCnt;
        bitCnt += 8;
      }
      var v = bitBuf & ((1 << n) - 1);
      bitBuf >>= n; bitCnt -= n;
      return v;
    }
    function buildHuffman(lengths) {
      var maxBits = 0, i;
      for (i = 0; i < lengths.length; i++) if (lengths[i] > maxBits) maxBits = lengths[i];
      var blCount = new Array(maxBits + 1).fill(0);
      for (i = 0; i < lengths.length; i++) if (lengths[i]) blCount[lengths[i]]++;
      var code = 0, nextCode = new Array(maxBits + 1).fill(0);
      for (i = 1; i <= maxBits; i++) {
        code = (code + blCount[i - 1]) << 1;
        nextCode[i] = code;
      }
      var table = {}; // "len:code" -> symbol
      for (i = 0; i < lengths.length; i++) {
        if (lengths[i]) table[lengths[i] + ":" + (nextCode[lengths[i]]++)] = i;
      }
      return { table: table, maxBits: maxBits };
    }
    function decode(huff) {
      var code = 0;
      for (var len = 1; len <= huff.maxBits; len++) {
        code = (code << 1) | bits(1);
        var sym = huff.table[len + ":" + code];
        if (sym !== undefined) return sym;
      }
      throw new Error("bad huffman code");
    }
    var LEN_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
    var LEN_EXT  = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
    var DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
    var DIST_EXT  = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
    var out = [];
    var finalBlock = 0;
    while (!finalBlock) {
      finalBlock = bits(1);
      var type = bits(2);
      if (type === 0) {
        // stored：对齐字节边界
        bitBuf = 0; bitCnt = 0;
        var slen = data[pos] | (data[pos + 1] << 8);
        pos += 4;
        for (var s = 0; s < slen; s++) out.push(data[pos++]);
        continue;
      }
      var litHuff, distHuff;
      if (type === 1) {
        var litLen = [], distLen = [], i;
        for (i = 0; i < 288; i++) litLen.push(i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8);
        for (i = 0; i < 32; i++) distLen.push(5);
        litHuff = buildHuffman(litLen);
        distHuff = buildHuffman(distLen);
      } else if (type === 2) {
        var hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
        var order = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
        var codeLen = new Array(19).fill(0);
        for (var c = 0; c < hclen; c++) codeLen[order[c]] = bits(3);
        var codeHuff = buildHuffman(codeLen);
        var lengths = [];
        while (lengths.length < hlit + hdist) {
          var sym = decode(codeHuff);
          if (sym < 16) lengths.push(sym);
          else if (sym === 16) {
            var prev = lengths[lengths.length - 1], rep = 3 + bits(2);
            while (rep--) lengths.push(prev);
          } else if (sym === 17) {
            var rep17 = 3 + bits(3);
            while (rep17--) lengths.push(0);
          } else {
            var rep18 = 11 + bits(7);
            while (rep18--) lengths.push(0);
          }
        }
        litHuff = buildHuffman(lengths.slice(0, hlit));
        distHuff = buildHuffman(lengths.slice(hlit, hlit + hdist));
      } else {
        throw new Error("bad deflate block type");
      }
      while (true) {
        var lit = decode(litHuff);
        if (lit < 256) { out.push(lit); continue; }
        if (lit === 256) break;
        var li = lit - 257;
        var length = LEN_BASE[li] + bits(LEN_EXT[li]);
        var distSym = decode(distHuff);
        var dist = DIST_BASE[distSym] + bits(DIST_EXT[distSym]);
        var start = out.length - dist;
        for (var k = 0; k < length; k++) out.push(out[start + k]);
      }
    }
    return new Uint8Array(out);
  }

  function utf8Decode(bytes) {
    var s = "", i = 0;
    while (i < bytes.length) {
      var b = bytes[i++];
      if (b < 0x80) s += String.fromCharCode(b);
      else if (b >= 0xc0 && b < 0xe0) s += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i++] & 0x3f));
      else if (b >= 0xe0 && b < 0xf0) s += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f));
      else {
        var cp = ((b & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
        cp -= 0x10000;
        s += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      }
    }
    return s;
  }

  var UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  function fetchBinary(target, cb) {
    $httpClient.get({
      url: target,
      headers: { "User-Agent": UA, "Referer": "https://rou.video/" },
      "binary-mode": true,
      "auto-redirect": true,
      timeout: 20000
    }, function (error, response, data) {
      if (error || !data) { cb(null); return; }
      cb(data instanceof Uint8Array ? data : new Uint8Array(data));
    });
  }
  function reply(status, contentType, body) {
    $done({ response: { status: status, headers: { "Content-Type": contentType }, body: body } });
  }

  // ---- 分片：/api/hls-seg?u=<编码后的 CDN 分片地址> ----
  var segMatch = url.match(/^https:\/\/rou\.video\/api\/hls-seg\?u=([^&]+)/);
  if (segMatch) {
    var segUrl = "";
    try { segUrl = decodeURIComponent(segMatch[1]); } catch (e) {}
    if (!/^https:\/\/(v[1-4]\.)?[a-z]{4}\d{2}\.xyz\//.test(segUrl)) { $done({}); return; }
    fetchBinary(segUrl, function (bytes) {
      var ts = null;
      try { ts = bytes && unwrap(bytes); } catch (e) {}
      if (!ts || !ts.length || ts[0] !== 0x47) { reply(502, "text/plain", "unwrap failed"); return; }
      reply(200, "video/mp2t", ts);
    });
    return;
  }

  // ---- 播放列表：/api/hls/<id> ----
  if (/^https:\/\/rou\.video\/api\/hls\/[a-z0-9]+/.test(url)) {
    if (url.indexOf("__unwrap=1") >= 0) { $done({}); return; } // 自己抓上游时放行，防递归
    var sep = url.indexOf("?") >= 0 ? "&" : "?";
    fetchBinary(url + sep + "__unwrap=1", function (bytes) {
      var raw = null;
      try { raw = bytes && unwrap(bytes); } catch (e) {}
      if (!raw) { reply(502, "text/plain", "unwrap failed"); return; }
      var text = utf8Decode(raw);
      if (text.indexOf("#EXTM3U") !== 0) { reply(502, "text/plain", "not a playlist"); return; }
      // 分片改写回 rou.video，由本脚本逐片解包
      text = text.replace(/^https:\/\/\S+$/gm, function (line) {
        return "https://rou.video/api/hls-seg?u=" + encodeURIComponent(line.trim());
      });
      reply(200, "application/vnd.apple.mpegurl", text);
    });
    return;
  }

  $done({});
})();
