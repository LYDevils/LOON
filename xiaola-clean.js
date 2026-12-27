// 小拉出行去开屏：递归清理网关/配置下发里的开屏与弹窗广告字段
// 只清明确的开屏/弹窗类键，不动打车业务字段；日志只记键路径不记值
(function () {
  var body = $response.body;
  if (!body) return $done({});
  var obj;
  try { obj = JSON.parse(body); } catch (e) { return $done({}); }

  var AD_KEY = /(splash|openscreen|open_screen|launchad|launch_ad|startupad|start_up_ad|bootad|boot_ad|adsplash|ad_splash|screenad|screen_ad|popupad|popup_ad|interstitial|welcomead|welcome_ad|开屏)/i;
  var SWITCH_KEY = /(show|enable|display|visible|open|switch|status)/i;
  var cleaned = [];

  function clean(node, path) {
    if (Array.isArray(node)) {
      var kept = [];
      for (var i = 0; i < node.length; i++) {
        var item = node[i];
        var tag = "";
        if (item && typeof item === "object") {
          tag = String(item.type || item.name || item.key || item.code || item.position || item.scene || "");
        }
        if (tag && AD_KEY.test(tag)) { cleaned.push(path + "[" + i + "]:" + tag); continue; }
        kept.push(clean(item, path + "[" + i + "]"));
      }
      return kept;
    }
    if (node && typeof node === "object") {
      var out = {};
      for (var k in node) {
        if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
        var v = node[k];
        if (AD_KEY.test(k)) {
          cleaned.push(path + "." + k);
          if (Array.isArray(v)) out[k] = [];
          else if (typeof v === "boolean") out[k] = false;
          else if (typeof v === "number") out[k] = 0;
          else if (typeof v === "string") out[k] = "";
          else out[k] = null;
          continue;
        }
        out[k] = clean(v, path + "." + k);
      }
      return out;
    }
    return node;
  }

  var result = clean(obj, "$");
  if (cleaned.length) {
    console.log("[xiaola-clean] cleaned " + cleaned.length + " splash fields: " + cleaned.slice(0, 30).join(", "));
    return $done({ body: JSON.stringify(result) });
  }
  console.log("[xiaola-clean] no splash fields in " + $request.url.split("?")[0]);
  return $done({});
})();
