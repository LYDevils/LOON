// emos 保存Token / 查看账号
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
let arg = {};
try { arg = typeof $argument === "string" ? JSON.parse($argument) : ($argument || {}); } catch (e) { arg = $argument; }
if (arg === "list") {
  const list = parseStored();
  const msg = list.length ? list.map((t, i) => "账号" + (i + 1) + "：" + t).join("\n") : "本地没有已保存账号";
  console.log(msg);
  $notification.post("emos 已保存账号", "共 " + list.length + " 个", msg);
  $done({ title: "emos 已保存账号", content: msg });
} else {
  const cur = parseStored();
  let n = 0;
  String((arg && arg.tokens) || "").split(/[,;\n]/).forEach(t => {
    t = t.trim().replace(/^Bearer\s+/i, "");
    if (t.length >= 8 && cur.indexOf(t) < 0) { cur.push(t); n++; }
  });
  if (n) $persistentStore.write(cur.map((t, i) => "账号" + (i + 1) + "," + t).join("\n"), storeKey);
  const msg = n ? "新保存 " + n + " 个账号，本地共 " + cur.length + " 个" : "没有新账号保存（设置里没填 Token，或已保存过）";
  console.log(msg);
  $notification.post("emos 保存Token", msg, "");
  $done({ title: "emos 保存Token", content: msg });
}
