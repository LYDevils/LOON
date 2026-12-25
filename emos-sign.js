// emos 自动签到（自写版）：签到 / 抓密钥 / 保存查看账号 一体
const storeKey = "emos_tokens";
function parseStored() {
  const raw = $persistentStore.read(storeKey) || "";
  const out = [];
  raw.split(/\n|;/).forEach(line => {
    const parts = line.split(",");
    const t = (parts[parts.length - 1] || "").trim();
    if (t.length >= 8 && out.indexOf(t) < 0) out.push(t);
  });
  return out;
}
function saveToken(tok) {
  tok = (tok || "").trim().replace(/^Bearer\s+/i, "");
  if (!tok || tok.length < 8) return false;
  const cur = parseStored();
  if (cur.indexOf(tok) >= 0) return false;
  cur.push(tok);
  $persistentStore.write(cur.map((t, i) => "账号" + (i + 1) + "," + t).join("\n"), storeKey);
  return true;
}
// 抓密钥（request/response 触发）
if (typeof $request !== "undefined" && $request && $request.headers) {
  const h = $request.headers;
  const auth = h.Authorization || h.authorization || "";
  if (auth && saveToken(auth)) {
    $notification.post("emos 自动签到", "已抓取登录密钥", "新账号密钥已保存到本地");
  }
  $done({});
} else if (typeof $response !== "undefined" && $response && $response.body) {
  try {
    const j = JSON.parse($response.body);
    const tok = j.token || j.key || (j.data && (j.data.token || j.data.key));
    if (tok && saveToken(tok)) $notification.post("emos 自动签到", "密钥已同步", "重置后的新密钥已保存");
  } catch (e) {}
  $done({});
} else {
  let arg = {};
  try { arg = typeof $argument === "string" ? JSON.parse($argument) : ($argument || {}); } catch (e) { arg = {}; }
  if (arg === "list" || arg.mode === "list") {
    const list = parseStored();
    const msg = list.length ? list.map((t, i) => "账号" + (i + 1) + "：" + t.slice(0, 4) + "…" + t.slice(-3)).join("\n") : "本地没有已保存账号";
    $notification.post("emos 已保存账号", "共 " + list.length + " 个", msg);
    $done({ title: "emos 已保存账号", content: msg });
  } else if (arg === "save" || arg.mode === "save") {
    let n = 0;
    String((arg && arg.tokens) || "").split(/[,;\n]/).forEach(t => { if (saveToken(t)) n++; });
    const msg = n ? "新保存 " + n + " 个账号" : "没有新账号（可能已保存过）";
    $notification.post("emos 自动签到", msg, "");
    $done({ title: "emos 保存Token", content: msg });
  } else {
    if (arg.enabled === false || arg.enabled === "false") { $done({ title: "emos签到", content: "自动签到已关闭" }); }
    else {
      const now = new Date();
      let due = true;
      if (arg.time) {
        const m = String(arg.time).match(/(\d{1,2}):(\d{2})/);
        if (m) due = (now.getHours() * 60 + now.getMinutes()) >= (parseInt(m[1]) * 60 + parseInt(m[2]));
      }
      const today = now.getFullYear() + "-" + (now.getMonth() + 1) + "-" + now.getDate();
      const isCron = !!arg.time;
      if (!due) { $done({ title: "emos签到", content: "未到签到时间" }); }
      else if (isCron && $persistentStore.read("emos_signed_date") === today) { $done({}); }
      else {
        let tokens = [];
        if (arg.tokens) String(arg.tokens).split(/[,;\n]/).forEach(t => { t = t.trim(); if (t.length >= 8 && tokens.indexOf(t) < 0) tokens.push(t); });
        tokens.forEach(t => saveToken(t));
        if (!tokens.length) tokens = parseStored();
        const content = encodeURIComponent(arg.content || "早上好");
        const results = [];
        let pending = tokens.length, allOk = true;
        if (!pending) { $notification.post("emos签到", "本地没有token", "请在插件设置填 Token 或打开 emos.best 自动抓取"); $done({ title: "emos签到结果", content: "本地没有token" }); }
        tokens.forEach((tok, idx) => {
          const headers = { "Authorization": "Bearer " + tok, "Accept": "application/json" };
          $httpClient.get({ url: "https://emos.best/api/sign/check", headers }, (err, resp, data) => {
            let signed = false;
            try { signed = JSON.parse(data).is_sign; } catch (e) {}
            const finish = (msg, ok) => {
              if (!ok) allOk = false;
              results[idx] = "账号" + (idx + 1) + "：" + msg;
              if (--pending === 0) {
                if (allOk) $persistentStore.write(today, "emos_signed_date");
                const text = results.join("\n");
                console.log(text);
                $notification.post("emos签到", "", text);
                $done({ title: "emos签到结果", content: text });
              }
            };
            if (signed) finish("今日已签到", true);
            else $httpClient.put({ url: "https://emos.best/api/user/sign?content=" + content, headers }, (e2, r2, d2) => {
              try {
                const j = JSON.parse(d2);
                if (r2 && r2.status === 200) finish("第" + j.sign_index + "位 +" + j.earn_point + "萝卜 连签" + j.continuous_days + "天", true);
                else if (r2 && (r2.status === 429 || r2.status === 409)) finish("今日已签到", true);
                else finish("失败 " + (r2 ? r2.status : "") + " " + (j.message || String(d2).slice(0, 60)));
              } catch (e) { finish("失败 " + String(d2).slice(0, 60)); }
            });
          });
        });
      }
    }
  }
}
