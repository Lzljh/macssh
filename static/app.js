const $ = (id) => document.getElementById(id);

const SESSIONS_KEY = "macssh_sessions_v3";
const WALL_KEY = "macssh_wall";
const DLDIR_KEY = "macssh_dl_dir";
function b64ToUtf8(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function toast(text, ms = 2600) {
  const t = $("toast");
  t.textContent = text;
  t.classList.remove("hidden");
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add("hidden"), ms);
}

async function fetchJSON(url, opts) {
  const resp = await fetch(url, opts);
  let data = {};
  try { data = await resp.json(); } catch {}
  if (!resp.ok || data.error) throw new Error(data.error || ("HTTP " + resp.status));
  return data;
}

function postJSON(url, body) {
  return fetchJSON(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
}

function setWall(idx, save) {
  document.body.style.setProperty("--wall-img", `url("${WALLPAPERS[idx % 3]}")`);
  document.querySelectorAll(".wall-dots button").forEach((b, i) => {
    b.classList.toggle("on", i === idx % 3);
  });
  if (save) localStorage.setItem(WALL_KEY, String(idx % 3));
}
document.querySelectorAll(".wall-dots button").forEach((b) => {
  b.addEventListener("click", () => setWall(parseInt(b.dataset.wall, 10), true));
});

function askConfirm(msg) {
  return new Promise((resolve) => {
    $("miniMsg").textContent = msg;
    $("miniInput").classList.add("hidden");
    $("miniMask").classList.remove("hidden");
    const done = (v) => {
      $("miniMask").classList.add("hidden");
      $("miniOkBtn").onclick = null;
      resolve(v);
    };
    $("miniOkBtn").onclick = () => done(true);
    $("miniCancel").onclick = () => done(false);
    $("miniModal").onsubmit = (ev) => { ev.preventDefault(); done(true); };
  });
}

function askText(msg, value) {
  return new Promise((resolve) => {
    $("miniMsg").textContent = msg;
    $("miniInput").value = value || "";
    $("miniInput").classList.remove("hidden");
    $("miniMask").classList.remove("hidden");
    $("miniInput").focus();
    $("miniInput").select();
    const done = (v) => {
      $("miniMask").classList.add("hidden");
      $("miniOkBtn").onclick = null;
      resolve(v);
    };
    $("miniOkBtn").onclick = () => done($("miniInput").value.trim());
    $("miniCancel").onclick = () => done(null);
    $("miniModal").onsubmit = (ev) => { ev.preventDefault(); done($("miniInput").value.trim()); };
  });
}

function loadSessions() {
  try { sessions = JSON.parse(localStorage.getItem(SESSIONS_KEY)) || []; }
  catch { sessions = []; }
}
function saveSessions() {
  localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions));
}

function protoBadge(s) {
  if (s.protocol === "serial") return "SER";
  if (s.protocol === "vnc") return "VNC";
  if (s.protocol === "rdp") return "RDP";
  return "";
}

function protoDefaultPort(p) {
  return p === "vnc" ? 5900 : p === "rdp" ? 3389 : 22;
}

function defaultNameFor(cfg) {
  const p = cfg.protocol || "ssh";
  if (p === "serial") return cfg.port.replace(/^\/dev\//, "");
  if (p === "vnc") return `VNC ${cfg.host}`;
  if (p === "rdp") return `RDP ${cfg.host.replace(/^[^@]*@/, "")}`;
  return `${cfg.username}@${cfg.host}`;
}

function upsertHistory(cfg) {
  const proto = cfg.protocol || "ssh";
  let item = sessions.find((s) => {
    if ((s.protocol || "ssh") !== proto) return false;
    if (proto === "serial") return s.port === cfg.port && s.baud === cfg.baud;
    if (s.host !== cfg.host) return false;
    if ((parseInt(s.port, 10) || protoDefaultPort(proto)) !== (cfg.port || protoDefaultPort(proto))) return false;
    if (proto === "ssh") return s.username === cfg.username;
    return true;
  });
  if (!item) {
    item = { id: "s_" + Date.now() + "_" + Math.floor(Math.random() * 1e5), name: "" };
    sessions.push(item);
  }
  item.lastUsed = Date.now();
  if (!item.name) item.name = defaultNameFor(cfg);
  if (proto === "ssh") {
    Object.assign(item, {
      host: cfg.host, port: cfg.port, username: cfg.username,
      authMethod: cfg.authMethod || "agent",
      password: cfg.password || "",
      keyPath: cfg.keyPath || "",
      passphrase: cfg.passphrase || ""
    });
  } else if (proto === "serial") {
    Object.assign(item, {
      port: cfg.port, baud: cfg.baud, dataBits: cfg.dataBits,
      parity: cfg.parity, stopBits: cfg.stopBits
    });
  } else if (proto === "vnc") {
    Object.assign(item, { host: cfg.host, port: cfg.port || 5900, password: cfg.password || "" });
  } else if (proto === "rdp") {
    Object.assign(item, { host: cfg.host, port: cfg.port || 3389 });
  }
  saveSessions();
  renderSessions();
}

function renderSessions() {
  const list = $("sessionList");
  list.innerHTML = "";
  const kw = $("searchBox").value.trim().toLowerCase();
  const ordered = [...sessions].sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0));
  const shown = ordered.filter((s) =>
    !kw || s.name.toLowerCase().includes(kw) ||
    (s.host || "").toLowerCase().includes(kw) ||
    (s.username || "").toLowerCase().includes(kw)
  );
  for (const s of shown) {
    const li = document.createElement("li");
    li.className = "sess-item" + (s.id === selectedSessionId ? " selected" : "");
    li.dataset.id = s.id;
    if (s.protocol && s.protocol !== "ssh") {
      const badge = document.createElement("span");
      badge.className = "s-proto";
      badge.textContent = protoBadge(s);
      li.appendChild(badge);
    }
    const name = document.createElement("div");
    name.className = "s-name";
    name.textContent = s.name || (s.protocol === "serial" ? s.port : `${s.username}@${s.host}`);
    const host = document.createElement("div");
    host.className = "s-host";
    if (s.protocol === "serial") {
      host.textContent = `${s.port} @ ${s.baud}bps`;
    } else if (s.protocol === "vnc") {
      host.textContent = `VNC ${s.host}:${s.port || 5900}`;
    } else if (s.protocol === "rdp") {
      host.textContent = `RDP ${s.host}:${s.port || 3389}`;
    } else {
      host.textContent = `${s.username}@${s.host}:${s.port}`;
    }
    li.append(name, host);

    li.addEventListener("click", () => {
      selectedSessionId = s.id;
      renderSessions();
    });
    li.addEventListener("dblclick", () => openSession(s));
    li.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      selectedSessionId = s.id;
      renderSessions();
      showCtxMenu(ev.clientX, ev.clientY, [
        { label: "连接", fn: () => openSession(s) },
        { label: "在分屏中打开", fn: () => { setSplit(true); openSession(s); } },
        { label: "属性", fn: () => openDialog(s) },
        { label: "删除", fn: () => deleteSession(s.id), danger: true },
      ]);
    });
    list.appendChild(li);
  }
}

function deleteSession(id) {
  sessions = sessions.filter((s) => s.id !== id);
  if (selectedSessionId === id) selectedSessionId = null;
  saveSessions();
  renderSessions();
}

function showCtxMenu(x, y, items) {
  const m = $("ctxMenu");
  m.innerHTML = "";
  for (const it of items) {
    const d = document.createElement("div");
    if (it.danger) d.className = "danger";
    d.textContent = it.label;
    d.addEventListener("click", () => { hideCtxMenu(); it.fn(); });
    m.appendChild(d);
  }
  m.classList.remove("hidden");
  const mw = m.offsetWidth, mh = m.offsetHeight;
  m.style.left = Math.min(x, window.innerWidth - mw - 8) + "px";
  m.style.top = Math.min(y, window.innerHeight - mh - 8) + "px";
}
function hideCtxMenu() { $("ctxMenu").classList.add("hidden"); }
document.addEventListener("mousedown", (ev) => {
  if (!$("ctxMenu").contains(ev.target)) hideCtxMenu();
});

async function scanSerialPorts() {
  try {
    const data = await fetchJSON("/api/serial/ports");
    const sel = $("f_serialPort");
    sel.innerHTML = "";
    if (!data.ports.length) {
      sel.innerHTML = '<option value="">未检测到串口设备</option>';
      return;
    }
    for (const p of data.ports) {
      const opt = document.createElement("option");
      opt.value = p;
      opt.textContent = p.replace(/^\/dev\//, "");
      sel.appendChild(opt);
    }
  } catch (e) {
    toast("枚举串口失败: " + e.message);
  }
}

function syncProtocolFields() {
  const p = $("f_protocol").value;
  $("sshFields").classList.toggle("hidden", !(p === "ssh"));
  $("serialFields").classList.toggle("hidden", p !== "serial");
  $("vncFields").classList.toggle("hidden", p !== "vnc");
  $("rdpFields").classList.toggle("hidden", p !== "rdp");
  if (p === "serial" && !$("f_serialPort").dataset.loaded) scanSerialPorts().then(() => {
    $("f_serialPort").dataset.loaded = "1";
  });
}
$("f_protocol").addEventListener("change", syncProtocolFields);

$("btnScanPorts").addEventListener("click", scanSerialPorts);

function syncAuthFields() {
  const m = $("f_authMethod").value;
  $("fldPassword").classList.toggle("hidden", m !== "password");
  $("fldKey").classList.toggle("hidden", m !== "key");
  $("fldPassphrase").classList.toggle("hidden", m !== "key");
  $("fldRemember").classList.toggle("hidden", m !== "password" && m !== "key");
}
$("f_authMethod").addEventListener("change", syncAuthFields);

function openDialog(session) {
  editingSessionId = session ? session.id : null;
  $("dlgTitle").textContent = session ? "会话属性" : "新建会话";
  $("dlgError").classList.add("hidden");
  $("f_protocol").value = session?.protocol || "ssh";
  $("f_name").value = session?.name || "";
  $("f_host").value = session?.host || "";
  $("f_port").value = session?.port ?? 22;
  $("f_username").value = session?.username || "";
  $("f_vncHost").value = session?.host || "";
  $("f_vncPort").value = session?.port ?? 5900;
  $("f_vncPassword").value = session?.password || "";
  const rdpParts = (session?.host || "").split("@");
  if (rdpParts.length > 1) {
    $("f_rdpUsername").value = rdpParts[0];
    $("f_rdpHost").value = rdpParts.slice(1).join("@");
  } else {
    $("f_rdpUsername").value = session?.username || "";
    $("f_rdpHost").value = session?.host || "";
  }
  $("f_rdpPort").value = session?.port ?? 3389;
  $("f_authMethod").value = session?.authMethod || "password";
  $("f_password").value = session?.password || "";
  $("f_keyPath").value = session?.keyPath || "";
  $("f_passphrase").value = session?.passphrase || "";
  $("f_remember").checked = true;
  $("f_serialPort").dataset.loaded = "";
  if (session?.protocol === "serial") {
    setTimeout(() => {
      scanSerialPorts().then(() => {
        $("f_serialPort").dataset.loaded = "1";
        if (session.port) $("f_serialPort").value = session.port;
      });
    }, 0);
    $("f_baud").value = String(session?.baud || 115200);
    $("f_dataBits").value = String(session?.dataBits || 8);
    $("f_parity").value = session?.parity || "N";
    $("f_stopBits").value = String(session?.stopBits || 1);
  }
  syncProtocolFields();
  syncAuthFields();
  $("dialogMask").classList.remove("hidden");
}

function closeDialog() {
  $("dialogMask").classList.add("hidden");
  editingSessionId = null;
}

$("btnDlgCancel").addEventListener("click", closeDialog);
$("dialogMask").addEventListener("mousedown", (ev) => {
  if (ev.target === $("dialogMask")) closeDialog();
});

function dlgError(msg) {
  const e = $("dlgError");
  e.textContent = msg;
  e.classList.remove("hidden");
}

$("sessionDialog").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const protocol = $("f_protocol").value;
  const base = {
    id: editingSessionId || ("s_" + Date.now() + "_" + Math.floor(Math.random() * 1e5)),
    name: $("f_name").value.trim(),
    protocol
  };

  if (protocol === "serial") {
    base.port = $("f_serialPort").value;
    base.baud = parseInt($("f_baud").value, 10) || 9600;
    base.dataBits = parseInt($("f_dataBits").value, 10) || 8;
    base.parity = $("f_parity").value;
    base.stopBits = $("f_stopBits").value;
    if (!base.port) return dlgError("请选择串口设备（没有设备请先插入 USB 转串口并刷新）");
  } else if (protocol === "vnc") {
    Object.assign(base, {
      host: $("f_vncHost").value.trim(),
      port: parseInt($("f_vncPort").value, 10) || 5900,
      password: $("f_vncPassword").value
    });
    if (!base.host) return dlgError("请填写 VNC 主机地址");
  } else if (protocol === "rdp") {
    Object.assign(base, {
      host: $("f_rdpHost").value.trim(),
      port: parseInt($("f_rdpPort").value, 10) || 3389,
      username: $("f_rdpUsername").value.trim()
    });
    if (!base.host) return dlgError("请填写 RDP 主机地址");
    if (base.username) base.host = base.username + "@" + base.host.replace(/^[^@]*@/, "");
  } else {
    Object.assign(base, {
      host: $("f_host").value.trim(),
      port: parseInt($("f_port").value, 10) || 22,
      username: $("f_username").value.trim(),
      authMethod: $("f_authMethod").value,
      keyPath: "",
      passphrase: "",
      password: ""
    });
    if (!base.host) return dlgError("请填写主机地址");
    if (!base.username) return dlgError("请填写用户名");

    const remember = $("f_remember").checked;
    if (base.authMethod === "password") {
      const pw = $("f_password").value;
      if (!pw) return dlgError("请填写密码");
      if (remember) base.password = pw; else base._ephemeralPassword = pw;
    } else if (base.authMethod === "key") {
      base.keyPath = $("f_keyPath").value.trim();
      if (!base.keyPath) return dlgError("请填写私钥路径");
      const pp = $("f_passphrase").value;
      if (remember) base.passphrase = pp; else base._ephemeralPassphrase = pp;
    }
  }

  if (editingSessionId) {
    const i = sessions.findIndex((s) => s.id === editingSessionId);
    if (i >= 0) sessions[i] = base;
  } else {
    sessions.push(base);
    selectedSessionId = base.id;
  }
  saveSessions();
  renderSessions();
  closeDialog();
  if (!editingSessionId) openSession(base);
});

function effectiveSecret(s) {
  return Object.assign({}, s, {
    password: s.password || s._ephemeralPassword || "",
    passphrase: s.passphrase || s._ephemeralPassphrase || ""
  });
}

function openSession(s) {
  if (s.protocol === "rdp") return launchRDP(effectiveSecret(s));
  const cfg = effectiveSecret(s);
  createTab(cfg);
}

async function launchRDP(cfg) {
  setStatus("wait", `正在拉起 RDP ${cfg.host}...`);
  try {
    const r = await postJSON("/api/rdp/launch", { host: cfg.host });
    toast(`已通过「${r.name}」打开远程桌面`);
    setStatus("off", "未连接");
    upsertHistory(cfg);
  } catch (e) {
    setStatus("off", "未连接");
    toast(e.message, 6000);
  }
}

function setStatus(state, text) {
  const dot = $("statusDot");
  dot.className = "dot " + (state === "on" ? "on" : state === "wait" ? "wait" : "off");
  $("statusText").textContent = text;
}

function buildPaneHead(tab) {
  const head = document.createElement("div");
  head.className = "pane-head";
  const title = document.createElement("span");
  title.className = "ph-title";
  title.textContent = tab.cfg.name || (tab.cfg.protocol === "serial"
    ? tab.cfg.port.replace(/^\/dev\//, "")
    : tab.cfg.protocol === "vnc" ? `VNC ${tab.cfg.host}`
    : tab.cfg.protocol === "rdp" ? `RDP ${tab.cfg.host}`
    : `${tab.cfg.username}@${tab.cfg.host}`);
  const btnZoom = document.createElement("button");
  btnZoom.className = "ph-zoom";
  btnZoom.textContent = "▢";
  btnZoom.title = "放大/还原此块";
  const btnClose = document.createElement("button");
  btnClose.className = "ph-close";
  btnClose.textContent = "×";
  btnClose.title = "关闭";
  head.append(title, btnZoom, btnClose);
  head.addEventListener("dblclick", () => toggleZoom(tab.id));
  btnZoom.addEventListener("click", (ev) => { ev.stopPropagation(); toggleZoom(tab.id); });
  btnClose.addEventListener("click", (ev) => { ev.stopPropagation(); closeTab(tab.id); });
  return head;
}

function updateStatusForActiveTab() {
  const t = tabs.get(activeTabId);
  if (!t) return setStatus("off", "未连接");
  let label;
  if (t.kind === "k8s") {
    label = `K8s 集群面板 ${t.cfg.host}`;
  } else if (t.cfg.protocol === "serial") {
    label = `${t.cfg.port} @ ${t.cfg.baud}bps`;
  } else if (t.cfg.protocol === "vnc" || t.cfg.protocol === "rdp") {
    label = `${t.cfg.protocol.toUpperCase()} ${t.cfg.host}:${t.cfg.port || (t.cfg.protocol === "vnc" ? 5900 : 3389)}`;
  } else {
    label = `${t.cfg.username}@${t.cfg.host}:${t.cfg.port}`;
  }
  if (t.state === "connected") return setStatus("on", `已连接 ${label}`);
  if (t.state === "connecting") return setStatus("wait", `正在连接 ${label}...`);
  return setStatus("off", `已断开 ${label}`);
}

function createVncTab(cfg) {
  const id = nextTabId++;
  const pane = document.createElement("div");
  pane.className = "pane vnc-pane";
  pane.addEventListener("mousedown", () => activateTab(id));

  const screen = document.createElement("div");
  screen.className = "vnc-screen";
  const msg = document.createElement("div");
  msg.className = "vnc-msg";
  msg.textContent = `正在连接 ${cfg.host}:${cfg.port} ...`;
  screen.appendChild(msg);

  const bar = document.createElement("div");
  bar.className = "vnc-bar";
  const btnCAD = document.createElement("button");
  btnCAD.textContent = "Ctrl+Alt+Del";
  btnCAD.title = "发送 Ctrl+Alt+Del";
  const btnFull = document.createElement("button");
  btnFull.textContent = "全屏";
  bar.append(btnCAD, btnFull);
  $("panes").appendChild(pane);

  const title = cfg.name || `VNC ${cfg.host}`;
  const el = document.createElement("div");
  el.className = "tab";
  el.dataset.id = id;
  const titleSpan = document.createElement("span");
  titleSpan.className = "t-title";
  titleSpan.textContent = title;
  const closeSpan = document.createElement("span");
  closeSpan.className = "t-close";
  closeSpan.textContent = "×";
  el.append(titleSpan, closeSpan);
  $("tabs").appendChild(el);

  const tab = { id, cfg, pane, el, kind: "vnc", rfb: null, ws: null, state: "connecting", screen, msg };
  tab.head = buildPaneHead(tab);
  pane.prepend(tab.head);
  tabs.set(id, tab);

  el.addEventListener("click", () => activateTab(id));
  el.addEventListener("auxclick", (ev) => { if (ev.button === 1) closeTab(id); });
  closeSpan.addEventListener("click", (ev) => { ev.stopPropagation(); closeTab(id); });

  btnCAD.addEventListener("click", () => {
    try { tab.rfb && tab.rfb.sendCtrlAltDel(); } catch {}
  });
  btnFull.addEventListener("click", () => {
    try { if (tab.rfb) tab.rfb.scaleViewport = !tab.rfb.scaleViewport; } catch {}
  });

  activateTab(id);
  connectVNC(tab);
  if (splitMode) { updateCols(); refitAll(); }
  syncWelcome();
  return tab;
}

async function connectVNC(tab) {
  if (!window.RFB) {
    tab.msg.textContent = "noVNC 组件加载失败，请重启应用";
    setTabState(tab, "closed");
    return;
  }
  try {
    await postJSON("/api/vnc/check", { host: tab.cfg.host, port: String(tab.cfg.port || 5900) });
  } catch (e) {
    tab.msg.textContent = "连接失败: " + e.message;
    setTabState(tab, "closed");
    toast(e.message);
    return;
  }
  const proto = location.protocol === "https:" ? "wss://" : "ws://";
  const url = proto + location.host + "/ws/vnc?host=" + encodeURIComponent(tab.cfg.host) +
    "&port=" + encodeURIComponent(String(tab.cfg.port || 5900));
  let rfb;
  try {
    rfb = new window.RFB(tab.screen, url, {
      credentials: tab.cfg.password ? { password: tab.cfg.password } : {},
      scaleViewport: true,
      resizeSession: false,
      shared: true
    });
  } catch (e) {
    tab.msg.textContent = "启动 VNC 客户端失败: " + e.message;
    setTabState(tab, "closed");
    return;
  }
  tab.rfb = rfb;
  rfb.addEventListener("connect", () => {
    tab.msg.classList.add("hidden");
    setTabState(tab, "connected");
    upsertHistory(tab.cfg);
  });
  rfb.addEventListener("disconnect", () => {
    if (tab.state !== "closed") {
      tab.msg.textContent = "VNC 连接已断开";
      tab.msg.classList.remove("hidden");
      setTabState(tab, "closed");
    }
  });
  rfb.addEventListener("credentialsrequired", () => {
    toast("VNC 服务器要求密码，请在会话属性中填写后重连");
  });
  rfb.addEventListener("securityfailure", (ev) => {
    tab.msg.textContent = "认证失败: " + (ev.detail && ev.detail.reason ? ev.detail.reason : "未知原因");
    tab.msg.classList.remove("hidden");
  });
}

function syncWelcome() {
  $("noTabs").classList.toggle("hidden", tabs.size > 0);
}

function fmtBytes(n) {
  if (!n && n !== 0) return "--";
  const u = ["B", "K", "M", "G", "T"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(i ? 1 : 0) + u[i];
}

function buildMonStrip() {
  const el = document.createElement("div");
  el.className = "mon-strip";
  el.innerHTML =
    '<div class="mon-cell"><span class="ml">CPU</span><div class="mbar"><i></i></div><b class="mv">--</b></div>' +
    '<div class="mon-cell"><span class="ml">MEM</span><div class="mbar"><i></i></div><b class="mv">--</b></div>' +
    '<div class="mon-cell"><span class="ml">DISK</span><div class="mbar"><i></i></div><b class="mv">--</b></div>' +
    '<span class="mon-load"></span>';
  return el;
}

function setMonCell(strip, idx, pct, text) {
  const cell = strip.children[idx];
  const bar = cell.querySelector(".mbar i");
  bar.style.width = Math.max(2, Math.min(100, pct)) + "%";
  bar.className = pct >= 85 ? "crit" : pct >= 60 ? "warn" : "";
  cell.querySelector(".mv").textContent = text;
}

function updateMon(tab, d) {
  const s = tab.mon.el;
  s.classList.remove("hidden");
  setMonCell(s, 0, d.cpu || 0, (d.cpu || 0) + "%");
  if (d.memTotal) {
    const p = Math.round(100 * (d.memUsed || 0) / d.memTotal);
    setMonCell(s, 1, p, `${p}% (${fmtBytes(d.memUsed)}/${fmtBytes(d.memTotal)})`);
  }
  if (d.diskTotal) {
    const p = Math.round(100 * (d.diskUsed || 0) / d.diskTotal);
    setMonCell(s, 2, p, `${p}% (${fmtBytes(d.diskUsed)}/${fmtBytes(d.diskTotal)})`);
  }
  if (d.load) s.querySelector(".mon-load").textContent = `负载 ${d.load.map((x) => x.toFixed(2)).join(" ")}`;
}

function stopMon(tab) {
  if (tab.monTimer) { clearInterval(tab.monTimer); tab.monTimer = null; }
}

async function pollStats(tab) {
  if (!tab.sid || tab.state !== "connected") return;
  if (tab.id !== activeTabId && !splitMode) return;
  try {
    const d = await fetchJSON("/api/stats?sid=" + encodeURIComponent(tab.sid));
    updateMon(tab, d);
  } catch {}
}

function startMon(tab) {
  stopMon(tab);
  pollStats(tab);
  tab.monTimer = setInterval(() => {
    if (tab.id === activeTabId || splitMode) pollStats(tab);
  }, 4000);
}

function createTab(cfg) {
  if (cfg.protocol === "vnc") return createVncTab(cfg);
  const id = nextTabId++;
  const pane = document.createElement("div");
  pane.className = "pane";

  const mon = buildMonStrip();
  const termBox = document.createElement("div");
  termBox.className = "term-box";
  termBox.addEventListener("mousedown", () => setTimeout(() => term.focus(), 0));
  $("panes").appendChild(pane);

  const term = new Terminal({
    fontFamily: '"SF Mono", Menlo, Monaco, monospace',
    fontSize: curFontSize,
    cursorBlink: true,
    scrollback: 20000,
    allowTransparency: true,
    theme: {
      background: "#101418e0",
      foreground: "#d8dee9",
      cursor: "#5fb3f0",
      cursorAccent: "#101418",
      selectionBackground: "#3a506b",
      black: "#1c2026", red: "#e06c75", green: "#98c379", yellow: "#e5c07b",
      blue: "#61afef", magenta: "#c678dd", cyan: "#56b6c2", white: "#abb2bf",
      brightBlack: "#5c6370", brightWhite: "#ffffff"
    }
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  pane.append(termBox);
  term.open(termBox);
  fit.fit();

  const title = cfg.name || (cfg.protocol === "serial"
    ? cfg.port.replace(/^\/dev\//, "")
    : `${cfg.username}@${cfg.host}`);

  const el = document.createElement("div");
  el.className = "tab";
  el.dataset.id = id;
  const titleSpan = document.createElement("span");
  titleSpan.className = "t-title";
  titleSpan.textContent = title;
  const closeSpan = document.createElement("span");
  closeSpan.className = "t-close";
  closeSpan.textContent = "×";
  el.append(titleSpan, closeSpan);
  $("tabs").appendChild(el);

  const tab = { id, cfg, pane, term, fit, el, kind: "term", ws: null, state: "connecting", sid: null, mon: { el: mon } };
  tab.head = buildPaneHead(tab);
  pane.prepend(tab.head);
  tabs.set(id, tab);

  el.addEventListener("click", () => activateTab(id));
  el.addEventListener("auxclick", (ev) => { if (ev.button === 1) closeTab(id); });
  closeSpan.addEventListener("click", (ev) => { ev.stopPropagation(); closeTab(id); });
  pane.addEventListener("mousedown", () => activateTab(id));

  term.onData((d) => sendRaw(tab, { type: "input", data: d }));
  term.onResize(({ cols, rows }) => sendRaw(tab, { type: "resize", cols, rows }));

  activateTab(id);
  if (splitMode) { updateCols(); refitAll(); }
  connectWS(tab);
  syncWelcome();
  return tab;
}

function sendRaw(tab, obj) {
  if (tab.ws && tab.ws.readyState === WebSocket.OPEN) tab.ws.send(JSON.stringify(obj));
}

function setTabState(tab, state) {
  tab.state = state;
  tab.el.classList.toggle("offline", state === "closed");
  if (tab.id === activeTabId) updateStatusForActiveTab();
}

function connectWS(tab) {
  const isSerial = tab.cfg.protocol === "serial";
  const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + (isSerial ? "/ws/serial" : "/ws"));
  tab.ws = ws;

  ws.onopen = () => {
    if (isSerial) {
      ws.send(JSON.stringify({
        protocol: "serial",
        port: tab.cfg.port,
        baud: tab.cfg.baud,
        dataBits: tab.cfg.dataBits,
        parity: tab.cfg.parity,
        stopBits: tab.cfg.stopBits
      }));
    } else {
      ws.send(JSON.stringify({
        host: tab.cfg.host,
        port: tab.cfg.port,
        username: tab.cfg.username,
        authMethod: tab.cfg.authMethod,
        password: tab.cfg.password,
        keyPath: tab.cfg.keyPath,
        passphrase: tab.cfg.passphrase,
        cols: tab.term.cols,
        rows: tab.term.rows
      }));
    }
  };
  ws.onmessage = (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    switch (m.type) {
      case "open":
        tab.sid = isSerial ? null : m.data;
        setTabState(tab, "connected");
        if (tab.id === activeTabId) setTimeout(() => tab.term.focus(), 30);
        if (isSerial) upsertHistory(tab.cfg);
        else startMon(tab);
        break;
      case "output":
        tab.term.write(b64ToUtf8(m.data));
        break;
      case "error":
        tab.term.write(`\r\n\x1b[31m[错误] ${m.data}\x1b[0m\r\n`);
        setTabState(tab, "closed");
        stopMon(tab);
        toast(m.data);
        try { ws.close(); } catch {}
        break;
      case "closed":
        tab.term.write("\r\n\x1b[33m[连接已断开]\x1b[0m\r\n");
        setTabState(tab, "closed");
        stopMon(tab);
        break;
    }
  };
  ws.onclose = () => {
    stopMon(tab);
    if (tab.state === "connected") {
      tab.term.write("\r\n\x1b[33m[连接已断开]\x1b[0m\r\n");
      setTabState(tab, "closed");
    }
  };
}

function activateTab(id) {
  activeTabId = id;
  for (const [tid, t] of tabs) {
    t.el.classList.toggle("active", tid === id);
    t.pane.classList.toggle("active", tid === id);
    t.pane.classList.toggle("focused", tid === id);
  }
  const t = tabs.get(id);
  if (t && t.fit && !splitMode) requestAnimationFrame(() => { t.fit.fit(); t.term.focus(); });
  else if (t && t.term) setTimeout(() => { try { t.term.focus(); } catch {} }, 0);
  updateStatusForActiveTab();
}

function closeTab(id) {
  const t = tabs.get(id);
  if (!t) return;
  stopMon(t);
  try { t.ws && t.ws.close(); } catch {}
  try { t.rfb && t.rfb.disconnect(); } catch {}
  if (t.term) t.term.dispose();
  t.el.remove();
  t.pane.remove();
  tabs.delete(id);
  if (zoomedTabId === id) {
    zoomedTabId = null;
    document.body.classList.remove("zoom-one");
  }
  if ($("btnSftp").dataset.tab == id) closeSftp();
  if (splitMode) { updateCols(); refitAll(); }
  if (activeTabId === id) {
    const rest = [...tabs.keys()];
    if (rest.length) activateTab(rest[rest.length - 1]);
    else {
      activeTabId = null;
      setStatus("off", "未连接");
    }
  }
  syncWelcome();
}

window.addEventListener("resize", () => {
  refitAll();
});

document.addEventListener("keydown", (ev) => {
  if (!(ev.metaKey || ev.ctrlKey)) return;
  if (ev.key === "w" || ev.key === "W") {
    ev.preventDefault();
    if (activeTabId != null) closeTab(activeTabId);
  } else if (ev.key === "t" || ev.key === "T") {
    ev.preventDefault();
    openDialog(null);
  } else if (ev.key === "b" || ev.key === "B") {
    ev.preventDefault();
    toggleSftp();
  } else if (ev.key === "\\" && ev.shiftKey) {
    ev.preventDefault();
    setSplit(!splitMode);
  } else if (ev.key === "=" || ev.key === "+") {
    ev.preventDefault();
    changeFontSize(1);
  } else if (ev.key === "-") {
    ev.preventDefault();
    changeFontSize(-1);
  } else if (ev.key === "0") {
    ev.preventDefault();
    while (curFontSize !== 13) changeFontSize(curFontSize > 13 ? -1 : 1);
  }
});

function quickConnectParse(input) {
  input = input.trim();
  if (!input) return null;
  let user = "", host = input, port = 22;
  const atIdx = input.lastIndexOf("@");
  if (atIdx > 0) {
    user = input.slice(0, atIdx);
    host = input.slice(atIdx + 1);
  }
  const colonIdx = host.lastIndexOf(":");
  if (colonIdx > 0) {
    const p = parseInt(host.slice(colonIdx + 1), 10);
    if (!isNaN(p)) { port = p; host = host.slice(0, colonIdx); }
  }
  if (!host) return null;
  return { username: user, host, port };
}

$("btnQuick").addEventListener("click", () => {
  const c = quickConnectParse($("quickInput").value);
  if (!c || !c.username) return toast("格式：user@host:port");
  createTab({ ...c, name: "", protocol: "ssh", authMethod: "agent" });
  $("quickInput").value = "";
});
$("quickInput").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") $("btnQuick").click();
});

$("btnNewSession").addEventListener("click", () => openDialog(null));
$("btnAddTab").addEventListener("click", () => openDialog(null));
$("btnSbNew").addEventListener("click", () => openDialog(null));

$("btnSbEdit").addEventListener("click", () => {
  const s = sessions.find((x) => x.id === selectedSessionId);
  if (!s) return toast("请先在列表中选择一个会话");
  openDialog(s);
});
$("btnSbDelete").addEventListener("click", () => {
  if (!selectedSessionId) return toast("请先在列表中选择一个会话");
  deleteSession(selectedSessionId);
});
$("searchBox").addEventListener("input", renderSessions);

$("btnToggleSidebar").addEventListener("click", () => {
  $("sidebar").classList.toggle("collapsed");
  refitActive();
});

function activeConnectedSSH() {
  const t = tabs.get(activeTabId);
  if (!t) { toast("请先建立 SSH 连接"); return null; }
  if (t.state !== "connected" || !t.sid) { toast("当前标签未连接或不是 SSH 会话"); return null; }
  return t;
}

function parentPath(p) {
  if (!p) return p;
  const sep = p.includes("\\") ? "\\" : "/";
  const body = p.replace(/[\\/]+$/, "");
  if (/^[A-Za-z]:$/.test(body)) return body + sep;
  const idx = Math.max(body.lastIndexOf("/"), body.lastIndexOf("\\"));
  if (idx <= 0) {
    if (/^[A-Za-z]:/.test(body)) return body;
    return "/";
  }
  return body.slice(0, idx + 1);
}

function joinAny(dir, name) {
  const sep = dir.includes("\\") ? "\\" : "/";
  if (dir.endsWith("/") || dir.endsWith("\\")) return dir + name;
  return dir + sep + name;
}

const localState = { path: "", selected: null };
const remoteState = { path: "/", selected: null };

function fmtSize(n) {
  if (n < 1024) return n + "B";
  if (n < 1048576) return (n / 1024).toFixed(1) + "K";
  if (n < 1073741824) return (n / 1048576).toFixed(1) + "M";
  return (n / 1073741824).toFixed(1) + "G";
}

function fileRow(f, state, reloadFn) {
  const li = document.createElement("li");
  li.className = "file-row" + (f.isDir ? " dir" : "");
  const ic = document.createElement("span");
  ic.className = "ic";
  ic.textContent = f.isDir ? "▸" : "·";
  const fn = document.createElement("span");
  fn.className = "fn";
  fn.textContent = f.name;
  fn.title = f.mode;
  const fs = document.createElement("span");
  fs.className = "fs";
  fs.textContent = f.isDir ? "DIR" : fmtSize(f.size);
  li.append(ic, fn, fs);
  if (state.selected === f.name) li.classList.add("selected");

  li.addEventListener("click", () => {
    state.selected = f.name;
    [...li.parentNode.children].forEach((c) => c.classList.remove("selected"));
    li.classList.add("selected");
  });
  li.addEventListener("dblclick", async () => {
    if (f.isDir) {
      state.path = cleanJoin(state.path, f.name);
      await reloadFn(state.path);
    }
  });
  return li;
}

function cleanJoin(dir, name) {
  if (dir.endsWith("/") && dir !== "/") return dir + name;
  if (dir === "/") return "/" + name;
  return dir + "/" + name;
}

function errRow(msg) {
  const li = document.createElement("li");
  li.className = "file-row";
  const ic = document.createElement("span");
  ic.className = "ic";
  ic.textContent = "!";
  ic.style.color = "#ff8078";
  const fn = document.createElement("span");
  fn.className = "fn";
  fn.style.color = "#ff8078";
  fn.textContent = msg;
  li.append(ic, fn);
  return li;
}

async function loadLocal(path) {
  path = path === undefined ? localState.path : path;
  try {
    const data = await fetchJSON("/api/local/list?path=" + encodeURIComponent(path || ""));
    localState.path = data.path;
    localState.selected = null;
    $("localPath").value = data.path;
    const ul = $("localFiles");
    ul.innerHTML = "";
    if (!data.files.length) ul.appendChild(errRow("(空目录)"));
    for (const f of data.files) ul.appendChild(fileRow(f, localState, loadLocal));
  } catch (e) {
    $("localFiles").innerHTML = "";
    $("localFiles").appendChild(errRow("读取失败: " + e.message));
    toast(e.message);
  }
}

async function loadRemote(path) {
  const t = activeConnectedSSH();
  if (!t) return;
  path = path === undefined ? remoteState.path : path;
  try {
    const data = await fetchJSON(`/api/sftp/list?sid=${encodeURIComponent(t.sid)}&path=${encodeURIComponent(path || "/")}`);
    remoteState.path = data.path;
    remoteState.selected = null;
    $("remotePath").value = data.path;
    const ul = $("remoteFiles");
    ul.innerHTML = "";
    if (!data.files.length) ul.appendChild(errRow("(空目录)"));
    for (const f of data.files) ul.appendChild(fileRow(f, remoteState, loadRemote));
  } catch (e) {
    remoteState.selected = null;
    $("remoteFiles").innerHTML = "";
    $("remoteFiles").appendChild(errRow("读取失败: " + e.message));
    toast(e.message);
  }
}

function openSftp() {
  const t = tabs.get(activeTabId);
  if (!t) { toast("请先建立 SSH 连接"); return; }
  if (t.state !== "connected" || !t.sid) { toast("文件传输需要已连接的 SSH 会话"); return; }
  $("noTabs").classList.add("hidden");
  document.body.classList.add("sftp-open");
  $("sftpDrawer").classList.remove("hidden");
  $("btnSftp").dataset.tab = t.id;
  if (!localState.path) loadLocal("");
  loadRemote(remoteState.path || "/");
  refitActive();
}

function closeSftp() {
  document.body.classList.remove("sftp-open");
  $("sftpDrawer").classList.add("hidden");
  delete $("btnSftp").dataset.tab;
  refitActive();
}

function refitActive() {
  const t = tabs.get(activeTabId);
  if (t && t.fit) setTimeout(() => t.fit.fit(), 260);
}

function toggleSftp() {
  if ($("sftpDrawer").classList.contains("hidden")) openSftp();
  else closeSftp();
}

$("btnSftp").addEventListener("click", toggleSftp);
$("btnSftpClose").addEventListener("click", closeSftp);

$("localUp").addEventListener("click", () => loadLocal(parentPath(localState.path)));
$("localRefresh").addEventListener("click", () => loadLocal(localState.path));
$("localPath").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") loadLocal($("localPath").value);
});
$("remoteUp").addEventListener("click", () => loadRemote(parentPath(remoteState.path)));
$("remoteRefresh").addEventListener("click", () => loadRemote(remoteState.path));
$("remotePath").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") loadRemote($("remotePath").value);
});

$("btnUpload").addEventListener("click", async () => {
  if (!localState.selected) return toast("请先在左侧选中要上传的文件");
  const t = activeConnectedSSH();
  if (!t) return;
  try {
    const r = await postJSON("/api/transfer/up", {
      sid: t.sid,
      localPath: joinAny(localState.path, localState.selected),
      remoteDir: remoteState.path
    });
    toast(`已上传 ${localState.selected}（${fmtSize(r.bytes)}）`);
    loadRemote(remoteState.path);
  } catch (e) {
    toast("上传失败: " + e.message);
  }
});

$("btnDownload").addEventListener("click", async () => {
  if (!remoteState.selected) return toast("请先在右侧选中要下载的文件");
  const t = activeConnectedSSH();
  if (!t) return;
  let dir = localStorage.getItem(DLDIR_KEY) || "~/Downloads/MacSSH";
  const input = await askText(`下载 ${remoteState.selected} 到本机目录：`, dir);
  if (input === null) return;
  if (!input) return toast("目录不能为空");
  localStorage.setItem(DLDIR_KEY, input);
  try {
    const r = await postJSON("/api/transfer/down", {
      sid: t.sid,
      remotePath: cleanJoin(remoteState.path, remoteState.selected),
      localDir: input
    });
    toast(`已下载到 ${r.localPath}（${fmtSize(r.bytes)}）`);
  } catch (e) {
    toast("下载失败: " + e.message);
  }
});

$("btnMkRemoteDir").addEventListener("click", async () => {
  const t = activeConnectedSSH();
  if (!t) return;
  const name = await askText("新文件夹名称：", "");
  if (!name) return;
  try {
    await postJSON("/api/sftp/mkdir", { sid: t.sid, path: cleanJoin(remoteState.path, name) });
    loadRemote(remoteState.path);
  } catch (e) {
    toast("创建失败: " + e.message);
  }
});

$("btnRenameRemote").addEventListener("click", async () => {
  if (!remoteState.selected) return toast("请先选中要改名的文件或文件夹");
  const t = activeConnectedSSH();
  if (!t) return;
  const newName = await askText("修改名称：", remoteState.selected);
  if (!newName || newName === remoteState.selected) return;
  try {
    await postJSON("/api/sftp/rename", {
      sid: t.sid,
      path: cleanJoin(remoteState.path, remoteState.selected),
      newPath: cleanJoin(remoteState.path, newName)
    });
    loadRemote(remoteState.path);
  } catch (e) {
    toast("改名失败: " + e.message);
  }
});

$("btnDelRemote").addEventListener("click", async () => {
  if (!remoteState.selected) return toast("请先选中要删除的文件或文件夹");
  const t = activeConnectedSSH();
  if (!t) return;
  const ok = await askConfirm(`确认删除远程「${remoteState.selected}」？文件夹将被递归删除，不可恢复。`);
  if (!ok) return;
  try {
    await postJSON("/api/sftp/delete", {
      sid: t.sid,
      path: cleanJoin(remoteState.path, remoteState.selected)
    });
    toast("已删除");
    loadRemote(remoteState.path);
  } catch (e) {
    toast("删除失败: " + e.message);
  }
});

loadSessions();
renderSessions();
syncAuthFields();
setWall(parseInt(localStorage.getItem(WALL_KEY) || "0", 10), false);
fetchJSON("/api/version").then((v) => {
  $("ver").textContent = "v" + v.version;
}).catch(() => {});
