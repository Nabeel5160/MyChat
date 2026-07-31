(() => {
  const MODULES = ["all", "dm", "group", "call", "voice", "status", "auth", "push", "api"];
  const MODULE_LABELS = {
    all: "All",
    dm: "DM / E2E",
    group: "Group",
    call: "A/V Call",
    voice: "Voice",
    status: "Status",
    auth: "Auth",
    push: "Push",
    api: "API",
  };

  const KEY = "qc_admin_key";
  const state = {
    module: "all",
    level: "",
    q: "",
    userId: "",
    timer: null,
  };

  const $ = (id) => document.getElementById(id);

  function apiBase() {
    // Page is at /admin/ — API is at /api
    return `${location.origin}/api`;
  }

  function getKey() {
    return sessionStorage.getItem(KEY) || "";
  }

  function setKey(v) {
    sessionStorage.setItem(KEY, v);
  }

  function clearKey() {
    sessionStorage.removeItem(KEY);
  }

  async function adminFetch(path) {
    const res = await fetch(`${apiBase()}${path}`, {
      headers: { "X-Admin-Key": getKey() },
    });
    if (res.status === 401) throw new Error("unauthorized");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function showLogin(msg) {
    $("app").classList.add("hidden");
    $("login").classList.remove("hidden");
    $("loginError").textContent = msg || "";
    stopAuto();
  }

  function showApp() {
    $("login").classList.add("hidden");
    $("app").classList.remove("hidden");
    renderTabs();
    refresh();
    startAuto();
  }

  function renderTabs() {
    const tabs = $("moduleTabs");
    tabs.innerHTML = "";
    MODULES.forEach((m) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = MODULE_LABELS[m] || m;
      b.className = state.module === m ? "active" : "";
      b.onclick = () => {
        state.module = m;
        renderTabs();
        highlightCards();
        loadGrid();
      };
      tabs.appendChild(b);
    });
  }

  function highlightCards() {
    document.querySelectorAll(".card").forEach((c) => {
      c.classList.toggle("active", c.dataset.module === state.module);
    });
  }

  function fmtTs(ts) {
    try {
      return new Date(ts).toISOString().replace("T", " ").replace("Z", "");
    } catch {
      return ts;
    }
  }

  function shortId(id) {
    if (!id) return "—";
    const s = String(id);
    return s.length > 10 ? `${s.slice(0, 8)}…` : s;
  }

  async function loadSummary() {
    const data = await adminFetch("/admin/diagnostics/summary");
    const cards = $("cards");
    cards.innerHTML = "";

    const all = document.createElement("div");
    all.className = "card";
    all.dataset.module = "all";
    all.innerHTML = `
      <div class="label">All modules</div>
      <div class="nums">${(data.totalProcess || 0) + (data.totalError || 0)}</div>
      <div class="split"><span class="ok">${data.totalProcess || 0} process</span> · <span class="err">${data.totalError || 0} error</span></div>`;
    all.onclick = () => {
      state.module = "all";
      renderTabs();
      highlightCards();
      loadGrid();
    };
    cards.appendChild(all);

    (data.byModule || []).forEach((m) => {
      const el = document.createElement("div");
      el.className = "card";
      el.dataset.module = m.module;
      el.innerHTML = `
        <div class="label">${MODULE_LABELS[m.module] || m.module}</div>
        <div class="nums">${m.total || 0}</div>
        <div class="split"><span class="ok">${m.process || 0}</span> · <span class="err">${m.error || 0}</span></div>`;
      el.onclick = () => {
        state.module = m.module;
        renderTabs();
        highlightCards();
        loadGrid();
      };
      cards.appendChild(el);
    });
    highlightCards();
  }

  async function loadGrid() {
    const params = new URLSearchParams();
    if (state.module && state.module !== "all") params.set("module", state.module);
    if (state.level) params.set("level", state.level);
    if (state.q) params.set("q", state.q);
    if (state.userId) params.set("userId", state.userId);
    params.set("take", "200");

    const data = await adminFetch(`/admin/diagnostics?${params}`);
    const body = $("gridBody");
    body.innerHTML = "";
    $("statusLine").textContent = `${data.total || 0} matching events (showing ${(data.items || []).length}) · updated ${new Date().toLocaleTimeString()}`;

    (data.items || []).forEach((row) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${fmtTs(row.ts)}</td>
        <td><span class="badge module">${row.module}</span></td>
        <td><span class="badge ${row.level}">${row.level}</span></td>
        <td>${escapeHtml(row.event)}</td>
        <td title="${escapeHtml(row.userId || "")}">${escapeHtml(row.userName || shortId(row.userId))}</td>
        <td>${escapeHtml(row.source || "")}</td>
        <td title="${escapeHtml(row.conversationId || "")}">${shortId(row.conversationId)}</td>
        <td title="${escapeHtml(row.callId || "")}">${shortId(row.callId)}</td>`;
      tr.onclick = () => openDrawer(row);
      body.appendChild(tr);
    });

    if (!(data.items || []).length) {
      const tr = document.createElement("tr");
      tr.innerHTML = `<td colspan="8" style="color:var(--muted)">No events yet. Use the app (group/chat/call/status) or wait for uploads.</td>`;
      body.appendChild(tr);
    }
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function openDrawer(row) {
    let full = row;
    try {
      full = await adminFetch(`/admin/diagnostics/${row.id}`);
    } catch {
      /* use list row */
    }
    let detail = full.detailJson;
    try {
      detail = full.detailJson ? JSON.parse(full.detailJson) : null;
    } catch {
      /* keep string */
    }
    $("drawerBody").textContent = JSON.stringify(
      {
        id: full.id,
        ts: full.ts,
        module: full.module,
        level: full.level,
        event: full.event,
        source: full.source,
        userId: full.userId,
        userName: full.userName,
        deviceId: full.deviceId,
        conversationId: full.conversationId,
        callId: full.callId,
        correlationId: full.correlationId,
        detail,
      },
      null,
      2
    );
    $("drawer").classList.remove("hidden");
    $("drawerBackdrop").classList.remove("hidden");
  }

  function closeDrawer() {
    $("drawer").classList.add("hidden");
    $("drawerBackdrop").classList.add("hidden");
  }

  async function refresh() {
    try {
      await loadSummary();
      await loadGrid();
    } catch (e) {
      if (String(e.message).includes("unauthorized")) {
        clearKey();
        showLogin("Invalid or missing admin key.");
      } else {
        $("statusLine").textContent = `Refresh failed: ${e.message}`;
      }
    }
  }

  function startAuto() {
    stopAuto();
    state.timer = setInterval(refresh, 10000);
  }
  function stopAuto() {
    if (state.timer) clearInterval(state.timer);
    state.timer = null;
  }

  $("loginBtn").onclick = async () => {
    const key = $("adminKeyInput").value.trim();
    if (!key) {
      $("loginError").textContent = "Key required";
      return;
    }
    setKey(key);
    try {
      await adminFetch("/admin/diagnostics/summary");
      showApp();
    } catch {
      clearKey();
      $("loginError").textContent = "Unauthorized — check Admin:ApiKey";
    }
  };

  $("adminKeyInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("loginBtn").click();
  });

  $("refreshBtn").onclick = refresh;
  $("logoutBtn").onclick = () => {
    clearKey();
    showLogin("");
  };
  $("applyFilters").onclick = () => {
    state.level = $("levelFilter").value;
    state.q = $("searchInput").value.trim();
    state.userId = $("userIdInput").value.trim();
    loadGrid().catch((e) => {
      $("statusLine").textContent = e.message;
    });
  };
  $("closeDrawer").onclick = closeDrawer;
  $("drawerBackdrop").onclick = closeDrawer;

  if (getKey()) showApp();
  else showLogin("");
})();
