/* ============================================================
   亚马逊运营工作台 - 主应用控制器
   模块一：市场调研（榜单分析 / 类目分析 / 品牌分析 / 热搜词 / 竞品分析）
   模块二：Listing 编辑（规划中）
   模块三：广告智研舱
   ============================================================ */

(function () {
  "use strict";

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const MOBILE_QUERY = "(max-width: 1120px)";
  let currentViewName = "";
  let openNavGroup = null;
  let inventorySnapshotPromise = null;

  /* ---------- 工具 ---------- */
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtSize(bytes) {
    if (bytes == null) return "-";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / 1024 / 1024).toFixed(2) + " MB";
  }

  function fmtNum(n, d) {
    if (n == null || isNaN(n)) return "-";
    return Number(n).toLocaleString("zh-CN", { maximumFractionDigits: d == null ? 2 : d });
  }

  function normalizeBrand(value) {
    return String(value == null ? "" : value)
      .replace(/\bsee\s+more\s+(.+?)\s+products?\b/gi, "$1")
      .replace(/\s+/g, " ")
      .trim();
  }

  function toast(msg, type) {
    const root = $("#toast-root");
    const el = document.createElement("div");
    el.className = "toast" + (type ? " " + type : "");
    const icon = type === "success" ? "check-circle" : type === "error" ? "alert-circle" : "info";
    el.innerHTML = `<i data-lucide="${icon}"></i><span>${esc(msg)}</span>`;
    root.appendChild(el);
    if (window.lucide) lucide.createIcons();
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.3s";
      setTimeout(() => el.remove(), 300);
    }, 3000);
  }

  async function loadInventorySnapshot() {
    if (!inventorySnapshotPromise) {
      inventorySnapshotPromise = (async () => {
        const url = new URL("snapshot-data.json.gz", location.href);
        if (window.__INVENTORY_SNAPSHOT_VERSION__) {
          url.searchParams.set("v", window.__INVENTORY_SNAPSHOT_VERSION__);
        }
        const response = await fetch(url, {
          cache: "no-store",
        });
        if (!response.ok) throw new Error("团队库存快照读取失败");
        const buffer = await response.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const stream = bytes[0] === 0x1f && bytes[1] === 0x8b
          ? new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))
          : new Blob([bytes]).stream();
        return JSON.parse(await new Response(stream).text());
      })().catch((error) => {
        inventorySnapshotPromise = null;
        throw error;
      });
    }
    return inventorySnapshotPromise;
  }

  async function api(path, options) {
    if (window.__INVENTORY_SNAPSHOT_MODE__) {
      const pathname = String(path || "").split("?")[0];
      if (pathname === "/api/inventory-monitor") return loadInventorySnapshot();
      if (pathname === "/api/inventory-monitor-fba-lead") return { ok: true };
      if (pathname === "/api/workspace") return { workspace: "团队只读快照", exists: true };
      if (pathname === "/api/health") {
        return {
          tracker: { name: "在途库存追踪", alive: true },
          ads: { name: "只读快照", alive: true },
        };
      }
      if (pathname === "/api/inventory-monitor-sync" || pathname === "/api/inventory-monitor-sync-status") {
        return { ok: false, needLogin: false, running: false, message: "团队快照为只读模式" };
      }
    }
    const resp = await fetch(path, options);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || "请求失败");
    return data;
  }

  function initIcons(root) {
    if (window.lucide) lucide.createIcons({ root: root || document });
  }

  function setViewLoading(loading) {
    const main = $("#main-content");
    if (!main) return;
    main.classList.toggle("is-view-loading", loading);
    main.setAttribute("aria-busy", loading ? "true" : "false");
  }

  function closeMobileSidebar() {
    if (!window.matchMedia(MOBILE_QUERY).matches) return;
    const shell = document.querySelector(".app-shell");
    const overlay = document.querySelector("#sidebar-overlay");
    if (!shell) return;
    shell.classList.remove("sidebar-open");
    if (overlay) overlay.hidden = true;
  }

  function updateContextBar(name) {
    const navName = NAV_PARENT_VIEWS[name] || name;
    const item = document.querySelector(`.nav-item[data-view="${navName}"]`);
    const groupBox = item?.closest(".nav-group-items");
    const group = groupBox?.previousElementSibling?.classList.contains("nav-group")
      ? groupBox.previousElementSibling
      : null;
    const groupLabel = group?.querySelector(".nav-group-label")?.textContent?.trim() || "工作台";
    const pageLabel = item?.querySelector("span")?.textContent?.trim() || item?.textContent?.trim() || "当前页面";
    const groupEl = $("#app-context-group");
    const pageEl = $("#app-context-page");
    if (groupEl) groupEl.textContent = groupLabel;
    if (pageEl) pageEl.textContent = pageLabel;
    document.title = `${pageLabel} · 亚马逊运营工作台`;
  }

  function enhanceTables(root) {
    root.querySelectorAll(".table-wrap").forEach((wrap) => {
      if (wrap.dataset.tableEnhanced !== "true") {
        wrap.dataset.tableEnhanced = "true";
        wrap.addEventListener("scroll", () => updateTableScrollState(wrap), { passive: true });
      }
      const table = wrap.querySelector("table.data-table");
      const firstRowCells = table?.tHead?.rows?.[0]?.cells?.length || 0;
      if (table && firstRowCells > 4) table.classList.add("is-wide-table");
      requestAnimationFrame(() => updateTableScrollState(wrap));
    });
  }

  function updateTableScrollState(wrap) {
    const hasOverflow = wrap.scrollWidth > wrap.clientWidth + 2;
    wrap.classList.toggle("is-scrollable", hasOverflow);
    wrap.classList.toggle("is-scroll-start", hasOverflow && wrap.scrollLeft > 2);
    wrap.classList.toggle("is-scroll-end", hasOverflow && wrap.scrollLeft + wrap.clientWidth < wrap.scrollWidth - 2);
    if (hasOverflow) {
      if (wrap.tabIndex < 0) wrap.tabIndex = 0;
      if (!wrap.dataset.tableA11y && !wrap.hasAttribute("aria-label")) {
        wrap.dataset.tableA11y = "true";
        wrap.setAttribute("aria-label", "数据表，可使用方向键横向滚动");
      }
    } else if (wrap.dataset.tableA11y === "true") {
      wrap.removeAttribute("tabindex");
      wrap.removeAttribute("aria-label");
      delete wrap.dataset.tableA11y;
    }
  }

  function initDynamicTableEnhancement() {
    const root = $("#view-root");
    if (!root || typeof MutationObserver !== "function") return;
    let frame = 0;
    const observer = new MutationObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        enhanceTables(root);
      });
    });
    observer.observe(root, { childList: true, subtree: true });
  }

  function tableMatrix(table, options = {}) {
    if (!table) return { headers: [], rows: [] };
    const headerRows = Array.from(table.tHead?.rows || []);
    const headerGrid = [];
    headerRows.forEach((row, rowIndex) => {
      headerGrid[rowIndex] ||= [];
      let columnIndex = 0;
      Array.from(row.cells).forEach((cell) => {
        while (headerGrid[rowIndex][columnIndex] != null) columnIndex += 1;
        const rowSpan = Math.max(1, cell.rowSpan || 1);
        const colSpan = Math.max(1, cell.colSpan || 1);
        const label = String(cell.innerText || cell.textContent || "").trim().replace(/\s+/g, " ");
        for (let rowOffset = 0; rowOffset < rowSpan; rowOffset += 1) {
          const targetRow = rowIndex + rowOffset;
          headerGrid[targetRow] ||= [];
          for (let columnOffset = 0; columnOffset < colSpan; columnOffset += 1) {
            headerGrid[targetRow][columnIndex + columnOffset] = label;
          }
        }
        columnIndex += colSpan;
      });
    });
    const columnCount = Math.max(
      0,
      ...headerGrid.map((row) => row.length),
      ...Array.from(table.tBodies || []).flatMap((body) => Array.from(body.rows).map((row) => row.cells.length)),
    );
    const allHeaders = Array.from({ length: columnCount }, (_, columnIndex) => {
      const labels = [];
      headerGrid.forEach((row) => {
        const label = row[columnIndex];
        if (label && labels[labels.length - 1] !== label) labels.push(label);
      });
      return labels.join(" · ") || `列${columnIndex + 1}`;
    });
    const columns = Array.from({ length: columnCount }, (_, index) => index)
      .filter((index) => !options.columnFilter || options.columnFilter(allHeaders[index], index));
    const headers = columns.map((index) => allHeaders[index]);

    const cellText = (cell) => {
      if (!cell || cell.hidden) return "";
      if (options.ignore?.(cell)) return "";
      const notePreview = cell.querySelector?.(".pf-note-preview-text");
      if (notePreview) {
        const text = String(notePreview.textContent || "").trim();
        return text === "点击填写" ? "" : text;
      }
      const editor = cell.querySelector?.("input, select, textarea");
      if (editor) {
        if (editor instanceof HTMLInputElement && editor.type === "checkbox") return editor.checked ? "是" : "";
        if (editor instanceof HTMLSelectElement) return editor.selectedOptions?.[0]?.textContent?.trim() || editor.value || "";
        return String(editor.value || "").trim();
      }
      return String(cell.innerText || cell.textContent || "").trim();
    };

    const bodyRows = options.bodySelector
      ? Array.from(table.querySelectorAll(options.bodySelector))
      : Array.from(table.tBodies || []).flatMap((body) => Array.from(body.rows));
    const rows = bodyRows
      .filter((row) => !options.rowFilter || options.rowFilter(row))
      .map((row) => {
        const cells = Array.from(row.cells);
        return columns.map((index) => cellText(cells[index]));
      });
    return { headers, rows };
  }

  function downloadTableCsv(table, filename, options = {}) {
    const matrix = tableMatrix(table, options);
    if (!matrix.rows.length) return false;
    const lines = [
      matrix.headers.map(csvCell),
      ...matrix.rows.map((row) => row.slice(0, matrix.headers.length).map(csvCell)),
    ];
    const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
    return true;
  }

  function csvCell(value) {
    return `"${String(value == null ? "" : value).replace(/"/g, '""')}"`;
  }

  function openAdsBuilder(account, site, model) {
    try {
      sessionStorage.setItem("wb.adsProductContext", JSON.stringify({ account, site, model }));
    } catch (e) { /* 无会话存储时仍可进入广告搭建 */ }
    switchView("adsbuilder");
  }

  /* ---------- 视图注册 ---------- */
  const views = {};
  window.Workbench = {
    $, $$, esc, fmtSize, fmtNum, normalizeBrand, toast, api, initIcons, enhanceTables, tableMatrix, downloadTableCsv, views,
    switchView, preloadView, openAdsBuilder, sites: window.WorkbenchSites,
  };

  /* ---------- 服务状态 ---------- */
  let lastStatusHtml = "";
  let healthCache = { at: 0, data: null };
  async function refreshServiceStatus() {
    const box = $("#svc-status");
    if (!box) return;
    try {
      const now = Date.now();
      let data = healthCache.data;
      if (!data || now - healthCache.at > 10000) {
        data = await api("/api/health");
        healthCache = { at: now, data };
      }
      let html = "";
      Object.keys(data).forEach((key) => {
        const s = data[key];
        html += `<div class="svc-item"><span class="svc-dot ${s.alive ? "on" : "off"}"></span>${esc(s.name)}${s.alive ? "" : " · 未启动"}</div>`;
      });
      if (html !== lastStatusHtml) {
        box.innerHTML = html;
        lastStatusHtml = html;
      }
    } catch (e) {
      /* 忽略 */
    }
  }

  async function refreshWorkspacePath() {
    const el = $("#workspace-path");
    if (!el) return;
    try {
      const data = await api("/api/workspace");
      el.textContent = data.workspace || "未知";
      el.title = data.exists ? "工作区已就绪" : "工作区目录不存在";
    } catch (e) {
      el.textContent = "~/Desktop/AMZ- auto";
    }
  }

  /* ---------- 视图切换 ---------- */
  const VIEW_ALIASES = {
    "promotion-daily": "promotion-overview",
    "competitor-analysis": "competitor",
  };
  const NAV_PARENT_VIEWS = {
    "competitor-library": "competitor",
  };

  async function switchView(name) {
    name = VIEW_ALIASES[name] || name;
    if (!views[name] && !VIEW_MODULES[name]) return;
    setViewLoading(true);
    try {
      await ensureViewModule(name);
    } catch (e) {
      setViewLoading(false);
      toast(e.message || "模块加载失败", "error");
      return;
    }
    if (!views[name]) {
      setViewLoading(false);
      return;
    }
    $$(".nav-item").forEach((b) => {
      const active = b.dataset.view === (NAV_PARENT_VIEWS[name] || name);
      b.classList.toggle("is-active", active);
      if (active) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });
    if (location.hash !== "#" + name) {
      try {
        const method = currentViewName ? "pushState" : "replaceState";
        history[method](null, "", "#" + name);
      } catch (e) { /* 忽略 */ }
    }
    const root = $("#view-root");
    const view = views[name];
    try {
      view.render(root);
    } catch (e) {
      root.innerHTML = `<div class="empty-state"><p>渲染失败: ${esc(e.message)}</p></div>`;
      console.error(e);
    }
    initIcons(root);
    enhanceTables(root);
    updateContextBar(name);
    setNavGroupForView(name);
    closeMobileSidebar();
    currentViewName = name;
    setViewLoading(false);
    if (view.afterRender) view.afterRender();
  }

  /* ---------- 模块加载 ---------- */
  /* cache-busting：文件名后拼构建时间戳，确保每次会话强刷拉取最新模块，
     避免浏览器/服务端缓存导致「代码已改、页面仍跑旧逻辑」。 */
  const BUILD_TS = Date.now();
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src + (src.indexOf("?") >= 0 ? "&" : "?") + "t=" + BUILD_TS;
      s.onload = resolve;
      s.onerror = () => reject(new Error("加载失败: " + src));
      document.head.appendChild(s);
    });
  }

  /* 视图 → 依赖脚本；只在进入对应页面时加载 */
  const VIEW_MODULES = {
    knowledge: ["modules/xlsx-reader.js", "data/amz-knowledge.js", "data/amz-knowledge-sop.js", "modules/knowledge.js"],
    products: ["modules/xlsx-reader.js", "modules/xlsx-builder.js", "modules/product-archive.js", "modules/products.js"],
    "listing-mapping": ["modules/xlsx-reader.js", "modules/xlsx-builder.js", "modules/product-archive.js", "modules/listing-mapping.js"],
    category: ["modules/xlsx-reader.js", "modules/xlsx-builder.js", "modules/category.js", "vendor/echarts.min.js", "modules/category-compare.js"],
    "market-category": ["modules/xlsx-reader.js", "modules/xlsx-builder.js", "vendor/echarts.min.js", "modules/market-research.js"],
    "market-brand": ["modules/xlsx-reader.js", "modules/xlsx-builder.js", "vendor/echarts.min.js", "modules/market-research.js"],
    keywords: ["modules/keywords.js"],
    competitor: ["modules/xlsx-reader.js", "modules/xlsx-builder.js", "vendor/echarts.min.js", "modules/keyword-v3.js", "modules/competitor.js"],
    "competitor-library": ["modules/xlsx-reader.js", "modules/xlsx-builder.js", "vendor/echarts.min.js", "modules/keyword-v3.js", "modules/competitor.js"],
    returns: ["modules/xlsx-reader.js", "modules/xlsx-builder.js", "modules/returns.js"],
    "refund-calc": [
      "modules/xlsx-reader.js",
      "modules/xlsx-builder.js",
      "modules/product-archive.js",
      "modules/refund-calc-core.js",
      "modules/refund-calc-engine.js",
      "modules/refund-calc-export.js",
      "data/refund-calc-history.js",
      "vendor/echarts.min.js",
      "modules/refund-calc.js",
    ],
    profit: ["modules/xlsx-reader.js", "modules/xlsx-builder.js", "modules/profit.js"],
    listing: ["modules/xlsx-reader.js", "modules/xlsx-builder.js", "modules/product-archive.js", "modules/listing-copy-analysis.js", "modules/listing.js"],
    tmblacklist: ["modules/xlsx-reader.js", "modules/listing-copy-analysis.js", "modules/listing.js"],
    "aplus-image": ["modules/aplus-image.js"],
    title: ["modules/listing-copy-analysis.js", "modules/listing.js"],
    bullets: ["modules/listing-copy-analysis.js", "modules/listing.js"],
    description: ["modules/listing-copy-analysis.js", "modules/listing.js"],
    searchterms: ["modules/listing-copy-analysis.js", "modules/listing.js"],
    emails: ["modules/listing-copy-analysis.js", "modules/listing.js"],
    "promotion-overview": ["vendor/echarts.min.js", "modules/xlsx-reader.js", "modules/promotion-followup-merge.js", "modules/promotion-followup.js"],
    "promotion-daily-detail": ["vendor/echarts.min.js", "modules/xlsx-reader.js", "modules/xlsx-builder.js", "modules/promotion-followup-merge.js", "modules/promotion-followup.js"],
    "promotion-sku-detail": ["modules/xlsx-reader.js", "modules/promotion-sku-detail.js"],
    "promotion-daily-followup": ["vendor/echarts.min.js", "modules/xlsx-reader.js", "modules/xlsx-builder.js", "modules/promotion-followup-merge.js", "modules/promotion-followup.js"],
    "promotion-daily": ["vendor/echarts.min.js", "modules/xlsx-reader.js", "modules/promotion-followup-merge.js", "modules/promotion-followup.js"],
    adsbuilder: ["modules/ads.js"],
    adsdiagnosis: ["modules/ads.js"],
    adsdiagnosissop: ["modules/ads.js"],
    adsknowledge: ["modules/ads.js"],
    "inventory-model": ["modules/inventory-monitor.js"],
    "inventory-color": ["modules/inventory-monitor.js"],
    "inventory-sku": ["modules/inventory-monitor.js"],
    mcpapi: ["modules/mcpapi.js"],
  };
  const loadedScripts = new Set();
  const scriptLoads = {};
  const PARALLEL_MODULE_VIEWS = new Set(["competitor", "competitor-library"]);
  const SCRIPT_DEPENDENCIES = {
    "modules/keyword-v3.js": ["modules/xlsx-reader.js"],
    "modules/competitor.js": ["modules/xlsx-reader.js"],
  };

  function ensureScript(src) {
    if (loadedScripts.has(src)) return Promise.resolve();
    if (scriptLoads[src]) return scriptLoads[src];
    const prerequisites = (SCRIPT_DEPENDENCIES[src] || []).filter((dep) => !loadedScripts.has(dep));
    scriptLoads[src] = Promise.all(prerequisites.map(ensureScript))
      .then(() => loadScript(src))
      .then(() => loadedScripts.add(src))
      .catch((e) => {
        delete scriptLoads[src];
        throw e;
      });
    return scriptLoads[src];
  }

  async function ensureViewModule(name) {
    const deps = VIEW_MODULES[name];
    if (!deps) return;
    const missing = deps.filter((src) => !loadedScripts.has(src));
    if (PARALLEL_MODULE_VIEWS.has(name)) {
      await Promise.all(missing.map(ensureScript));
      return;
    }
    for (const src of missing) {
      await ensureScript(src);
    }
  }

  function preloadView(name) {
    name = VIEW_ALIASES[name] || name;
    if (!VIEW_MODULES[name]) return Promise.resolve();
    return ensureViewModule(name).catch(() => {});
  }

  /* ---------- 初始化 ---------- */
  async function init() {
    $$(".nav-item").forEach((b) => {
      b.addEventListener("click", () => switchView(b.dataset.view));
    });

    // 一次性渲染静态侧边栏图标
    initIcons();

    // 导航分组折叠/展开（记忆展开状态）
    initNavGroups();

    // 侧边栏收起/展开（记忆状态）
    initSidebar();

    initDynamicTableEnhancement();

    // hash 路由：支持直接访问 #category / #keywords / #competitor / #returns / #listing / #ads
    window.addEventListener("hashchange", () => {
      const requested = location.hash.replace("#", "");
      const name = VIEW_ALIASES[requested] || requested;
      if (views[name] || VIEW_MODULES[name]) switchView(name);
    });

    const requestedInitial = location.hash.replace("#", "");
    const initial = VIEW_ALIASES[requestedInitial] || requestedInitial;
    const fallbackView = window.__INVENTORY_SNAPSHOT_MODE__ ? "inventory-model" : "category";
    await switchView(views[initial] || VIEW_MODULES[initial] ? initial : fallbackView);
    refreshServiceStatus();
    refreshWorkspacePath();
    setInterval(refreshServiceStatus, 15000);
  }

  /* 侧边栏收起/展开，状态存 localStorage */
  function initSidebar() {
    const shell = document.querySelector(".app-shell");
    const sidebar = document.querySelector("#sidebar");
    const collapseBtn = document.querySelector("#sidebar-collapse-btn");
    const expandBtn = document.querySelector("#sidebar-expand-btn");
    const overlay = document.querySelector("#sidebar-overlay");
    const resizer = document.querySelector("#sidebar-resizer");
    if (!shell || !collapseBtn || !expandBtn) return;

    const mq = window.matchMedia(MOBILE_QUERY);
    const MIN_WIDTH = 200;
    const MAX_WIDTH = 280;
    const DEFAULT_WIDTH = 260;

    const clampWidth = (v) => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, v));

    function getSavedWidth() {
      try {
        const v = parseInt(localStorage.getItem("wb.sidebarWidth"), 10);
        if (Number.isFinite(v)) return clampWidth(v);
      } catch (e) { /* 忽略 */ }
      return DEFAULT_WIDTH;
    }

    function applyWidth() {
      if (!sidebar) return;
      if (mq.matches || shell.classList.contains("sidebar-collapsed")) {
        sidebar.style.width = "";
      } else {
        sidebar.style.width = getSavedWidth() + "px";
      }
    }

    const apply = (collapsed) => {
      shell.classList.toggle("sidebar-collapsed", collapsed);
      if (mq.matches) {
        // 小屏使用抽屉：默认收起，展开按钮常驻
        shell.classList.toggle("sidebar-open", !collapsed);
        collapseBtn.hidden = false;
        expandBtn.hidden = false;
        if (overlay) overlay.hidden = collapsed;
      } else {
        shell.classList.remove("sidebar-open");
        collapseBtn.hidden = collapsed;
        expandBtn.hidden = !collapsed;
        if (overlay) overlay.hidden = true;
        try {
          localStorage.setItem("wb.sidebar", collapsed ? "1" : "0");
        } catch (e) { /* 忽略 */ }
      }
      applyWidth();
    };

    if (resizer) {
      let startX = 0;
      let startWidth = 0;
      const onMove = (e) => {
        if (!sidebar) return;
        const next = clampWidth(startWidth + (e.clientX - startX));
        sidebar.style.width = next + "px";
      };
      const onUp = () => {
        document.body.classList.remove("sidebar-resizing");
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        try {
          const current = sidebar ? parseInt(sidebar.style.width, 10) : 0;
          localStorage.setItem("wb.sidebarWidth", String(Number.isFinite(current) ? clampWidth(current) : DEFAULT_WIDTH));
        } catch (e) { /* 忽略 */ }
        applyWidth();
      };
      resizer.addEventListener("pointerdown", (e) => {
        if (mq.matches || shell.classList.contains("sidebar-collapsed")) return;
        e.preventDefault();
        startX = e.clientX;
        startWidth = sidebar ? sidebar.getBoundingClientRect().width : DEFAULT_WIDTH;
        document.body.classList.add("sidebar-resizing");
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      });
      resizer.addEventListener("keydown", (e) => {
        if (mq.matches || shell.classList.contains("sidebar-collapsed")) return;
        const saved = getSavedWidth();
        let next = null;
        if (e.key === "ArrowLeft") next = saved - 16;
        else if (e.key === "ArrowRight") next = saved + 16;
        else if (e.key === "Home") next = MIN_WIDTH;
        else if (e.key === "End") next = MAX_WIDTH;
        if (next == null) return;
        e.preventDefault();
        next = clampWidth(next);
        if (sidebar) sidebar.style.width = next + "px";
        try {
          localStorage.setItem("wb.sidebarWidth", String(next));
        } catch (err) { /* 忽略 */ }
      });
    }

    // 恢复上次状态
    let saved = "0";
    try {
      saved = localStorage.getItem("wb.sidebar") || "0";
    } catch (e) { /* 忽略 */ }
    apply(mq.matches ? true : saved === "1");

    collapseBtn.addEventListener("click", () => apply(true));
    expandBtn.addEventListener("click", () => apply(false));
    if (overlay) overlay.addEventListener("click", () => apply(true));
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", (e) => apply(e.matches ? true : saved === "1"));
    }
  }

  function persistNavGroupState() {
    const state = {};
    $$(".nav-group").forEach((group) => {
      state[group.dataset.group] = group.getAttribute("aria-expanded") === "true";
    });
    try {
      localStorage.setItem("wb.navGroups", JSON.stringify(state));
    } catch (e) { /* 忽略 */ }
  }

  function setNavGroupForView(name) {
    const navName = NAV_PARENT_VIEWS[name] || name;
    const item = document.querySelector(`.nav-item[data-view="${navName}"]`);
    const groupBox = item?.closest(".nav-group-items");
    const group = groupBox?.previousElementSibling?.classList.contains("nav-group")
      ? groupBox.previousElementSibling
      : null;
    if (!group) return;
    openNavGroup = group.dataset.group;
    $$(".nav-group").forEach((candidate) => {
      candidate.setAttribute("aria-expanded", candidate === group ? "true" : "false");
    });
    persistNavGroupState();
  }

  /* 导航分组单开：当前页面所在组优先展开 */
  function initNavGroups() {
    const groups = $$(".nav-group");
    if (!groups.length) return;
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem("wb.navGroups") || "{}");
    } catch (e) {
      saved = {};
    }
    openNavGroup = Object.keys(saved).find((key) => saved[key] === true) || null;
    groups.forEach((group) => {
      const expanded = openNavGroup ? group.dataset.group === openNavGroup : false;
      group.setAttribute("aria-expanded", expanded ? "true" : "false");
      group.addEventListener("click", () => {
        const isOpen = group.getAttribute("aria-expanded") === "true";
        openNavGroup = isOpen ? null : group.dataset.group;
        groups.forEach((candidate) => {
          candidate.setAttribute("aria-expanded", candidate === group && !isOpen ? "true" : "false");
        });
        persistNavGroupState();
      });
    });
  }


  document.addEventListener("DOMContentLoaded", init);
})();
