
const K8S_VIEWS = [
  { key: "overview", label: "概览", icon: "◈" },
  { key: "nodes", label: "节点", res: "nodes", icon: "▣" },
  { key: "pods", label: "Pod", res: "pods", nsAny: true, icon: "◉" },
  { key: "deploys", label: "工作负载", res: "deployments", nsAny: true, icon: "≡" },
  { key: "svcs", label: "服务", res: "services", nsAny: true, icon: "⇄" },
  { key: "storage", label: "存储", icon: "▤" },
  { key: "nsview", label: "命名空间", res: "namespaces", icon: "◫" },
  { key: "system", label: "系统组件", res: "pods", fixedNs: "kube-system", icon: "⚙" }
];

const K8S_SAMPLE_YAML = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: nginx-demo
  namespace: default
spec:
  replicas: 1
  selector:
    matchLabels:
      app: nginx-demo
  template:
    metadata:
      labels:
        app: nginx-demo
    spec:
      containers:
        - name: nginx
          image: nginx:1.25
          ports:
            - containerPort: 80`;

let k8sModalCtx = null;
let k8sModalTab = "describe";

function fmtAge(iso) {
  if (!iso) return "-";
  const ms = Date.now() - new Date(iso).getTime();
  if (isNaN(ms)) return "-";
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + "s";
  const m = Math.floor(s / 60);
  if (m < 60) return m + "m";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "h";
  return Math.floor(h / 24) + "d";
}

function escHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function connectedSSHForK8s() {
  const t = tabs.get(activeTabId);
  if (!t || t.kind !== "term" || t.state !== "connected" || !t.sid) {
    toast("请先点击一个已连接的 SSH 标签");
    return null;
  }
  return t;
}

async function k8sGet(sid, res, ns, out) {
  let url = `/api/k8s/get?sid=${encodeURIComponent(sid)}&res=${encodeURIComponent(res)}&out=${out || "json"}`;
  if (ns) url += `&ns=${encodeURIComponent(ns)}`;
  return fetchJSON(url);
}

async function k8sCheckAndOpen() {
  const src = connectedSSHForK8s();
  if (!src) return;
  const exist = [...tabs.values()].find((x) => x.kind === "k8s" && x.srcId === src.id);
  if (exist) return activateTab(exist.id);

  toast("正在检测 Kubernetes 集群...");
  try {
    const r = await fetchJSON(`/api/k8s/check?sid=${encodeURIComponent(src.sid)}`);
    createK8sTab(src, r.namespaces || []);
  } catch (e) {
    toast("未检测到 K8s 集群: " + e.message, 5000);
  }
}

function createK8sTab(srcTab, namespaces) {
  const id = nextTabId++;
  const pane = document.createElement("div");
  pane.className = "pane k8s-pane";
  pane.addEventListener("mousedown", () => activateTab(id));

  const top = document.createElement("div");
  top.className = "k8s-top";
  const cats = document.createElement("div");
  cats.className = "k8s-cats";
  const body = document.createElement("div");
  body.className = "k8s-body";

  const nsSel = document.createElement("select");
  nsSel.className = "k8s-ns";
  nsSel.innerHTML = '<option value="-A">全部命名空间</option>';
  for (const n of namespaces) {
    if (n === "kube-system") continue;
    const o = document.createElement("option");
    o.value = n; o.textContent = n;
    nsSel.appendChild(o);
  }

  const btnRefresh = document.createElement("button");
  btnRefresh.className = "mini-btn";
  btnRefresh.textContent = "⟳";
  btnRefresh.title = "刷新";
  const btnCreate = document.createElement("button");
  btnCreate.className = "tb-btn primary small";
  btnCreate.textContent = "+ 创建资源";

  const verSpan = document.createElement("span");
  verSpan.className = "k8s-cluster-name";
  verSpan.textContent = `${srcTab.cfg.username}@${srcTab.cfg.host}`;

  top.append(verSpan, nsSel, btnRefresh, btnCreate);
  pane.append(top, cats, body);
  $("panes").appendChild(pane);

  const el = document.createElement("div");
  el.className = "tab";
  el.dataset.id = id;
  const t1 = document.createElement("span");
  t1.className = "t-title";
  t1.textContent = `☸ ${srcTab.cfg.host}`;
  const c1 = document.createElement("span");
  c1.className = "t-close"; c1.textContent = "×";
  el.append(t1, c1);
  $("tabs").appendChild(el);

  const tab = {
    id, cfg: { protocol: "k8s", host: srcTab.cfg.host }, pane, el, kind: "k8s",
    ws: null, sid: srcTab.sid, srcId: srcTab.id,
    state: "connected",
    k8s: { view: "overview", ns: "-A", body, cats, nsSel, cache: {} }
  };
  tab.head = buildPaneHead(tab);
  tab.head.querySelector(".ph-title").textContent = `K8s ${srcTab.cfg.host}`;
  pane.prepend(tab.head);
  tabs.set(id, tab);

  el.addEventListener("click", () => activateTab(id));
  el.addEventListener("auxclick", (ev) => { if (ev.button === 1) closeTab(id); });
  c1.addEventListener("click", (ev) => { ev.stopPropagation(); closeTab(id); });

  for (const v of K8S_VIEWS) {
    const chip = document.createElement("button");
    chip.className = "k8s-chip on";
    chip.innerHTML = `<i>${v.icon}</i>${v.label}`;
    chip.dataset.view = v.key;
    chip.addEventListener("click", () => {
      tab.k8s.view = v.key;
      syncK8sChips(tab);
      renderK8sView(tab);
    });
    cats.appendChild(chip);
  }

  nsSel.addEventListener("change", () => {
    tab.k8s.ns = nsSel.value;
    renderK8sView(tab);
  });
  btnRefresh.addEventListener("click", () => renderK8sView(tab));
  btnCreate.addEventListener("click", () => openK8sCreate(tab));

  activateTab(id);
  syncWelcome();
  if (splitMode) { updateCols(); refitAll(); }
  renderK8sView(tab);
  return tab;
}

function syncK8sChips(tab) {
  tab.k8s.cats.querySelectorAll(".k8s-chip").forEach((c) => {
    c.classList.toggle("on", c.dataset.view === tab.k8s.view);
  });
  const v = K8S_VIEWS.find((x) => x.key === tab.k8s.view);
  tab.k8s.nsSel.classList.toggle("hidden", !v || !v.nsAny);
}

function k8sEffectiveNs(tab) {
  const v = K8S_VIEWS.find((x) => x.key === tab.k8s.view);
  if (!v) return "";
  if (v.fixedNs) return v.fixedNs;
  if (v.nsAny) return tab.k8s.ns;
  return "";
}

function k8sLoading(body, text) {
  body.innerHTML = `<div class="k8s-loading">${escHtml(text || "加载中...")}</div>`;
}

function k8sErr(body, msg) {
  body.innerHTML = `<div class="k8s-error">读取失败: ${escHtml(msg)}</div>`;
}

function k8sTable(headers, rows) {
  let h = '<table class="k8s-table"><thead><tr>';
  for (const hd of headers) h += `<th>${escHtml(hd)}</th>`;
  h += "</tr></thead><tbody>";
  if (!rows.length) h += '<tr><td colspan="9" class="k8s-empty">(无资源)</td></tr>';
  for (const r of rows) {
    h += "<tr>";
    for (const c of r.cells) h += `<td class="${r.rowClass || ""}">${c}</td>`;
    h += "</tr>";
  }
  return h + "</tbody></table>";
}

function phaseBadge(p) {
  const cls = p === "Running" || p === "Active" || p === "Bound" || p === "True" ? "ok"
    : p === "Pending" || p === "Unknown" ? "warn" : "bad";
  return `<span class="badge ${cls}">${escHtml(p || "-")}</span>`;
}

async function renderK8sView(tab) {
  const { body } = tab.k8s;
  const v = K8S_VIEWS.find((x) => x.key === tab.k8s.view);
  syncK8sChips(tab);
  try {
    if (v.key === "overview") return await renderK8sOverview(tab);
    k8sLoading(body, `正在读取${v.label}...`);
    const ns = k8sEffectiveNs(tab);

    if (v.key === "storage") {
      const pv = await k8sGet(tab.sid, "persistentvolumes", "");
      const pvc = await k8sGet(tab.sid, "persistentvolumeclaims", "-A");
      body.innerHTML =
        '<h4 class="k8s-h4">PersistentVolume</h4>' +
        k8sTable(["名称", "容量", "状态", "存储类", "创建时间"],
          pv.items.map((i) => ({
            cells: [
              escHtml(i.metadata.name), escHtml(i.spec.capacity?.storage || "-"),
              phaseBadge(i.status.phase), escHtml(i.spec.storageClassName || "-"),
              fmtAge(i.metadata.creationTimestamp)
            ]
          }))) +
        '<h4 class="k8s-h4">PersistentVolumeClaim</h4>' +
        k8sTable(["命名空间", "名称", "状态", "存储类", "创建时间"],
          pvc.items.map((i) => ({
            cells: [
              escHtml(i.metadata.namespace), escHtml(i.metadata.name),
              phaseBadge(i.status.phase), escHtml(i.spec.storageClassName || "-"),
              fmtAge(i.metadata.creationTimestamp)
            ]
          })));
      return;
    }

    const data = await k8sGet(tab.sid, v.res, ns);
    const items = data.items || [];
    let headers = [], rows = [];

    if (v.key === "nodes") {
      headers = ["名称", "状态", "版本", "IP", "CPU(可分配)", "内存(可分配)", "角色", "创建时间"];
      rows = items.map((i) => {
        const ready = (i.status.conditions || []).find((c) => c.type === "Ready");
        const addr = (i.status.addresses || []).find((a) => a.type === "InternalIP");
        const role = Object.keys(i.metadata.labels || {}).filter((l) => l.startsWith("node-role")).map((l) => l.split("/")[1]).join(",") || "worker";
        return {
          cells: [escHtml(i.metadata.name), phaseBadge(ready?.status || "Unknown"),
            escHtml(i.status.nodeInfo?.kubeletVersion || "-"), escHtml(addr?.address || "-"),
            escHtml(i.status.allocatable?.cpu || "-"), escHtml(i.status.allocatable?.memory || "-"),
            escHtml(role), fmtAge(i.metadata.creationTimestamp)]
        };
      });
    } else if (v.key === "pods") {
      headers = ["命名空间", "名称", "就绪", "状态", "重启", "IP", "节点", "创建时间"];
      rows = items.map((i) => {
        const cs = i.status.containerStatuses || [];
        const readyN = cs.filter((c) => c.ready).length;
        const restarts = cs.reduce((a, c) => a + (c.restartCount || 0), 0);
        const phase = i.status.phase === "Running" && readyN < cs.length ? "NotReady" : i.status.phase;
        return {
          cells: [escHtml(i.metadata.namespace), escHtml(i.metadata.name),
            `${readyN}/${cs.length}`, phaseBadge(phase), restarts,
            escHtml(i.status.podIP || "-"), escHtml(i.spec.nodeName || "-"),
            fmtAge(i.metadata.creationTimestamp)],
          rowClass: "clickable"
        };
      }).map((r, idx) => (Object.assign(r, { _item: items[idx] }), r));
    } else if (v.key === "deploys") {
      headers = ["命名空间", "名称", "期望", "就绪", "已更新", "可用", "创建时间"];
      rows = items.map((i) => ({
        cells: [escHtml(i.metadata.namespace), escHtml(i.metadata.name),
          i.spec.replicas ?? "-", i.status.readyReplicas ?? 0,
          i.status.updatedReplicas ?? 0, i.status.availableReplicas ?? 0,
          fmtAge(i.metadata.creationTimestamp)],
        rowClass: "clickable"
      })).map((r, idx) => (Object.assign(r, { _item: items[idx] }), r));
    } else if (v.key === "svcs") {
      headers = ["命名空间", "名称", "类型", "ClusterIP", "端口", "创建时间"];
      rows = items.map((i) => {
        const ports = (i.spec.ports || []).map((p) => `${p.port}${p.nodePort ? ":" + p.nodePort : ""}/${p.protocol || "TCP"}`).join(", ");
        return {
          cells: [escHtml(i.metadata.namespace), escHtml(i.metadata.name),
            escHtml(i.spec.type || "-"), escHtml(i.spec.clusterIP || "-"),
            escHtml(ports), fmtAge(i.metadata.creationTimestamp)],
          rowClass: "clickable"
        };
      }).map((r, idx) => (Object.assign(r, { _item: items[idx] }), r));
    } else if (v.key === "nsview") {
      headers = ["名称", "状态", "创建时间"];
      rows = items.map((i) => ({
        cells: [escHtml(i.metadata.name), phaseBadge(i.status.phase), fmtAge(i.metadata.creationTimestamp)],
        rowClass: "clickable"
      })).map((r, idx) => (Object.assign(r, { _item: items[idx] }), r));
    } else if (v.key === "system") {
      headers = ["名称", "就绪", "状态", "重启", "节点", "创建时间"];
      rows = items.map((i) => {
        const cs = i.status.containerStatuses || [];
        const readyN = cs.filter((c) => c.ready).length;
        return {
          cells: [escHtml(i.metadata.name), `${readyN}/${cs.length}`,
            phaseBadge(i.status.phase), cs.reduce((a, c) => a + (c.restartCount || 0), 0),
            escHtml(i.spec.nodeName || "-"), fmtAge(i.metadata.creationTimestamp)],
          rowClass: "clickable"
        };
      }).map((r, idx) => (Object.assign(r, { _item: items[idx] }), r));
    }

    body.innerHTML = k8sTable(headers, rows);
    bindDetailRows(tab, v, body.querySelectorAll("tbody tr"), items);
  } catch (e) {
    k8sErr(body, e.message);
  }
}

function bindDetailRows(tab, v, trs, items) {
  trs.forEach((tr, idx) => {
    if (!tr.classList.contains("clickable")) return;
    const item = items[idx];
    tr.addEventListener("click", () => {
      const resMap = { pods: "pod", nodes: "node", deploys: "deployment", svcs: "service", nsview: "namespace", system: "pod" };
      const res = resMap[v.key];
      const ns = item.metadata.namespace || "";
      openK8sDetail(tab, res, ns, item);
    });
  });
}

async function renderK8sOverview(tab) {
  const { body } = tab.k8s;
  k8sLoading(body, "正在汇总集群状态...");
  const get = (res, ns) => k8sGet(tab.sid, res, ns).catch(() => ({ items: [] }));
  const [nodes, pods, nss, svcs, pvs] = await Promise.all([
    get("nodes"), get("pods", "-A"), get("namespaces"), get("services", "-A"), get("persistentvolumes")
  ]);
  const nodeItems = nodes.items || [];
  const readyNodes = nodeItems.filter((n) =>
    (n.status.conditions || []).some((c) => c.type === "Ready" && c.status === "True")).length;
  const podItems = pods.items || [];
  const runPods = podItems.filter((p) => p.status.phase === "Running").length;

  const card = (num, sub, label) =>
    `<div class="k8s-card"><b>${num}</b><span>${sub}</span><em>${label}</em></div>`;

  let sysRows = podItems.filter((p) => p.metadata.namespace === "kube-system").map((i) => {
    const cs = i.status.containerStatuses || [];
    return {
      cells: [escHtml(i.metadata.name), `${cs.filter((c) => c.ready).length}/${cs.length}`,
        phaseBadge(i.status.phase), fmtAge(i.metadata.creationTimestamp)],
      rowClass: "clickable"
    };
  });

  body.innerHTML =
    '<div class="k8s-cards">' +
    card(`${readyNodes}/${nodeItems.length}`, "就绪/总数", "节点") +
    card(`${runPods}/${podItems.length}`, "Running/总数", "Pod") +
    card((nss.items || []).length, "", "命名空间") +
    card((svcs.items || []).length, "", "服务") +
    card((pvs.items || []).length, "", "PV 存储") +
    "</div>" +
    '<h4 class="k8s-h4">系统组件 (kube-system)</h4>' +
    k8sTable(["名称", "就绪", "状态", "创建时间"], sysRows);
  bindDetailRows(tab, K8S_VIEWS.find((x) => x.key === "system"),
    body.querySelectorAll("tbody tr"),
    podItems.filter((p) => p.metadata.namespace === "kube-system"));
}

function openK8sDetail(tab, res, ns, item) {
  const name = item.metadata.name;
  k8sModalCtx = { tab, res, ns, name, item };
  k8sModalTab = "describe";
  $("k8sModalTitle").textContent = `${res}: ${name}${ns ? " (" + ns + ")" : ""}`;
  $("k8sModalTabs").classList.remove("hidden");
  const contBtn = $("k8sModalTabs").querySelector('[data-ktab="containers"]');
  const logBtn = $("k8sModalTabs").querySelector('[data-ktab="logs"]');
  const isPod = res === "pod";
  contBtn.classList.toggle("hidden", !isPod);
  logBtn.classList.add("hidden");
  $("k8sModalFoot").classList.remove("hidden");
  $("k8sMask").classList.remove("hidden");
  switchK8sModalTab("describe");
}

function setModalBody(node) {
  const b = $("k8sModalBody");
  b.innerHTML = "";
  b.appendChild(node);
}

function makePre(text) {
  const pre = document.createElement("pre");
  pre.className = "k8s-pre";
  pre.textContent = text || "(空)";
  return pre;
}

async function switchK8sModalTab(which) {
  k8sModalTab = which;
  const ctx = k8sModalCtx;
  if (!ctx) return;
  document.querySelectorAll("#k8sModalTabs button").forEach((b) =>
    b.classList.toggle("on", b.dataset.ktab === which));
  const { tab, res, ns, name } = ctx;
  const q = `sid=${encodeURIComponent(tab.sid)}&res=${encodeURIComponent(res)}&name=${encodeURIComponent(name)}&ns=${encodeURIComponent(ns)}`;

  if (which === "describe") {
    setModalBody(makePre("加载中..."));
    try {
      const r = await fetchJSON(`/api/k8s/describe?${q}`);
      setModalBody(makePre(r.text));
    } catch (e) { setModalBody(makePre("读取失败: " + e.message)); }
  } else if (which === "yaml") {
    setModalBody(makePre("加载中..."));
    try {
      const r = await fetchJSON(`/api/k8s/yaml?${q}`);
      setModalBody(makePre(r.yaml));
    } catch (e) { setModalBody(makePre("读取失败: " + e.message)); }
  } else if (which === "containers") {
    const cs = (ctx.item?.spec?.containers) || [];
    if (!cs.length) {
      try {
        const data = await k8sGet(tab.sid, res === "pod" ? "pods" : res, ns || "-A");
        ctx.item = (data.items || []).find((i) => i.metadata.name === name) || {};
      } catch {}
    }
    renderContainers(ctx);
  }
}

function renderContainers(ctx) {
  const item = ctx.item || {};
  const specs = item.spec?.containers || [];
  const stats = item.status?.containerStatuses || [];
  const wrap = document.createElement("div");
  wrap.className = "k8s-containers";
  wrap.innerHTML = "<h4 class='k8s-h4'>容器列表</h4>";
  const tb = document.createElement("table");
  tb.className = "k8s-table";
  tb.innerHTML = "<thead><tr><th>名称</th><th>镜像</th><th>就绪</th><th>重启</th><th></th></tr></thead><tbody>" +
    specs.map((c) => {
      const st = stats.find((s) => s.name === c.name) || {};
      return `<tr><td>${escHtml(c.name)}</td><td>${escHtml(c.image)}</td>` +
        `<td>${st.ready ? "是" : "否"}</td><td>${st.restartCount || 0}</td>` +
        `<td><button class="mini-btn klog" data-container="${escHtml(c.name)}">日志</button></td></tr>`;
    }).join("") + "</tbody>";
  wrap.appendChild(tb);
  wrap.querySelectorAll(".klog").forEach((b) => {
    b.addEventListener("click", async () => {
      document.querySelectorAll("#k8sModalTabs button").forEach((x) => x.classList.remove("on"));
      $("k8sModalTabs").querySelector('[data-ktab="logs"]').classList.add("on");
      setModalBody(makePre("加载日志..."));
      try {
        const r = await fetchJSON(
          `/api/k8s/logs?sid=${encodeURIComponent(ctx.tab.sid)}&pod=${encodeURIComponent(ctx.name)}` +
          `&container=${encodeURIComponent(b.dataset.container)}&ns=${encodeURIComponent(ctx.ns || "")}`
        );
        setModalBody(makePre(r.text));
      } catch (e) { setModalBody(makePre("日志读取失败: " + e.message)); }
    });
  });
  setModalBody(wrap);
}

$("k8sModalClose").addEventListener("click", () => {
  $("k8sMask").classList.add("hidden");
});
$("k8sModalTabs").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-ktab]");
  if (b && !b.classList.contains("hidden")) switchK8sModalTab(b.dataset.ktab);
});

$("k8sBtnEdit").addEventListener("click", async () => {
  const ctx = k8sModalCtx;
  if (!ctx) return;
  const q = `sid=${encodeURIComponent(ctx.tab.sid)}&res=${encodeURIComponent(ctx.res)}&name=${encodeURIComponent(ctx.name)}&ns=${encodeURIComponent(ctx.ns)}`;
  try {
    const r = await fetchJSON(`/api/k8s/yaml?${q}`);
    const ta = document.createElement("textarea");
    ta.className = "k8s-yaml-edit";
    ta.value = r.yaml || "";
    ta.spellcheck = false;
    setModalBody(ta);
    const saveBtn = document.createElement("button");
    saveBtn.className = "tb-btn primary";
    saveBtn.textContent = "保存并应用";
    saveBtn.style.marginTop = "10px";
    saveBtn.addEventListener("click", async () => {
      try {
        const rr = await postJSON("/api/k8s/apply", { sid: ctx.tab.sid, yaml: ta.value });
        toast("已应用: " + (rr.output || "").trim());
      } catch (e) { toast("应用失败: " + e.message, 5000); }
    });
    $("k8sModalBody").appendChild(saveBtn);
  } catch (e) { toast(e.message); }
});

$("k8sBtnDelete").addEventListener("click", async () => {
  const ctx = k8sModalCtx;
  if (!ctx) return;
  const ok = await askConfirm(`确认删除 ${ctx.res}「${ctx.name}」？该操作不可恢复。`);
  if (!ok) return;
  try {
    const r = await postJSON("/api/k8s/delete", {
      sid: ctx.tab.sid, res: ctx.res, ns: ctx.ns, name: ctx.name
    });
    toast("已删除");
    $("k8sMask").classList.add("hidden");
    renderK8sView(ctx.tab);
  } catch (e) { toast("删除失败: " + e.message, 5000); }
});

function openK8sCreate(tab) {
  $("createYaml").value = K8S_SAMPLE_YAML;
  $("createMask").classList.remove("hidden");
  $("createForm").onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      const r = await postJSON("/api/k8s/apply", { sid: tab.sid, yaml: $("createYaml").value });
      toast("创建成功: " + (r.output || "").trim());
      $("createMask").classList.add("hidden");
      renderK8sView(tab);
    } catch (e) {
      toast("创建失败: " + e.message, 6000);
    }
  };
}
$("btnCreateCancel").addEventListener("click", () => $("createMask").classList.add("hidden"));

$("btnK8s").addEventListener("click", k8sCheckAndOpen);
