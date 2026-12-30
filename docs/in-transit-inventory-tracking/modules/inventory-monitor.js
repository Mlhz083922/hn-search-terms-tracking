/* ============================================================
   库存监控
   - 型号细化 / 花色细化 / SKU细化
   - 库存范围: 国内在仓、国内在途采购、FBA总库存、FBA在途
   - 在途明细: 发货/采购时间、预计到国内仓/FBA时间
   ============================================================ */

(function () {
  "use strict";

  const W = window.Workbench;
  const esc = W.esc;
  const fmtNum = W.fmtNum;
  const dataCache = new Map();
  const SNAPSHOT_MODE = window.__INVENTORY_SNAPSHOT_MODE__ === true;
  const INVENTORY_TEAM_LINK = "https://Mlhz083922.github.io/hn-search-terms-tracking/in-transit-inventory-tracking/";
  const snapshotDetailsCache = new Map();
  const FBA_LEAD_STORAGE = "wb.inventoryFbaLeadRules";
  const FBA_LEAD_RULE_VERSION = 2;
  const FBA_LEAD_RULE_FALLBACK_DAYS = 35;
  const FBA_LEAD_RULE_ROWS = [
    { site: "CA", mode: "海运", days: 35 },
    { site: "CA", mode: "空运", days: 19 },
    { site: "DE", mode: "海运", days: 42 },
    { site: "DE", mode: "卡航", days: 29 },
    { site: "DE", mode: "空运", days: 17 },
    { site: "GB", mode: "海运", days: 51 },
    { site: "GB", mode: "卡航", days: 33 },
    { site: "GB", mode: "空运", days: 14 },
    { site: "US", mode: "空运", days: 15 },
    { site: "US", mode: "海运-美森", days: 27 },
    { site: "US", mode: "海运-其他", days: 36 },
  ];
  const DEFAULT_FBA_LEAD_RULES = Object.fromEntries(
    FBA_LEAD_RULE_ROWS.map((row) => [[row.site, row.mode].join("|"), row.days]),
  );
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function loadSnapshotDetails(siteValue) {
    const site = text(siteValue).toUpperCase() || "US";
    if (!snapshotDetailsCache.has(site)) {
      const promise = (async () => {
        const url = new URL(`snapshot-details-${site}.json.gz`, location.href);
        if (window.__INVENTORY_SNAPSHOT_VERSION__) {
          url.searchParams.set("v", window.__INVENTORY_SNAPSHOT_VERSION__);
        }
        const response = await fetch(url);
        if (!response.ok) throw new Error("团队库存明细读取失败");
        const buffer = await response.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const stream = bytes[0] === 0x1f && bytes[1] === 0x8b
          ? new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))
          : new Blob([bytes]).stream();
        return JSON.parse(await new Response(stream).text());
      })().catch((error) => {
        snapshotDetailsCache.delete(site);
        throw error;
      });
      snapshotDetailsCache.set(site, promise);
    }
    return snapshotDetailsCache.get(site);
  }

  function normalizeFbaLeadSite(value) {
    const site = text(value).toUpperCase();
    return site === "UK" ? "GB" : site;
  }

  function normalizeFbaLeadRules(value) {
    const source = value && typeof value === "object" && value.rules && typeof value.rules === "object"
      ? value.rules
      : value && typeof value === "object" && !Array.isArray(value)
        ? value
        : {};
    const rules = {};
    FBA_LEAD_RULE_ROWS.forEach((row) => {
      const key = [row.site, row.mode].join("|");
      const days = Math.round(Number(source[key]));
      rules[key] = Number.isFinite(days) && days > 0
        ? Math.min(180, days)
        : row.days;
    });
    return {
      version: FBA_LEAD_RULE_VERSION,
      rules,
    };
  }

  function readFbaLeadRules() {
    try {
      const parsed = JSON.parse(localStorage.getItem(FBA_LEAD_STORAGE) || "{}");
      return normalizeFbaLeadRules(parsed).rules;
    } catch {
      return { ...DEFAULT_FBA_LEAD_RULES };
    }
  }

  function writeFbaLeadRules(value) {
    const config = normalizeFbaLeadRules(value);
    try {
      localStorage.setItem(FBA_LEAD_STORAGE, JSON.stringify(config));
    } catch {
      /* 忽略存储失败 */
    }
    return config;
  }

  const FBA_SHIPPING_MODE_LABELS = {
    HYMSZB: "海运美森正班",
    HYPC: "海运普船",
    KH: "卡航",
    TL: "铁运",
    KD: "快递",
    HYMSJB: "海运美森加班",
    HYKC: "海运快船",
    KYM: "空运慢线",
    KYK: "空运快线",
    HYMC: "海运慢船",
    USKD: "US快递",
    USKY: "US空运",
    USHYMS: "US海运美森正班",
    USHYHD: "US海运合德以星",
    USHYPC: "US海运普船",
    CAKD: "CA快递",
    CAKY: "CA空运慢线",
    CAHYKC: "CA海运快船",
    CAHYMC: "CA海运慢船",
    DEKY: "DE空运",
    DEKH: "DE卡航",
    DETY: "DE铁运",
    DEHY: "DE海运",
    GBKY: "GB空运",
    GBKH: "GB卡航",
    GBTY: "GB铁路",
    GBHYKC: "GB海运快船",
    GBHYPC: "GB海运普船",
  };

  function fbaShippingModeKind(mode) {
    const value = text(mode).toUpperCase();
    if (!value) return "";
    if (/空运/.test(value) || value.includes("KY")) return "空运";
    if (/海运/.test(value) || value.includes("HY")) return "海运";
    if (/卡航/.test(value) || value.includes("KH")) return "卡航";
    if (/铁运|铁路/.test(value) || value.includes("TL")) return "铁运";
    if (/快递/.test(value) || value.includes("KD")) return "快递";
    return value;
  }

  function fbaShippingModeLabel(mode) {
    const value = text(mode).toUpperCase();
    return FBA_SHIPPING_MODE_LABELS[value] || fbaShippingModeKind(value) || value;
  }

  function fbaShipmentSite(shipment) {
    const direct = normalizeFbaLeadSite(shipment && shipment.site);
    if (direct) return direct;
    const shopMatch = text(shipment && shipment.shop).match(/[-_](US|CA|DE|UK|GB)$/i);
    if (shopMatch) return normalizeFbaLeadSite(shopMatch[1]);
    for (const item of shipment && Array.isArray(shipment.items) ? shipment.items : []) {
      const site = normalizeFbaLeadSite(item && item.site) || fbaItemSite(item);
      if (site) return normalizeFbaLeadSite(site);
    }
    return "";
  }

  function fbaLeadRuleCategory(siteValue, shippingMode, shippingModeLabelValue) {
    const site = normalizeFbaLeadSite(siteValue);
    const mode = [shippingMode, shippingModeLabelValue].map(text).join(" ");
    const kind = fbaShippingModeKind(mode);
    if (site === "US") {
      if (kind === "空运") return "空运";
      if (kind === "海运" && /(美森|HYMS|MSZB|MSJB)/i.test(mode)) return "海运-美森";
      return "海运-其他";
    }
    if (site === "CA") return kind === "空运" ? "空运" : "海运";
    if (site === "DE") {
      if (kind === "空运") return "空运";
      if (kind === "卡航") return "卡航";
      return "海运";
    }
    if (site === "GB") {
      if (kind === "空运") return "空运";
      if (kind === "卡航") return "卡航";
      return "海运";
    }
    return "";
  }

  function fbaLeadDays(shipment) {
    const site = fbaShipmentSite(shipment);
    const category = fbaLeadRuleCategory(
      site,
      shipment && shipment.shippingMode,
      shipment && shipment.shippingModeLabel,
    );
    const key = site && category ? [site, category].join("|") : "";
    const rules = readFbaLeadRules();
    const days = Number(rules[key] || DEFAULT_FBA_LEAD_RULES[key]);
    return Number.isFinite(days) && days > 0 ? days : FBA_LEAD_RULE_FALLBACK_DAYS;
  }

  function addDaysToDateTime(dateTime, days) {
    const parsed = new Date(String(dateTime || "").replace(" ", "T") + "Z");
    if (Number.isNaN(parsed.getTime())) return "";
    parsed.setUTCDate(parsed.getUTCDate() + days);
    return parsed.toISOString().slice(0, 10);
  }

  function fbaShippedAt(shipment) {
    const status = text(shipment && shipment.status);
    const salesProcessingTime = text(shipment && shipment.salesProcessingTime);
    const auditAt = text(shipment && shipment.auditAt);
    if (status === "有渠道" && !salesProcessingTime && auditAt) return auditAt;
    return text(shipment && shipment.shippedAt);
  }

  function fbaTracking(shipment) {
    const tracking = shipment && shipment.logisticsTracking;
    return tracking && typeof tracking === "object" ? tracking : null;
  }

  function fbaFallbackEtaDate(shipment) {
    const days = fbaLeadDays(shipment);
    const shippedAt = fbaShippedAt(shipment);
    return shippedAt ? addDaysToDateTime(shippedAt, days) : "";
  }

  function sortedCountEntries(counts, key) {
    return Object.entries(counts && typeof counts === "object" ? counts : {})
      .map(([label, count]) => ({ [key]: text(label), count: Number(count) || 0 }))
      .filter((entry) => entry[key] && entry.count > 0)
      .sort((a, b) => (
        b.count - a.count
        || text(a[key]).localeCompare(text(b[key]), "zh-CN", { numeric: true })
      ));
  }

  function fbaTrackingStatusEntries(shipment) {
    const tracking = fbaTracking(shipment);
    if (!tracking) return [];
    const entries = sortedCountEntries(tracking.statusCounts, "label");
    const rowCount = Number(tracking.rowCount) || 0;
    const assignedCount = entries.reduce((sum, entry) => sum + entry.count, 0);
    const missingCount = Math.max(0, rowCount - assignedCount);
    if (missingCount) {
      const pending = entries.find((entry) => entry.label === "待补充");
      if (pending) pending.count += missingCount;
      else entries.push({ label: "待补充", count: missingCount });
      entries.sort((a, b) => (
        b.count - a.count
        || text(a.label).localeCompare(text(b.label), "zh-CN", { numeric: true })
      ));
    }
    return entries;
  }

  function fbaEta(shipment) {
    const days = fbaLeadDays(shipment);
    const fallbackDate = fbaFallbackEtaDate(shipment);
    const tracking = fbaTracking(shipment);
    const byDate = new Map();
    const addDate = (date, count, source) => {
      const normalized = text(date).slice(0, 10);
      const amount = Number(count) || 0;
      if (!normalized || amount <= 0) return;
      if (!byDate.has(normalized)) {
        byDate.set(normalized, {
          date: normalized,
          count: 0,
          trackingCount: 0,
          defaultCount: 0,
        });
      }
      const entry = byDate.get(normalized);
      entry.count += amount;
      if (source === "tracking") entry.trackingCount += amount;
      else entry.defaultCount += amount;
    };
    if (tracking && Number(tracking.rowCount) > 0) {
      sortedCountEntries(tracking.etaCounts, "date").forEach((entry) => {
        addDate(entry.date, entry.count, "tracking");
      });
      const missingEtaCount = Math.max(0, Number(tracking.missingEtaCount) || 0);
      if (missingEtaCount && fallbackDate) addDate(fallbackDate, missingEtaCount, "default");
    } else if (fallbackDate) {
      addDate(fallbackDate, 1, "default");
    }
    const entries = Array.from(byDate.values()).sort((a, b) => (
      b.count - a.count
      || text(a.date).localeCompare(text(b.date))
    ));
    const dates = entries.map((entry) => entry.date).filter(Boolean).sort();
    return {
      start: dates[0] || "",
      end: dates[dates.length - 1] || "",
      days,
      fallbackDate,
      entries,
      primary: entries[0] || null,
    };
  }

  function dateDayNumber(value) {
    const match = text(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return null;
    const day = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86400000;
    return Number.isFinite(day) ? Math.floor(day) : null;
  }

  function fbaLeadRowInfo(shipment, row, ruleDays) {
    const shippedDay = dateDayNumber(fbaShippedAt(shipment));
    if (shippedDay == null) return null;
    const candidates = [
      [text(row && row.deliveredAt), "delivered"],
      [text(row && row.eta), "expected"],
      [text(fbaFallbackEtaDate(shipment)), "default"],
    ];
    for (const [date, source] of candidates) {
      const targetDay = dateDayNumber(date);
      if (targetDay == null) continue;
      const days = targetDay - shippedDay;
      if (days < 0) continue;
      return {
        days,
        date: date.slice(0, 10),
        source,
        exceedsRule: days > ruleDays,
      };
    }
    return null;
  }

  function fbaLeadInfo(shipment) {
    const ruleDays = fbaLeadDays(shipment);
    const tracking = fbaTracking(shipment);
    const trackingRows = Array.isArray(tracking && tracking.shipments) ? tracking.shipments : [];
    const rows = trackingRows.length ? trackingRows : [null];
    const grouped = new Map();
    rows.forEach((row) => {
      const info = fbaLeadRowInfo(shipment, row, ruleDays);
      if (!info) return;
      if (!grouped.has(info.days)) {
        grouped.set(info.days, {
          days: info.days,
          count: 0,
          deliveredCount: 0,
          expectedCount: 0,
          defaultCount: 0,
          exceedsRule: info.exceedsRule,
        });
      }
      const entry = grouped.get(info.days);
      entry.count += 1;
      if (info.source === "delivered") entry.deliveredCount += 1;
      else if (info.source === "expected") entry.expectedCount += 1;
      else entry.defaultCount += 1;
    });
    const entries = Array.from(grouped.values()).sort((a, b) => (
      b.count - a.count
      || a.days - b.days
    ));
    const maxDays = entries.reduce((max, entry) => Math.max(max, entry.days), 0);
    return {
      ruleDays,
      entries,
      maxDays,
      abnormal: entries.length > 0 && maxDays > ruleDays,
    };
  }

  function fbaItemQty(item) {
    return num(item.packingQty)
      || num(item.labelQty)
      || num(item.pickingQty)
      || num(item.applyQty);
  }

  function isCancelledFbaShipment(shipment) {
    return /被打回|作废|取消/.test(text(shipment && shipment.status));
  }

  function fbaItemSite(item) {
    let team = item && item.team;
    if (typeof team === "string") {
      try {
        team = JSON.parse(team);
      } catch {
        team = String(team || "").split(",").map((value) => value.trim()).filter(Boolean);
      }
    }
    const codes = Array.isArray(team)
      ? team
      : team && typeof team === "object"
        ? Object.keys(team)
        : [];
    for (const code of codes) {
      const match = String(code || "").match(/[-_]((US|CA|DE|UK|GB))$/i);
      if (match) return match[1].toUpperCase() === "GB" ? "UK" : match[1].toUpperCase();
      if (/^ZY_[A-Z0-9]+_EU$/i.test(String(code || "").trim())) return "DE";
    }
    const site = text(item && item.site).toUpperCase();
    return site === "GB" ? "UK" : site || "待确认";
  }

  const SCOPES = {
    "inventory-model": {
      title: "型号细化",
      desc: "关注 HN运营组产品，并纳入尚未上架但已有国内采购在途的新型号。",
    },
    "inventory-color": {
      title: "花色细化",
      desc: "关注 HN运营组已建档花色；尚未上架的新品以“待上架”展示采购在途。",
    },
    "inventory-sku": {
      title: "SKU细化",
      desc: "展开 HN运营组产品的 SKU库存；尚无 SKU 的新品展示为“SKU待生成”。",
    },
  };

  function num(value) {
    const parsed = Number(String(value == null ? "" : value).replace(/[^0-9.-]/g, ""));
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function text(value) {
    return String(value == null ? "" : value).trim();
  }

  function normalizeColor(value) {
    const valueText = text(value);
    if (!valueText) return "";
    const match = valueText.match(/^(.+)_(?:[^_]+)$/);
    return match ? match[1] : valueText;
  }

  function minDate(current, next) {
    const value = text(next);
    if (!value || value === "-") return current || "";
    if (!current || value < current) return value;
    return current;
  }

  function maxDate(current, next) {
    const value = text(next);
    if (!value || value === "-") return current || "";
    if (!current || value > current) return value;
    return current;
  }

  function dateRange(start, end) {
    if (!start && !end) return "-";
    if (start && end && start !== end) return `${start.slice(0, 10)} ~ ${end.slice(0, 10)}`;
    return String(start || end).slice(0, 10);
  }

  function shanghaiDate(value) {
    const parsed = new Date(value || Date.now());
    if (Number.isNaN(parsed.getTime())) return "";
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(parsed);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  }

  function inventorySnapshotStale(data) {
    const snapshotDate = data && data.updatedAt ? shanghaiDate(data.updatedAt) : "";
    return !snapshotDate || snapshotDate !== shanghaiDate(Date.now());
  }

  function dateOnly(value) {
    return String(value || "").slice(0, 10);
  }

  function shanghaiCutoff(days) {
    const count = Number(days);
    if (!Number.isFinite(count) || count <= 0) return "";
    const today = shanghaiDate(Date.now());
    const date = new Date(`${today}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - count + 1);
    return date.toISOString().slice(0, 10);
  }

  function categoryLeaf(value) {
    const parts = text(value).split(/[>＞/／-]/).map((part) => part.trim()).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : "";
  }

  function joinedValues(values) {
    const list = Array.from(values || []).map((value) => text(value)).filter(Boolean);
    return list.slice(0, 4).join(" / ") + (list.length > 4 ? ` +${list.length - 4}` : "");
  }

  function mostFrequentValue(values) {
    const counts = new Map();
    Array.from(values || []).forEach((raw) => {
      text(raw).split(/\s+\/\s+/).forEach((part) => {
        const value = text(part);
        if (!value) return;
        counts.set(value, (counts.get(value) || 0) + 1);
      });
    });
    let selected = "";
    let selectedCount = 0;
    counts.forEach((count, value) => {
      if (count > selectedCount) {
        selected = value;
        selectedCount = count;
      }
    });
    return selected;
  }

  function statusTag(status) {
    const value = text(status) || "待补充";
    let cls = "blue";
    if (/重点推广|正常销售/.test(value)) cls = "green";
    else if (/新品/.test(value)) cls = "blue";
    else if (/清仓/.test(value)) cls = "red";
    else if (/暂停/.test(value)) cls = "amber";
    return `<span class="tag ${cls}">${esc(value)}</span>`;
  }

  function fbaStatusInfo(item) {
    const rawStatus = text(item.status)
      || (item.recordState === "completed" ? "已完成" : "有渠道");
    const status = rawStatus === "状态待核对" ? "OA状态待核对" : rawStatus;
    const lead = fbaLeadInfo(item);
    const overdue = lead.abnormal;
    const statusHint = /^(?:OA)?状态待核对$/.test(status)
      ? "该调拨单曾为 OA 在途单，本次 OA 刷新未返回，无法确认最新 OA 状态。"
      : "";
    return {
      status,
      overdue,
      note: overdue ? "时效异常" : "",
      anomalyDetail: overdue ? `最长时效 ${lead.maxDays} 天，超过全局规则 ${lead.ruleDays} 天` : "",
      statusHint,
    };
  }

  function fbaStatusTag(info) {
    const cls = info.overdue ? "red" : info.status === "已完成" ? "green" : "blue";
    const title = [info.statusHint, info.anomalyDetail].filter(Boolean).join("\n");
    return `<span class="tag ${cls}"${title ? ` title="${esc(title)}"` : ""}>${esc(info.status)}</span>`;
  }

  function fbaTrackingTooltip(shipment, mode) {
    const tracking = fbaTracking(shipment);
    const rows = Array.isArray(tracking && tracking.shipments) ? tracking.shipments : [];
    if (mode === "lead") {
      const lead = fbaLeadInfo(shipment);
      if (!rows.length) {
        return lead.entries.length
          ? `无追踪记录，按全局规则 ${lead.ruleDays} 天估算`
          : "实际发货时间待补充，无法计算时效";
      }
      return rows.map((row, index) => {
        const shipmentId = text(row.shipmentId) || "shipmentID 待补充";
        const info = fbaLeadRowInfo(shipment, row, lead.ruleDays);
        if (!info) return `${index + 1}. ${shipmentId} · 实际发货时间待补充`;
        const sourceLabel = info.source === "delivered"
          ? "已妥投"
          : info.source === "expected"
            ? "预计"
            : "默认";
        const over = info.exceedsRule ? `，超过规则 ${lead.ruleDays} 天` : "";
        return `${index + 1}. ${shipmentId} · ${sourceLabel} ${info.days} 天（${info.date}${over}）`;
      }).join("\n");
    }
    if (!rows.length) {
      const fallback = fbaFallbackEtaDate(shipment);
      if (mode === "eta" && fallback) return `无追踪记录，按默认时效估算：${fallback}`;
      return "该调拨单暂无追踪记录";
    }
    const fallback = fbaFallbackEtaDate(shipment);
    return rows.map((row, index) => {
      const shipmentId = text(row.shipmentId) || "shipmentID 待补充";
      if (mode === "eta") {
        const eta = text(row.eta) || (fallback ? `${fallback}（默认）` : "待补充");
        const overdue = text(row.overdue) && text(row.overdue) !== "否"
          ? ` · 是否超时 ${text(row.overdue)}`
          : "";
        return `${index + 1}. ${shipmentId} · ${eta}${overdue}`;
      }
      return `${index + 1}. ${shipmentId} · ${text(row.status) || text(row.state) || "待补充"}`;
    }).join("\n");
  }

  function fbaLeadCell(shipment) {
    const lead = fbaLeadInfo(shipment);
    if (!lead.entries.length) return `<span class="pf-na">-</span>`;
    const showCount = lead.entries.length > 1;
    return `
      <div class="inventory-value-stack inventory-eta-stack" title="${esc(fbaTrackingTooltip(shipment, "lead"))}">
        ${lead.entries.map((entry, index) => `
          <span class="${index === 0 ? "inventory-value-primary" : "inventory-value-minor"}${entry.exceedsRule ? " inventory-value-overdue" : ""}">
            ${esc(fmtNum(entry.days, 0))} 天${showCount ? `（${esc(fmtNum(entry.count, 0))}）` : ""}
          </span>
        `).join("")}
      </div>
    `;
  }

  function fbaTrackingStatusCell(shipment) {
    const entries = fbaTrackingStatusEntries(shipment);
    if (!entries.length) {
      return `<span class="inventory-tracking-empty" title="${esc(fbaTrackingTooltip(shipment, "status"))}">暂无追踪</span>`;
    }
    const showCount = entries.length > 1;
    const visibleEntries = showCount ? entries : entries.slice(0, 1);
    return `
      <div class="inventory-value-stack" title="${esc(fbaTrackingTooltip(shipment, "status"))}">
        ${visibleEntries.map((entry, index) => `
          <span class="${index === 0 ? "inventory-value-primary" : "inventory-value-minor"}">
            ${esc(entry.label)}${showCount ? `（${esc(fmtNum(entry.count, 0))}）` : ""}
          </span>
        `).join("")}
      </div>
    `;
  }

  function fbaEtaCell(shipment) {
    const eta = fbaEta(shipment);
    if (!eta.entries.length) return `<span class="pf-na">-</span>`;
    const showCount = eta.entries.length > 1;
    return `
      <div class="inventory-value-stack inventory-eta-stack" title="${esc(fbaTrackingTooltip(shipment, "eta"))}">
        ${eta.entries.map((entry, index) => `
          <span class="${index === 0 ? "inventory-value-primary" : "inventory-value-minor"}">
            ${esc(entry.date)}${showCount ? `（${esc(fmtNum(entry.count, 0))}）` : ""}
          </span>
        `).join("")}
      </div>
    `;
  }

  async function loadData(force, date) {
    const key = date || "latest";
    if (!dataCache.has(key) || force) {
      const params = new URLSearchParams();
      if (date) params.set("date", date);
      params.set("t", String(Date.now()));
      const path = "/api/inventory-monitor?" + params.toString();
      dataCache.set(key, W.api(path).catch((error) => {
        dataCache.delete(key);
        throw error;
      }));
    }
    return dataCache.get(key);
  }

  function buildPurchaseIndex(rows) {
    const byModel = new Map();
    (rows || []).forEach((row) => {
      const model = text(row.spu);
      if (!model) return;
      const site = text(row.site) || "待确认";
      const key = [site, model].join("|").toLowerCase();
      if (!byModel.has(key)) {
        byModel.set(key, {
          model,
          site,
          key,
          qty: 0,
          batchCount: 0,
          earliestPurchase: "",
          earliestArrival: "",
          latestArrival: "",
          rows: [],
        });
      }
      const item = byModel.get(key);
      const qty = row.recordState === "completed" ? 0 : num(row.inTransitQty);
      item.qty += qty;
      if (qty > 0) item.batchCount += 1;
      if (qty <= 0) {
        item.rows.push(row);
        return;
      }
      item.earliestPurchase = minDate(item.earliestPurchase, row.sendTime && row.sendTime !== "-" ? row.sendTime : row.orderTime);
      item.earliestArrival = minDate(item.earliestArrival, row.expectedWarehouseTime);
      item.latestArrival = maxDate(item.latestArrival, row.expectedWarehouseTime);
      item.rows.push(row);
    });
    return byModel;
  }

  function purchaseForModel(index, model, site) {
    return index.get([text(site) || "待确认", text(model)].join("|").toLowerCase()) || {
      qty: 0,
      batchCount: 0,
      earliestPurchase: "",
      earliestArrival: "",
      latestArrival: "",
      rows: [],
    };
  }

  function buildModelRows(data) {
    const purchaseIndex = buildPurchaseIndex(data.purchaseInTransit);
    const groups = new Map();
    (data.colors || []).forEach((row) => {
      const model = text(row.model);
      if (!model) return;
      const site = text(row.site) || "待确认";
      const key = [site, model].join("|").toLowerCase();
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          model,
          site,
          colors: new Set(),
          accounts: new Set(),
          sites: new Set(),
          statuses: [],
          salesSet: new Set(),
          categorySet: new Set(),
          planTimeSet: new Set(),
          domesticInWarehouse: 0,
          domesticInTransit: 0,
          fbaInWarehouse: 0,
          fbaInTransit: 0,
          fbaShippedAt: "",
          fbaEtaStart: "",
          fbaEtaEnd: "",
          fbaShipmentCount: 0,
        });
      }
      const group = groups.get(key);
      group.colors.add(text(row.color));
      group.accounts.add(text(row.account));
      group.sites.add(text(row.site));
      group.statuses.push(text(row.status));
      group.salesSet.add(text(row.sales));
      group.categorySet.add(categoryLeaf(row.category));
      group.planTimeSet.add(text(row.planTime));
      group.domesticInWarehouse += num(row.domesticInWarehouse);
      group.domesticInTransit += num(row.domesticInTransit);
      group.fbaInWarehouse += num(row.fbaInWarehouse);
      group.fbaInTransit += num(row.fbaInTransit);
      group.fbaShippedAt = minDate(group.fbaShippedAt, row.fbaShippedAt);
      group.fbaEtaStart = minDate(group.fbaEtaStart, row.fbaEtaStart);
      group.fbaEtaEnd = maxDate(group.fbaEtaEnd, row.fbaEtaEnd);
    });

    (data.fbaShipments || []).forEach((shipment) => {
      if (isCancelledFbaShipment(shipment)) return;
      (shipment.items || []).forEach((item) => {
        const itemModel = text(item.model || item.sku).split(/[-_]/)[0];
        if (!itemModel) return;
        const itemSite = fbaItemSite(item);
        const itemKey = [itemSite, itemModel].join("|").toLowerCase();
        if (!groups.has(itemKey)) {
          groups.set(itemKey, {
            key: itemKey,
            model: itemModel,
            site: itemSite,
            colors: new Set(),
            accounts: new Set(),
            sites: new Set(),
            statuses: [shipment.recordState === "completed" ? "FBA已完结" : "FBA在途"],
            salesSet: new Set(),
            categorySet: new Set(),
            planTimeSet: new Set(),
            domesticInWarehouse: 0,
            domesticInTransit: 0,
            fbaInWarehouse: 0,
            fbaInTransit: 0,
            fbaShippedAt: "",
            fbaEtaStart: "",
            fbaEtaEnd: "",
            fbaShipmentCount: 0,
            snapshotFbaInTransit: 0,
          });
        }
        const group = groups.get(itemKey);
        const eta = fbaEta(shipment);
        if (!shipment.recordState || shipment.recordState === "in_transit") {
          group.fbaShippedAt = minDate(group.fbaShippedAt, fbaShippedAt(shipment));
          group.fbaEtaStart = minDate(group.fbaEtaStart, eta.start);
          group.fbaEtaEnd = maxDate(group.fbaEtaEnd, eta.end);
          if (shipment.groupId) {
            group.fbaShipmentIds = group.fbaShipmentIds || new Set();
            group.fbaShipmentIds.add(shipment.groupId);
          }
        }
      });
    });

    purchaseIndex.forEach((purchase) => {
      const key = [purchase.site || "待确认", purchase.model].join("|").toLowerCase();
      if (groups.has(key)) return;
      const related = Array.from(groups.values()).filter((group) => group.model === purchase.model);
      const archiveStatuses = [];
      const archiveSales = new Set();
      const archiveCategories = new Set();
      const archivePlanTimes = new Set();
      related.forEach((group) => {
        group.statuses.forEach((value) => archiveStatuses.push(value));
        group.salesSet.forEach((value) => archiveSales.add(value));
        group.categorySet.forEach((value) => archiveCategories.add(value));
        group.planTimeSet.forEach((value) => archivePlanTimes.add(value));
      });
      groups.set(key, {
        key,
        model: purchase.model,
        site: purchase.site || "待确认",
        colors: new Set(),
        accounts: new Set(),
        sites: new Set(),
        statuses: archiveStatuses.length ? archiveStatuses : ["新品待上架"],
        salesSet: archiveSales.size ? archiveSales : new Set(["未上架"]),
        categorySet: archiveCategories,
        planTimeSet: archivePlanTimes,
        domesticInWarehouse: 0,
        domesticInTransit: 0,
        fbaInWarehouse: 0,
        fbaInTransit: 0,
        fbaShippedAt: "",
        fbaEtaStart: "",
        fbaEtaEnd: "",
        fbaShipmentCount: 0,
        snapshotFbaInTransit: 0,
        purchaseOnly: true,
      });
    });

    return Array.from(groups.values()).map((group) => {
      const purchase = purchaseForModel(purchaseIndex, group.model, group.site);
      purchase.rows.forEach((row) => {
        group.categorySet.add(categoryLeaf(row.categoryLevelStr));
        group.planTimeSet.add(text(row.planTime));
      });
      const fbaInTransit = num(group.fbaInTransit);
      const domesticInTransit = Math.max(num(group.domesticInTransit), purchase.qty);
      return {
        ...group,
        colorCount: group.colors.size,
        accountCount: group.accounts.size,
        siteCount: group.sites.size,
        status: mostFrequentValue(group.statuses),
        salesText: joinedValues(group.salesSet),
        categoryText: joinedValues(group.categorySet),
        planTimeText: joinedValues(group.planTimeSet),
        domesticInTransit,
        fbaInTransit,
        fbaShipmentCount: Math.max(group.fbaShipmentCount, group.fbaShipmentIds ? group.fbaShipmentIds.size : 0),
        purchaseInTransit: purchase.qty,
        purchaseBatches: purchase.batchCount,
        purchaseAt: purchase.earliestPurchase,
        domesticEtaStart: purchase.earliestArrival,
        domesticEtaEnd: purchase.latestArrival,
        totalStock: group.domesticInWarehouse + domesticInTransit + group.fbaInWarehouse + fbaInTransit,
        purchaseRows: purchase.rows,
      };
    }).sort((a, b) => b.totalStock - a.totalStock || String(a.model).localeCompare(String(b.model), "zh-CN"));
  }

  function buildColorRows(data) {
    const purchaseIndex = buildPurchaseIndex(data.purchaseInTransit);
    const archiveColors = new Set(
      (data.colors || []).map((row) => [text(row.model), normalizeColor(row.color)].join("|").toLowerCase()),
    );
    const shipmentColors = new Map();
    (data.fbaShipments || []).forEach((shipment) => {
      if (isCancelledFbaShipment(shipment)) return;
      if (shipment.recordState === "completed") return;
      (shipment.items || []).forEach((item) => {
        const model = text(item.model || item.sku).split(/[-_]/)[0];
        const color = normalizeColor(item.color || item.sku);
        const site = fbaItemSite(item);
        const key = [site, model, color].join("|").toLowerCase();
        if (!archiveColors.has(key)) return;
        if (!shipmentColors.has(key)) {
          shipmentColors.set(key, {
            qty: 0,
            shippedAt: "",
            etaStart: "",
            etaEnd: "",
            batchCount: 0,
          });
        }
        const group = shipmentColors.get(key);
        const eta = fbaEta(shipment);
        group.qty += num(item.packingQty) || num(item.labelQty) || num(item.pickingQty) || num(item.applyQty);
        group.shippedAt = minDate(group.shippedAt, fbaShippedAt(shipment));
        group.etaStart = minDate(group.etaStart, eta.start);
        group.etaEnd = maxDate(group.etaEnd, eta.end);
        group.batchCount += shipment.groupId ? 1 : 0;
      });
    });

    const rows = (data.colors || []).map((row) => {
      const purchase = purchaseForModel(purchaseIndex, row.model, row.site);
      const shipment = shipmentColors.get([text(row.site) || "待确认", text(row.model), normalizeColor(row.color)].join("|").toLowerCase());
      const fbaInTransit = num(row.fbaInTransit);
      return {
        ...row,
        fbaInTransit,
        fbaShippedAt: minDate(row.fbaShippedAt, shipment ? shipment.shippedAt : ""),
        fbaEtaStart: minDate(row.fbaEtaStart, shipment ? shipment.etaStart : ""),
        fbaEtaEnd: maxDate(row.fbaEtaEnd, shipment ? shipment.etaEnd : ""),
        purchaseInTransit: purchase.qty,
        purchaseBatches: purchase.batchCount,
        purchaseAt: purchase.earliestPurchase,
        domesticEtaStart: purchase.earliestArrival,
        domesticEtaEnd: purchase.latestArrival,
        totalStock: num(row.domesticInWarehouse) + num(row.domesticInTransit)
          + num(row.fbaInWarehouse) + fbaInTransit,
        purchaseRows: purchase.rows,
      };
    });
    const modelsInListing = new Set(rows.map((row) => [text(row.site) || "待确认", text(row.model)].join("|").toLowerCase()));
    purchaseIndex.forEach((purchase) => {
      const key = [purchase.site || "待确认", purchase.model].join("|").toLowerCase();
      if (modelsInListing.has(key)) return;
      const related = rows.filter((item) => item.model === purchase.model);
      const relatedStatuses = related.map((item) => text(item.status)).filter(Boolean);
      const relatedSales = related.map((item) => text(item.sales)).find(Boolean);
      rows.push({
        account: "待上架",
        site: purchase.site || "待确认",
        model: purchase.model,
        color: "待上架",
        sales: relatedSales || "未上架",
        status: relatedStatuses.length ? mostFrequentValue(relatedStatuses) : "新品待上架",
        domesticInWarehouse: 0,
        domesticInTransit: purchase.qty,
        fbaInWarehouse: 0,
        fbaInTransit: 0,
        fbaShippedAt: "",
        fbaEtaStart: "",
        fbaEtaEnd: "",
        purchaseInTransit: purchase.qty,
        purchaseBatches: purchase.batchCount,
        purchaseAt: purchase.earliestPurchase,
        domesticEtaStart: purchase.earliestArrival,
        domesticEtaEnd: purchase.latestArrival,
        totalStock: purchase.qty,
        purchaseRows: purchase.rows,
      });
    });
    return rows.sort((a, b) => b.totalStock - a.totalStock || String(a.model).localeCompare(String(b.model), "zh-CN"));
  }

  function warehouseValues(sku) {
    const warehouses = sku.warehouses || {};
    let domestic = 0;
    let fba = 0;
    Object.keys(warehouses).forEach((name) => {
      if (/FBA/i.test(name)) fba += num(warehouses[name]);
      else domestic += num(warehouses[name]);
    });
    return { domestic, fba };
  }

  function buildSkuRows(data) {
    const colorIndex = new Map();
    const archiveColors = new Set();
    const variantSites = new Map();
    (data.colors || []).forEach((row) => {
      const site = text(row.site) || "待确认";
      const variantKey = [text(row.model), normalizeColor(row.color)].join("|").toLowerCase();
      const key = [site, text(row.model), normalizeColor(row.color)].join("|").toLowerCase();
      archiveColors.add(key);
      if (!variantSites.has(variantKey)) variantSites.set(variantKey, new Set());
      variantSites.get(variantKey).add(site);
      if (!colorIndex.has(key)) {
        colorIndex.set(key, {
          accountStock: 0,
          domesticWarehouse: 0,
          domesticInTransit: 0,
          fbaWarehouse: 0,
          fbaInTransit: 0,
          statuses: [],
          accounts: new Set(),
        });
      }
      const item = colorIndex.get(key);
      item.accountStock += num(row.totalStock);
      item.domesticWarehouse += num(row.domesticInWarehouse);
      item.domesticInTransit += num(row.domesticInTransit);
      item.fbaWarehouse += num(row.fbaInWarehouse);
      item.fbaInTransit += num(row.fbaInTransit);
      item.statuses.push(text(row.status));
      item.accounts.add(text(row.account));
    });

    const purchaseIndex = buildPurchaseIndex(data.purchaseInTransit);
    const fbaBySku = data.fbaBySku || {};
    const groups = new Map();

    (data.skuInventory || []).forEach((sku) => {
      const skuCode = text(sku.sku);
      if (!skuCode) return;
      const model = text(sku.spu);
      const color = normalizeColor(sku.color);
      const variantKey = [model, color].join("|").toLowerCase();
      const explicitSite = text(sku.site).toUpperCase();
      const sites = explicitSite ? [explicitSite] : Array.from(variantSites.get(variantKey) || []);
      if (!sites.length) return;
      const teamStockScope = sku.stockScope === "团队库存报表";
      const wh = warehouseValues(sku);
      sites.forEach((site) => {
        const siteKey = [site, model, color].join("|").toLowerCase();
        if (!archiveColors.has(siteKey)) return;
        const key = [site, skuCode].join("|").toLowerCase();
        groups.set(key, {
          key,
          sku: skuCode,
          site,
          model,
          color,
          name: text(sku.name),
          category: text(sku.category),
          stockScope: teamStockScope ? "团队库存报表" : "PDM SKU仓库库存",
          domesticInWarehouse: teamStockScope ? num(sku.domesticInWarehouse) : wh.domestic,
          fbaInWarehouse: teamStockScope ? num(sku.fbaInWarehouse) : wh.fba,
          fbaInTransit: teamStockScope ? num(sku.fbaInTransit) : 0,
          fbaShippedAt: "",
          fbaEtaStart: "",
          fbaEtaEnd: "",
          fbaGroups: new Set(),
        });
      });
    });

    Object.keys(fbaBySku).forEach((skuCode) => {
      const shipments = fbaBySku[skuCode] || [];
      shipments.forEach((shipment) => {
        if (isCancelledFbaShipment(shipment)) return;
        const model = text(shipment.model || skuCode).split(/[-_]/)[0];
        const color = normalizeColor(shipment.color || skuCode);
        const site = text(shipment.site) || "待确认";
        if (!archiveColors.has([site, model, color].join("|").toLowerCase())) return;
        const key = [site, skuCode].join("|").toLowerCase();
        if (!groups.has(key)) {
          groups.set(key, {
            key,
            sku: skuCode,
            site,
            model,
            color,
            name: "",
            category: "",
            stockScope: "仅FBA在途",
            domesticInWarehouse: 0,
            fbaInWarehouse: 0,
            fbaInTransit: 0,
            fbaShippedAt: "",
            fbaEtaStart: "",
            fbaEtaEnd: "",
            fbaGroups: new Set(),
          });
        }
        const group = groups.get(key);
        const eta = fbaEta(shipment);
        if (group.stockScope !== "团队库存报表") {
          group.fbaInTransit += num(shipment.qty);
        }
        group.fbaShippedAt = minDate(group.fbaShippedAt, fbaShippedAt(shipment));
        group.fbaEtaStart = minDate(group.fbaEtaStart, eta.start);
        group.fbaEtaEnd = maxDate(group.fbaEtaEnd, eta.end);
        if (shipment.groupId) group.fbaGroups.add(shipment.groupId);
      });
    });

    const skuModels = new Set(Array.from(groups.values()).map((row) => [text(row.site), text(row.model)].join("|").toLowerCase()));
    purchaseIndex.forEach((purchase) => {
      const key = [purchase.site || "待确认", text(purchase.model)].join("|").toLowerCase();
      if (skuModels.has(key)) return;
      const relatedStatuses = Array.from(groups.values())
        .filter((row) => text(row.model) === text(purchase.model))
        .flatMap((row) => Array.from(row.statuses || []))
        .map((value) => text(value))
        .filter(Boolean);
      groups.set(`${key}|__pending`, {
        key: `${key}|__pending`,
        sku: "SKU待生成",
        site: purchase.site || "待确认",
        model: purchase.model,
        color: "待上架",
        name: "",
        category: "",
        stockScope: "新品待上架",
        statusOverride: relatedStatuses.length ? mostFrequentValue(relatedStatuses) : "",
        domesticInWarehouse: 0,
        domesticInTransit: purchase.qty,
        fbaInWarehouse: 0,
        fbaInTransit: 0,
        fbaShippedAt: "",
        fbaEtaStart: "",
        fbaEtaEnd: "",
        fbaGroups: new Set(),
      });
    });

    return Array.from(groups.values()).map((row) => {
      const colorKey = [text(row.site) || "待确认", row.model, row.color].join("|").toLowerCase();
      const colorStock = colorIndex.get(colorKey) || {
        accountStock: 0,
        domesticWarehouse: 0,
        domesticInTransit: 0,
        fbaWarehouse: 0,
        fbaInTransit: 0,
        statuses: [],
        accounts: new Set(),
      };
      const purchase = purchaseForModel(purchaseIndex, row.model, row.site);
      const hasSkuStock = row.stockScope === "PDM SKU仓库库存";
      const teamStockScope = row.stockScope === "团队库存报表";
      const pendingListing = row.stockScope === "新品待上架";
      return {
        ...row,
        domesticInWarehouse: hasSkuStock ? row.domesticInWarehouse : colorStock.domesticWarehouse,
        fbaInWarehouse: teamStockScope ? row.fbaInWarehouse : (hasSkuStock ? row.fbaInWarehouse : colorStock.fbaWarehouse),
        domesticInTransit: pendingListing ? purchase.qty : (teamStockScope ? row.domesticInTransit : colorStock.domesticInTransit),
        accountStock: colorStock.accountStock,
        status: pendingListing
          ? (text(row.statusOverride) || "新品待上架")
          : mostFrequentValue(colorStock.statuses),
        accountCount: colorStock.accounts.size,
        purchaseInTransit: purchase.qty,
        purchaseAt: purchase.earliestPurchase,
        domesticEtaStart: purchase.earliestArrival,
        domesticEtaEnd: purchase.latestArrival,
        purchaseRows: purchase.rows,
      };
    }).sort((a, b) => (b.fbaInTransit - a.fbaInTransit) || (b.accountStock - a.accountStock));
  }

  function summarize(rows, scope, data) {
    if (scope === "sku") {
      const models = new Set(rows.map((row) => [text(row.site) || "待确认", text(row.model)].join("|").toLowerCase()).filter(Boolean));
      const colorByKey = new Map();
      (data.colors || []).forEach((row) => {
        const key = [text(row.site) || "待确认", text(row.model)].join("|").toLowerCase();
        if (!models.has(key)) return;
        if (!colorByKey.has(key)) {
          colorByKey.set(key, {
            domesticInWarehouse: 0,
            domesticInTransit: 0,
            fbaInWarehouse: 0,
            fbaInTransit: 0,
          });
        }
        const item = colorByKey.get(key);
        item.domesticInWarehouse += num(row.domesticInWarehouse);
        item.domesticInTransit += num(row.domesticInTransit);
        item.fbaInWarehouse += num(row.fbaInWarehouse);
        item.fbaInTransit += num(row.fbaInTransit);
      });
      const purchaseByKey = new Map();
      (data.purchaseInTransit || []).forEach((row) => {
        const key = [text(row.site) || "待确认", text(row.spu)].join("|").toLowerCase();
        if (models.has(key) && row.recordState !== "completed") {
          purchaseByKey.set(key, num(purchaseByKey.get(key)) + num(row.inTransitQty));
        }
      });
      const summary = {
        domesticInWarehouse: 0,
        domesticInTransit: 0,
        fbaInWarehouse: 0,
        fbaInTransit: 0,
        purchaseInTransit: 0,
      };
      models.forEach((key) => {
        const colors = colorByKey.get(key) || {
          domesticInWarehouse: 0,
          domesticInTransit: 0,
          fbaInWarehouse: 0,
          fbaInTransit: 0,
        };
        const purchase = num(purchaseByKey.get(key));
        summary.domesticInWarehouse += colors.domesticInWarehouse;
        summary.domesticInTransit += Math.max(colors.domesticInTransit, purchase);
        summary.fbaInWarehouse += colors.fbaInWarehouse;
        summary.fbaInTransit += colors.fbaInTransit;
        summary.purchaseInTransit += purchase;
      });
      const shipmentModels = new Set();
      (data.fbaShipments || []).forEach((shipment) => {
        if (isCancelledFbaShipment(shipment)) return;
        if (shipment.recordState === "completed") return;
        (shipment.items || []).forEach((item) => {
          const model = text(item.model || item.sku).split(/[-_]/)[0];
        const site = fbaItemSite(item);
          const key = [site, model].join("|").toLowerCase();
          if (!models.has(key)) return;
          shipmentModels.add(shipment.groupId || key);
        });
      });
      summary.totalStock = summary.domesticInWarehouse + summary.domesticInTransit
        + summary.fbaInWarehouse + summary.fbaInTransit;
      summary.batchCount = (data.purchaseInTransit || []).filter((row) => models.has([text(row.site) || "待确认", text(row.spu)].join("|").toLowerCase()) && row.recordState !== "completed" && num(row.inTransitQty) > 0).length
        + shipmentModels.size;
      return summary;
    }
    if (SNAPSHOT_MODE && scope === "model") {
      const summary = rows.reduce((acc, row) => {
        acc.domesticInWarehouse += num(row.domesticInWarehouse);
        acc.domesticInTransit += num(row.domesticInTransit);
        acc.fbaInWarehouse += num(row.fbaInWarehouse);
        acc.fbaInTransit += num(row.fbaInTransit);
        acc.purchaseInTransit += num(row.purchaseInTransit);
        acc.batchCount += num(row.purchaseBatches) + num(row.fbaShipmentCount);
        return acc;
      }, {
        domesticInWarehouse: 0,
        domesticInTransit: 0,
        fbaInWarehouse: 0,
        fbaInTransit: 0,
        purchaseInTransit: 0,
        batchCount: 0,
      });
      summary.totalStock = summary.domesticInWarehouse + summary.domesticInTransit
        + summary.fbaInWarehouse + summary.fbaInTransit;
      return summary;
    }
    const summary = rows.reduce((acc, row) => {
      acc.domesticInWarehouse += num(row.domesticInWarehouse);
      acc.domesticInTransit += num(row.domesticInTransit);
      acc.fbaInWarehouse += num(row.fbaInWarehouse);
      acc.fbaInTransit += num(row.fbaInTransit);
      return acc;
    }, {
      domesticInWarehouse: 0,
      domesticInTransit: 0,
      fbaInWarehouse: 0,
      fbaInTransit: 0,
      purchaseInTransit: 0,
    });
    summary.purchaseInTransit = (data.purchaseInTransit || [])
      .filter((row) => row.recordState !== "completed")
      .reduce((sum, row) => sum + num(row.inTransitQty), 0);
    summary.totalStock = summary.domesticInWarehouse + summary.domesticInTransit
      + summary.fbaInWarehouse + summary.fbaInTransit;
    summary.batchCount = (data.purchaseInTransit || []).filter((row) => row.recordState !== "completed" && num(row.inTransitQty) > 0).length
      + (data.fbaShipments || []).filter((shipment) => (
        shipment.recordState !== "completed" && !isCancelledFbaShipment(shipment)
      )).length;
    return summary;
  }

  function filterRows(rows, state) {
    const q = text(state.query).toLowerCase();
    const model = text(state.model);
    const site = text(state.site);
    const sales = text(state.sales);
    const category = text(state.category);
    const planTime = text(state.planTime);
    const status = text(state.status);
    return rows.filter((row) => {
      if (state.onlyActive) {
        const stock = num(row.totalStock)
          + num(row.domesticInWarehouse)
          + num(row.fbaInWarehouse)
          + num(row.domesticInTransit)
          + num(row.fbaInTransit)
          + num(row.purchaseInTransit);
        if (!stock) return false;
      }
      if (model && text(row.model) !== model) return false;
      if (site && text(row.site) !== site) return false;
      if (sales && !text(row.salesText).split(" / ").includes(sales)) return false;
      if (category && !text(row.categoryText).split(" / ").includes(category)) return false;
      if (planTime && !text(row.planTimeText).split(" / ").includes(planTime)) return false;
      if (status && !text(row.status).includes(status)) return false;
      if (!q) return true;
      return [
        row.model,
        row.color,
        row.sku,
        row.site,
        row.name,
        row.category,
        row.categoryText,
        row.sales,
        row.salesText,
        row.planTime,
        row.planTimeText,
        row.status,
      ].some((value) => text(value).toLowerCase().includes(q));
    });
  }

  function metric(label, value, sub, cls) {
    return `<div class="stat-card ${cls || ""}"><div class="label">${esc(label)}</div><div class="value">${esc(fmtNum(value, 0))}</div><div class="sub">${esc(sub || "")}</div></div>`;
  }

  function renderSummary(summary, state, data) {
    const skuPartial = state.scope === "sku" && data.sources && data.sources.skuInventory && data.sources.skuInventory.partial;
    const coverage = data.skuCoverage || {};
    const coverageText = coverage.totalModels
      ? `SKU 映射已覆盖 ${fmtNum(coverage.coveredModels, 0)} / ${fmtNum(coverage.totalModels, 0)} 个型号，仍缺 ${fmtNum(coverage.missingModels, 0)} 个；其中已建档未映射 ${fmtNum(coverage.missingListingModels, 0)} 个，未上架新品 ${fmtNum(coverage.pendingNewModels, 0)} 个。`
      : "SKU 映射当前为分批缓存结果。";
    const purchaseSource = data.sources && data.sources.purchaseInTransit;
    const fbaSource = data.sources && data.sources.fbaInTransit;
    const purchaseNotice = purchaseSource && purchaseSource.rowCount < purchaseSource.reportedTotal
      ? `<div class="inventory-notice"><i data-lucide="Info"></i><span>采购在途接口报告 ${esc(fmtNum(purchaseSource.reportedTotal, 0))} 条，逐页实取 ${esc(fmtNum(purchaseSource.rowCount, 0))} 条唯一记录。</span></div>`
      : "";
    const splitErrors = purchaseSource && purchaseSource.apsTeamSplit && Array.isArray(purchaseSource.apsTeamSplit.errors)
      ? purchaseSource.apsTeamSplit.errors.length
      : 0;
    const fbaDetailErrors = fbaSource ? num(fbaSource.detailErrorCount) : 0;
    const splitNotice = splitErrors
      ? `<div class="inventory-notice"><i data-lucide="TriangleAlert"></i><span>APS 团队拆分有 ${esc(fmtNum(splitErrors, 0))} 批未完成，相关采购记录暂归“待确认”。</span></div>`
      : "";
    const fbaNotice = fbaDetailErrors
      ? `<div class="inventory-notice"><i data-lucide="TriangleAlert"></i><span>FBA 有 ${esc(fmtNum(fbaDetailErrors, 0))} 张调拨单明细未取到，请重新登录 OA 后同步。</span></div>`
      : "";
    const staleNotice = !SNAPSHOT_MODE && inventorySnapshotStale(data)
      ? `<div class="inventory-notice"><i data-lucide="TriangleAlert"></i><span>当前展示的是${data.updatedAt ? ` ${esc(shanghaiDate(data.updatedAt))} ` : "历史"}旧快照，FBA 调拨明细可能未包含最新调拨单。请重新登录 OA 并同步。</span></div>`
      : "";
    const summaryDate = state.selectedDates?.length > 1
      ? ` · 指标口径 ${esc(state.selectedDates[0])}`
      : "";
    return `
      ${skuPartial ? `<div class="inventory-notice"><i data-lucide="Info"></i><span>${esc(coverageText)} 可点击“同步OA”补齐。</span></div>` : ""}
      ${purchaseNotice}
      ${splitNotice}
      ${fbaNotice}
      ${staleNotice}
      <div class="grid-4 inventory-summary">
        ${metric("国内在仓", summary.domesticInWarehouse, "团队库存报表 华南服装仓", "ok")}
        ${metric("国内在途", summary.domesticInTransit, `${fmtNum(summary.purchaseInTransit, 0)} 件采购在途`, "warn")}
        ${metric("FBA总库存", summary.fbaInWarehouse + num(summary.fbaInTransit), `FBA在仓 ${fmtNum(summary.fbaInWarehouse, 0)} + FBA在途 ${fmtNum(summary.fbaInTransit, 0)}`, "accent")}
        ${metric("FBA在途", summary.fbaInTransit, `${fmtNum(summary.batchCount, 0)} 个在途批次`, "down")}
      </div>
      <div class="inventory-total-row">
        <span>当前视图总库存</span>
        <strong>${esc(fmtNum(summary.totalStock, 0))}</strong>
        <span class="muted">范围：${esc(state.scope === "sku" ? "SKU" : state.scope === "color" ? "账号花色" : "型号汇总")} · 筛选后 ${esc(fmtNum(state.filteredCount, 0))} 行${summaryDate}</span>
      </div>
    `;
  }

  function renderTable(rows, state) {
    if (!rows.length) {
      return `<div class="empty-state"><i data-lucide="PackageSearch"></i><p>没有匹配的库存数据</p></div>`;
    }
    if (state.scope === "model") {
      return `
        <div class="table-wrap inventory-table-wrap">
          <table class="data-table inventory-table">
            <thead><tr>
              <th>型号</th><th>站点</th><th>销售</th><th>分类</th><th>企划</th><th class="num">花色</th><th class="num">账号</th>
              <th class="num">国内在仓</th><th class="num">国内在途</th>
              <th class="num">FBA总库存</th><th class="num">FBA在途</th><th class="num">总库存</th>
              <th class="num">采购在途</th><th>预计到国内仓</th>
              <th class="num">FBA批次</th><th>发货时间</th><th>预计妥投</th><th>状态</th>
            </tr></thead>
            <tbody>${rows.map((row, index) => `
              <tr>
                <td><button class="link-button inventory-detail" data-index="${index}">${esc(row.model)}</button></td>
                <td>${esc(row.site || "待确认")}</td>
                <td>${esc(row.salesText || "-")}</td>
                <td>${esc(row.categoryText || "-")}</td>
                <td>${esc(row.planTimeText || "-")}</td>
                <td class="num">${esc(fmtNum(row.colorCount, 0))}</td>
                <td class="num">${esc(fmtNum(row.accountCount, 0))}</td>
                <td class="num">${esc(fmtNum(row.domesticInWarehouse, 0))}</td>
                <td class="num">${esc(fmtNum(row.domesticInTransit, 0))}</td>
                <td class="num">${esc(fmtNum(num(row.fbaInWarehouse) + num(row.fbaInTransit), 0))}</td>
                <td class="num">${esc(fmtNum(row.fbaInTransit, 0))}</td>
                <td class="num inventory-strong">${esc(fmtNum(row.totalStock, 0))}</td>
                <td class="num">${esc(fmtNum(row.purchaseInTransit, 0))}</td>
                <td>${esc(dateRange(row.domesticEtaStart, row.domesticEtaEnd))}</td>
                <td class="num">${esc(fmtNum(row.fbaShipmentCount, 0))}</td>
                <td>${esc(row.fbaShippedAt ? row.fbaShippedAt.slice(0, 16) : "-")}</td>
                <td>${esc(dateRange(row.fbaEtaStart, row.fbaEtaEnd))}</td>
                <td>${statusTag(row.status)}</td>
              </tr>
            `).join("")}</tbody>
          </table>
        </div>
      `;
    }
    if (state.scope === "color") {
      return `
        <div class="table-wrap inventory-table-wrap">
          <table class="data-table inventory-table">
            <thead><tr>
              <th>账号</th><th>站点</th><th>型号</th><th>花色</th><th>状态</th>
              <th class="num">国内在仓</th><th class="num">国内在途</th><th class="num">FBA总库存</th><th class="num">FBA在途</th>
              <th class="num">总库存</th><th class="num">型号采购在途</th><th>预计到国内仓</th>
              <th>FBA发货时间</th><th>预计妥投</th>
            </tr></thead>
            <tbody>${rows.map((row, index) => `
              <tr>
                <td>${esc(row.account || "-")}</td>
                <td>${esc(row.site || "-")}</td>
                <td>${esc(row.model)}</td>
                <td><button class="link-button inventory-detail" data-index="${index}">${esc(row.color)}</button></td>
                <td>${statusTag(row.status)}</td>
                <td class="num">${esc(fmtNum(row.domesticInWarehouse, 0))}</td>
                <td class="num">${esc(fmtNum(row.domesticInTransit, 0))}</td>
                <td class="num">${esc(fmtNum(num(row.fbaInWarehouse) + num(row.fbaInTransit), 0))}</td>
                <td class="num">${esc(fmtNum(row.fbaInTransit, 0))}</td>
                <td class="num inventory-strong">${esc(fmtNum(row.totalStock, 0))}</td>
                <td class="num">${esc(fmtNum(row.purchaseInTransit, 0))}</td>
                <td>${esc(dateRange(row.domesticEtaStart, row.domesticEtaEnd))}</td>
                <td>${esc(row.fbaShippedAt ? row.fbaShippedAt.slice(0, 16) : "-")}</td>
                <td>${esc(dateRange(row.fbaEtaStart, row.fbaEtaEnd))}</td>
              </tr>
            `).join("")}</tbody>
          </table>
        </div>
      `;
    }
    return `
      <div class="table-wrap inventory-table-wrap">
        <table class="data-table inventory-table">
          <thead><tr>
            <th>SKU</th><th>站点</th><th>型号</th><th>花色</th><th>库存口径</th>
            <th class="num">国内在仓</th><th class="num">FBA总库存</th><th class="num">国内在途</th><th class="num">FBA在途</th>
            <th class="num">账号花色总库存</th><th class="num">型号采购在途</th>
            <th>FBA发货时间</th><th>预计妥投</th><th>状态</th>
          </tr></thead>
          <tbody>${rows.map((row, index) => `
            <tr>
              <td><button class="link-button inventory-detail" data-index="${index}">${esc(row.sku)}</button></td>
              <td>${esc(row.site || "待确认")}</td>
              <td>${esc(row.model || "-")}</td>
              <td>${esc(row.color || "-")}</td>
              <td><span class="tag ${row.stockScope === "PDM SKU仓库库存" ? "green" : "amber"}">${esc(row.stockScope)}</span></td>
              <td class="num">${esc(fmtNum(row.domesticInWarehouse, 0))}</td>
              <td class="num">${esc(fmtNum(num(row.fbaInWarehouse) + num(row.fbaInTransit), 0))}</td>
              <td class="num">${esc(fmtNum(row.domesticInTransit, 0))}</td>
              <td class="num">${esc(fmtNum(row.fbaInTransit, 0))}</td>
              <td class="num inventory-strong">${esc(fmtNum(row.accountStock, 0))}</td>
              <td class="num">${esc(fmtNum(row.purchaseInTransit, 0))}</td>
              <td>${esc(row.fbaShippedAt ? row.fbaShippedAt.slice(0, 16) : "-")}</td>
              <td>${esc(dateRange(row.fbaEtaStart, row.fbaEtaEnd))}</td>
              <td>${statusTag(row.status)}</td>
            </tr>
          `).join("")}</tbody>
        </table>
      </div>
    `;
  }

  function renderSnapshotTables(rows, state) {
    const groups = new Map();
    rows.forEach((row) => {
      const date = text(row.snapshotDate) || "latest";
      if (!groups.has(date)) groups.set(date, []);
      groups.get(date).push(row);
    });
    return Array.from(groups.entries()).map(([date, groupRows]) => {
      const total = groupRows.reduce((sum, row) => sum + num(row.totalStock), 0);
      const label = date === "latest" ? "最新快照" : `${date} 中国快照`;
      return `
        <section class="inventory-snapshot-block">
          <div class="inventory-snapshot-head">
            <strong>${esc(label)}</strong>
            <span>筛选后 ${esc(fmtNum(groupRows.length, 0))} 行 · 总库存 ${esc(fmtNum(total, 0))}</span>
          </div>
          ${renderTable(groupRows, state)}
        </section>
      `;
    }).join("");
  }

  function renderPager(state, total, pageSize) {
    const size = Math.max(1, Number(pageSize) || state.pageSize);
    const pages = Math.max(1, Math.ceil(total / size));
    state.page = Math.min(state.page, pages);
    const start = total ? (state.page - 1) * size + 1 : 0;
    const end = Math.min(total, state.page * size);
    return `
      <div class="inventory-pager">
        <span>${esc(fmtNum(start, 0))}-${esc(fmtNum(end, 0))} / ${esc(fmtNum(total, 0))}</span>
        <div class="inventory-pager-actions">
          <button class="btn btn-sm" data-page="${state.page - 1}" ${state.page <= 1 ? "disabled" : ""}><i data-lucide="ChevronLeft"></i>上一页</button>
          <span>${esc(String(state.page))} / ${esc(String(pages))}</span>
          <button class="btn btn-sm" data-page="${state.page + 1}" ${state.page >= pages ? "disabled" : ""}>下一页<i data-lucide="ChevronRight"></i></button>
        </div>
      </div>
    `;
  }

  function aggregateFbaRows(rows) {
    const groups = new Map();
    rows.forEach((item) => {
      const groupId = item.groupId || "未关联调拨单";
      if (!groups.has(groupId)) {
        groups.set(groupId, {
          groupId,
          status: item.status || "",
          recordState: item.recordState || "in_transit",
          channelName: item.channelName || "",
          auditAt: item.auditAt || "",
          salesProcessingTime: item.salesProcessingTime || "",
          shippedAt: item.shippedAt || "",
          shippingMode: item.shippingMode || "",
          shippingModeLabel: item.shippingModeLabel || "",
          site: item.site || "",
          etaStart: item.etaStart || "",
          etaEnd: item.etaEnd || "",
          logisticsTracking: item.logisticsTracking || null,
          qty: 0,
          itemCount: 0,
          skuItems: new Map(),
        });
      }
      const group = groups.get(groupId);
      if (!group.logisticsTracking && item.logisticsTracking) {
        group.logisticsTracking = item.logisticsTracking;
      }
      group.qty += num(item.qty);
      group.itemCount += 1;
      const skuKey = [text(item.site), text(item.sku)].join("|").toLowerCase();
      if (!group.skuItems.has(skuKey)) {
        group.skuItems.set(skuKey, {
          sku: text(item.sku),
          site: text(item.site),
          color: text(item.color || item.sku),
          applyQty: 0,
          pickingQty: 0,
          labelQty: 0,
          packingQty: 0,
          packingDate: text(item.packingDate),
        });
      }
      const skuItem = group.skuItems.get(skuKey);
      skuItem.applyQty += num(item.applyQty);
      skuItem.pickingQty += num(item.pickingQty);
      skuItem.labelQty += num(item.labelQty);
      skuItem.packingQty += num(item.packingQty);
      if (!skuItem.packingDate || text(item.packingDate) > skuItem.packingDate) {
        skuItem.packingDate = text(item.packingDate);
      }
    });
    return Array.from(groups.values()).map((group) => ({
      ...group,
      skuItems: Array.from(group.skuItems.values()).sort((a, b) => (
        text(a.sku).localeCompare(text(b.sku), "zh-CN", { numeric: true })
        || text(a.site).localeCompare(text(b.site))
      )),
    }));
  }

  function findUpdatedRow(rows, row, scope) {
    const sameSnapshot = (item) => text(item.snapshotDate) === text(row.snapshotDate);
    if (scope === "model") {
      return rows.find((item) => sameSnapshot(item)
        && text(item.model) === text(row.model)
        && text(item.site) === text(row.site)) || row;
    }
    if (scope === "color") {
      return rows.find((item) => sameSnapshot(item)
        && text(item.account) === text(row.account)
        && text(item.site) === text(row.site)
        && text(item.model) === text(row.model)
        && normalizeColor(item.color) === normalizeColor(row.color)) || row;
    }
    return rows.find((item) => sameSnapshot(item) && text(item.sku) === text(row.sku)) || row;
  }

  function showFloatingNote(anchor, note) {
    document.querySelectorAll(".inventory-note-popover").forEach((item) => item.remove());
    if (!note || note === "-") return;
    const popover = document.createElement("div");
    popover.className = "inventory-note-popover";
    popover.textContent = note;
    document.body.appendChild(popover);
    const rect = anchor.getBoundingClientRect();
    const width = Math.min(460, Math.max(260, window.innerWidth - 24));
    popover.style.width = width + "px";
    popover.style.left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.left)) + "px";
    popover.style.top = Math.min(window.innerHeight - 80, rect.bottom + 6) + "px";
    setTimeout(() => {
      document.addEventListener("pointerdown", () => popover.remove(), { once: true });
    }, 0);
  }

  function openPurchaseDetail(purchase) {
    const item = purchase || {};
    const sourceItems = Array.isArray(item.siteSkuItems)
      ? item.siteSkuItems
      : [];
    const unique = new Map();
    sourceItems.forEach((skuItem) => {
      const sku = text(skuItem && skuItem.sku);
      if (!sku) return;
      unique.set(sku.toLowerCase(), {
        sku,
        color: text(skuItem.color) || normalizeColor(sku.replace(/^FFGYS/i, "")),
        qty: skuItem.qty,
      });
    });
    if (!unique.size) {
      (Array.isArray(item.siteSkus) ? item.siteSkus : []).forEach((skuValue) => {
        const sku = text(skuValue);
        if (!sku) return;
        unique.set(sku.toLowerCase(), {
          sku,
          color: normalizeColor(sku.replace(/^FFGYS/i, "")),
          qty: null,
        });
      });
    }
    const skuItems = Array.from(unique.values())
      .sort((a, b) => a.sku.localeCompare(b.sku, "zh-CN", { numeric: true }));
    const missingQty = skuItems.some((skuItem) => skuItem.qty == null || skuItem.qty === "");
    const allQtyKnown = skuItems.length > 0
      && skuItems.every((skuItem) => skuItem.qty != null && skuItem.qty !== "");
    const totalQty = allQtyKnown
      ? skuItems.reduce((sum, skuItem) => sum + num(skuItem.qty), 0)
      : item.siteQty != null && item.siteQty !== ""
        ? num(item.siteQty)
        : null;
    const model = text(item.spu || item.model)
      || text(skuItems[0] && skuItems[0].sku).split(/[-_]/)[0]
      || "-";
    const modal = document.createElement("div");
    modal.className = "modal-mask inventory-purchase-detail-mask";
    modal.innerHTML = `
      <div class="modal inventory-purchase-detail-modal" role="dialog" aria-modal="true" aria-labelledby="inventory-purchase-detail-title">
        <div class="modal-head">
          <div>
            <h3 id="inventory-purchase-detail-title">站点 SKU 明细</h3>
            <p class="inventory-purchase-subtitle">${esc(item.purchaseOrder || "-")} · ${esc(item.site || "待确认")}</p>
          </div>
          <button class="modal-close" aria-label="关闭">×</button>
        </div>
        <div class="modal-body inventory-purchase-sku-body">
          <div class="inventory-purchase-summary">
            <div><span>对应型号</span><b>${esc(model)}</b></div>
            <div><span>SKU 数量</span><b>${esc(fmtNum(skuItems.length, 0))}</b></div>
            <div><span>备货总数量</span><b>${totalQty == null ? "-" : esc(fmtNum(totalQty, 2))}</b></div>
          </div>
          ${skuItems.length ? `
            <div class="inventory-detail-scroll inventory-purchase-sku-scroll">
              <table class="data-table inventory-purchase-sku-table">
                <thead><tr><th>SKU</th><th>花色</th><th class="num">数量</th></tr></thead>
                <tbody>${skuItems.map((skuItem) => `
                  <tr>
                    <td><strong>${esc(skuItem.sku)}</strong></td>
                    <td>${esc(skuItem.color || "-")}</td>
                    <td class="num">${skuItem.qty == null || skuItem.qty === "" ? "-" : esc(fmtNum(skuItem.qty, 2))}</td>
                  </tr>
                `).join("")}</tbody>
              </table>
            </div>
            ${missingQty ? `<div class="inventory-notice inventory-purchase-sku-notice"><i data-lucide="TriangleAlert"></i><span>当前快照缺少逐 SKU 数量，请重新同步 OA。</span></div>` : ""}
          ` : `<p class="hint inventory-purchase-sku-empty">当前采购单没有站点级 SKU 明细。</p>`}
        </div>
      </div>
    `;
    W.$("#modal-root").appendChild(modal);
    const close = () => modal.remove();
    modal.querySelector(".modal-close").addEventListener("click", close);
    modal.addEventListener("click", (event) => {
      if (event.target === modal) close();
    });
    W.initIcons(modal);
  }

  function showOaLoginModal(onSuccess) {
    const root = W.$("#modal-root");
    if (!root) return;
    let oaDepartment = "";
    root.innerHTML = `
      <div class="modal-mask" id="inventory-oa-login">
        <div class="modal" style="max-width:460px">
          <div class="modal-head">
            <h3>登录亚飞 OA</h3>
            <button class="modal-close" data-oa-close aria-label="关闭">×</button>
          </div>
          <div class="modal-body">
            <p class="hint">登录成功后会自动继续同步库存。</p>
            <div style="display:grid;gap:8px;margin-top:12px">
              <label style="font-size:12.5px;color:var(--ink-2)">OA 用户名</label>
              <input id="inventory-oa-user" value="maling" style="padding:8px 10px;border:1px solid var(--line-strong);border-radius:6px;font-size:13px" />
              <label style="font-size:12.5px;color:var(--ink-2)">OA 密码</label>
              <input type="password" id="inventory-oa-password" style="padding:8px 10px;border:1px solid var(--line-strong);border-radius:6px;font-size:13px" />
              <div style="display:flex;gap:8px;align-items:center;margin-top:4px">
                <button class="btn btn-sm" id="inventory-oa-send"><i data-lucide="Send"></i>发送钉钉验证码</button>
                <span id="inventory-oa-status" style="font-size:12px;color:var(--muted)"></span>
              </div>
              <label style="font-size:12.5px;color:var(--ink-2);margin-top:8px">钉钉验证码</label>
              <input id="inventory-oa-code" style="padding:8px 10px;border:1px solid var(--line-strong);border-radius:6px;font-size:13px" />
              <button class="btn btn-primary" id="inventory-oa-submit" style="margin-top:14px"><i data-lucide="LogIn"></i>登录并继续同步</button>
            </div>
          </div>
        </div>
      </div>
    `;
    W.initIcons(root);
    const close = () => { root.innerHTML = ""; };
    root.querySelector("[data-oa-close]").addEventListener("click", close);
    root.querySelector("#inventory-oa-login").addEventListener("click", (event) => {
      if (event.target.id === "inventory-oa-login") close();
    });
    root.querySelector("#inventory-oa-send").addEventListener("click", async (event) => {
      const button = event.currentTarget;
      const status = root.querySelector("#inventory-oa-status");
      button.disabled = true;
      status.textContent = "发送中…";
      try {
        const username = root.querySelector("#inventory-oa-user").value.trim();
        const data = await W.api("/api/oa/send-code", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username }),
        });
        status.textContent = data.ok ? "验证码已发送，请查收钉钉" : (data.error || "发送失败");
        status.style.color = data.ok ? "var(--ok)" : "var(--down)";
        if (data.ok) {
          oaDepartment = data.department || "";
          const codeInput = root.querySelector("#inventory-oa-code");
          if (codeInput) {
            codeInput.value = "";
            codeInput.focus();
          }
        }
      } catch (error) {
        status.textContent = "发送失败：" + error.message;
        status.style.color = "var(--down)";
      } finally {
        button.disabled = false;
      }
    });
    root.querySelector("#inventory-oa-submit").addEventListener("click", async (event) => {
      const button = event.currentTarget;
      const username = root.querySelector("#inventory-oa-user").value.trim();
      const password = root.querySelector("#inventory-oa-password").value;
      const code = root.querySelector("#inventory-oa-code").value.trim();
      if (!username || !password || !code) {
        W.toast("请输入 OA 用户名、密码和钉钉验证码", "error");
        return;
      }
      button.disabled = true;
      button.innerHTML = `<i data-lucide="LoaderCircle" class="spin"></i>登录中`;
      W.initIcons(button);
      try {
        const result = await W.api("/api/oa/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, password, code, department: oaDepartment || 1 }),
        });
        if (!result.ok) {
          const message = String(result.message || result.error || "OA 登录失败").replace(/^OA_ERROR:\s*/, "");
          const status = root.querySelector("#inventory-oa-status");
          if (status) {
            status.textContent = /验证码/.test(message)
              ? "验证码错误或已过期，请重新发送验证码后重试"
              : message;
            status.style.color = "var(--down)";
          }
          if (/验证码/.test(message)) {
            const codeInput = root.querySelector("#inventory-oa-code");
            if (codeInput) codeInput.value = "";
          }
          W.toast(message, "error");
          return;
        }
        close();
        W.toast("OA 登录成功，正在继续同步", "success");
        onSuccess();
      } catch (error) {
        W.toast("登录失败：" + error.message, "error");
      } finally {
        if (root.querySelector("#inventory-oa-submit")) {
          button.disabled = false;
          button.innerHTML = `<i data-lucide="LogIn"></i>登录并继续同步`;
          W.initIcons(button);
        }
      }
    });
  }

  function openFbaLeadRulesModal(root, detailView) {
    const existing = document.querySelector(".inventory-lead-rules-mask");
    if (existing) existing.remove();
    const current = readFbaLeadRules();
    const modal = document.createElement("div");
    modal.className = "modal-mask inventory-lead-rules-mask";
    modal.innerHTML = `
      <div class="modal inventory-lead-rules-modal" role="dialog" aria-modal="true" aria-labelledby="inventory-lead-rules-title">
        <div class="modal-head">
          <div>
            <h3 id="inventory-lead-rules-title">调整物流时效</h3>
            <p class="inventory-lead-rules-subtitle">追踪文件没有预计妥投时间时，按实际发货时间加以下时效计算。</p>
          </div>
          <button class="modal-close" aria-label="关闭">×</button>
        </div>
        <div class="modal-body">
          <div class="inventory-detail-scroll inventory-lead-rules-scroll">
            <table class="data-table inventory-lead-rules-table">
              <thead><tr><th>国家</th><th>物流类型</th><th class="num">时效</th></tr></thead>
              <tbody>${FBA_LEAD_RULE_ROWS.map((row) => {
                const key = [row.site, row.mode].join("|");
                return `
                  <tr>
                    <td><strong>${esc(row.site)}</strong></td>
                    <td>${esc(row.mode)}</td>
                    <td class="num">
                      <label class="inventory-lead-rule-input">
                        <input type="number" min="1" max="180" step="1" data-lead-rule="${esc(key)}" value="${esc(current[key] || row.days)}" aria-label="${esc(`${row.site} ${row.mode} 时效`)}" />
                        <span>天</span>
                      </label>
                    </td>
                  </tr>
                `;
              }).join("")}</tbody>
            </table>
          </div>
          <div class="inventory-lead-rules-actions">
            <button type="button" class="btn" id="inventory-lead-rules-cancel">取消</button>
            <button type="button" class="btn btn-primary" id="inventory-lead-rules-save"><i data-lucide="Check"></i>保存时效</button>
          </div>
        </div>
      </div>
    `;
    W.$("#modal-root").appendChild(modal);
    const close = () => modal.remove();
    modal.querySelector(".modal-close").addEventListener("click", close);
    modal.querySelector("#inventory-lead-rules-cancel").addEventListener("click", close);
    modal.addEventListener("click", (event) => {
      if (event.target === modal) close();
    });
    modal.querySelector("#inventory-lead-rules-save").addEventListener("click", async () => {
      const rules = {};
      const inputs = Array.from(modal.querySelectorAll("[data-lead-rule]"));
      for (const input of inputs) {
        const days = Math.round(Number(input.value));
        if (!Number.isFinite(days) || days < 1 || days > 180) {
          W.toast("物流时效必须是 1 到 180 天的整数", "error");
          input.focus();
          return;
        }
        rules[input.dataset.leadRule] = days;
      }
      const config = writeFbaLeadRules({ rules });
      let serverError = "";
      try {
        await W.api("/api/inventory-monitor-fba-lead", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rules: config.rules }),
        });
      } catch (error) {
        serverError = error.message;
      }
      detailView.prepareRows();
      detailView.renderTable(root);
      close();
      W.toast(
        serverError ? "本地已更新，服务端保存失败：" + serverError : "物流时效已更新",
        serverError ? "error" : "success",
      );
    });
    W.initIcons(modal);
  }

  function openDetail(root, row, scope, data, detailView) {
    const purchaseRows = (row.purchaseRows || []).slice().sort((a, b) => (
      text(b.orderTime).localeCompare(text(a.orderTime))
    ));
    const fbaRows = [];
    (data.fbaShipments || []).forEach((shipment) => {
      if (isCancelledFbaShipment(shipment)) return;
      const eta = fbaEta(shipment);
      (shipment.items || []).forEach((item) => {
        const itemModel = text(item.model || item.sku).split(/[-_]/)[0];
        const itemColor = normalizeColor(item.color || item.sku);
        const itemSite = fbaItemSite(item);
        const matches = scope === "sku"
          ? text(item.sku) === text(row.sku) && itemSite === text(row.site)
          : scope === "color"
            ? itemModel === text(row.model) && itemColor === normalizeColor(row.color) && itemSite === text(row.site)
            : itemModel === text(row.model) && itemSite === text(row.site);
        if (matches) {
          fbaRows.push({
            ...item,
            qty: num(item.qty) || fbaItemQty(item),
            groupId: shipment.groupId || item.groupId || "",
            status: shipment.status || item.status || "",
            recordState: shipment.recordState || item.recordState || "",
            channelName: shipment.channelName || item.channelName || "",
          auditAt: shipment.auditAt || item.auditAt || "",
          salesProcessingTime: shipment.salesProcessingTime || item.salesProcessingTime || "",
          shippedAt: fbaShippedAt(shipment) || item.shippedAt || "",
          shippingMode: shipment.shippingMode || item.shippingMode || "",
          shippingModeLabel: shipment.shippingModeLabel || item.shippingModeLabel || "",
          estimatedArrivalStart: shipment.estimatedArrivalStart || item.estimatedArrivalStart || "",
          estimatedArrivalEnd: shipment.estimatedArrivalEnd || item.estimatedArrivalEnd || "",
          logisticsTracking: shipment.logisticsTracking || item.logisticsTracking || null,
          site: itemSite,
          etaStart: eta.start,
          etaEnd: eta.end,
        });
        }
      });
    });
    fbaRows.sort((a, b) => (
      text(b.shippedAt || b.auditAt).localeCompare(text(a.shippedAt || a.auditAt))
    ));
    const shipmentRows = aggregateFbaRows(fbaRows)
      .sort((a, b) => text(b.shippedAt || b.auditAt).localeCompare(text(a.shippedAt || a.auditAt)));
    const purchaseFollowup = (item) => {
      if (Array.isArray(item.followupLogs) && item.followupLogs.length) {
        return item.followupLogs.join("\n");
      }
      if (text(item.followupText)) return text(item.followupText);
      const date = text(item.purchaseUserTime || item.updatedAt || item.orderTime);
      const note = text(item.remark || item.purchaseUserRemark || "-");
      if (!date || note.startsWith(date)) return note;
      return `${date} ${note}`;
    };
    const purchaseSection = scope === "model"
      ? `${purchaseRows.length ? `
          <div class="inventory-detail-scroll">
            <table class="data-table">
              <thead><tr><th>采购单号</th><th>SPU</th><th>供应商</th><th>采购时间</th><th class="num">数量</th><th>预计到仓</th><th>状态</th><th>采购跟进备注</th></tr></thead>
              <tbody>${purchaseRows.map((item, index) => `
                <tr data-detail-date="${esc(dateOnly(item.orderTime || item.purchaseUserTime || item.updatedAt))}" data-record-state="${esc(item.recordState || "in_transit")}">
                  <td><button type="button" class="link-button inventory-purchase-order-link" data-purchase-index="${index}" title="查看采购单详情">${esc(item.purchaseOrder || "-")}</button></td>
                  <td>${esc(item.spu)}</td>
                  <td>${esc(item.supplier)}</td>
                  <td>${esc(item.orderTime || "-")}</td>
                  <td class="num">${esc(fmtNum(item.recordState === "completed" ? item.warehouseQty : item.inTransitQty, 0))}</td>
                  <td>${esc(item.recordState === "completed" ? "-" : (item.expectedWarehouseTime || "-"))}</td>
                  <td>${esc(item.recordState === "completed" ? "已完结" : (item.productionState || item.sendOrderState || "在途中"))}</td>
                  <td class="purchase-followup-cell">
                    <button type="button" class="purchase-note" data-note="${esc(purchaseFollowup(item))}" title="${esc(purchaseFollowup(item))}">
                      <span>${esc(purchaseFollowup(item))}</span>
                    </button>
                  </td>
                </tr>
              `).join("")}</tbody>
            </table>
          </div>
        ` : `<p class="hint">当前型号没有国内采购明细。</p>`}`
      : `<p class="hint">国内采购单按型号级维护，无法拆分到${scope === "color" ? "花色" : "SKU"}；上方指标为该${scope === "color" ? "花色" : "SKU"}维度的国内仓库存。</p>`;
    const shipmentTable = scope === "sku"
      ? fbaRows.map((item) => {
        const info = fbaStatusInfo(item);
        return `
          <tr data-detail-date="${esc(dateOnly(item.shippedAt || item.auditAt))}" data-record-state="${esc(item.recordState || "in_transit")}"><td>${esc(item.sku)}</td><td><button type="button" class="link-button inventory-shipment-sku-link" data-shipment-group="${esc(item.groupId)}" title="查看该调拨单的 SKU 装箱明细">${esc(item.groupId)}</button></td><td>${fbaStatusTag(info)}</td><td>${fbaTrackingStatusCell(item)}</td><td>${esc(item.auditAt || "-")}</td><td>${esc(item.salesProcessingTime || "-")}</td><td>${esc(item.shippedAt || "-")}</td><td class="num">${esc(fmtNum(item.qty, 0))}</td><td>${esc(item.shippingModeLabel || fbaShippingModeLabel(item.shippingMode) || "-")}</td><td>${fbaEtaCell(item)}</td><td>${fbaLeadCell(item)}</td><td class="${info.overdue ? "inventory-anomaly-text" : "pf-na"}"${info.anomalyDetail ? ` title="${esc(info.anomalyDetail)}"` : ""}>${esc(info.note || "-")}</td></tr>
        `;
      }).join("")
      : shipmentRows.map((item) => {
        const info = fbaStatusInfo(item);
        return `
          <tr data-detail-date="${esc(dateOnly(item.shippedAt || item.auditAt))}" data-record-state="${esc(item.recordState || "in_transit")}"><td><button type="button" class="link-button inventory-shipment-sku-link" data-shipment-group="${esc(item.groupId)}" title="查看该调拨单的 SKU 装箱明细">${esc(item.groupId)}</button></td><td>${fbaStatusTag(info)}</td><td>${fbaTrackingStatusCell(item)}</td><td>${esc(item.auditAt || "-")}</td><td>${esc(item.salesProcessingTime || "-")}</td><td>${esc(item.shippedAt || "-")}</td><td class="num">${esc(fmtNum(item.qty, 0))}</td><td>${esc(item.shippingModeLabel || fbaShippingModeLabel(item.shippingMode) || "-")}</td><td>${fbaEtaCell(item)}</td><td>${fbaLeadCell(item)}</td><td class="${info.overdue ? "inventory-anomaly-text" : "pf-na"}"${info.anomalyDetail ? ` title="${esc(info.anomalyDetail)}"` : ""}>${esc(info.note || "-")}</td></tr>
        `;
      }).join("");
    const fbaHead = scope === "sku"
      ? "<tr><th>SKU</th><th>调拨单号</th><th>OA状态</th><th>物流状态</th><th>审核时间</th><th>销售处理</th><th>实际发货时间</th><th class=\"num\">数量</th><th>物流方式</th><th>预计妥投</th><th>时效</th><th>异常备注</th></tr>"
      : "<tr><th>调拨单号</th><th>OA状态</th><th>物流状态</th><th>审核时间</th><th>销售处理</th><th>实际发货时间</th><th class=\"num\">数量</th><th>物流方式</th><th>预计妥投</th><th>时效</th><th>异常备注</th></tr>";
    const hasFbaRows = shipmentRows.length > 0;
    const fbaRowCount = shipmentRows.length;
    const shipmentDetailByGroup = new Map(
      [...fbaRows, ...shipmentRows].map((item) => [item.groupId, item]).filter(([groupId]) => groupId),
    );
    const shipmentLinks = new Map(
      shipmentRows.map((item) => [item.groupId, item]),
    );
    const modal = document.createElement("div");
    modal.className = "modal-mask";
    modal.innerHTML = `
      <div class="modal inventory-detail-modal">
        <div class="modal-head">
          <h3>${esc(row.model || row.sku || row.color || "库存明细")}</h3>
          <button class="modal-close" aria-label="关闭">×</button>
        </div>
        <div class="modal-body">
          <div class="detail-metrics">
            <div><span>国内在仓</span><b>${esc(fmtNum(row.domesticInWarehouse, 0))}</b></div>
            <div><span>国内在途</span><b>${esc(fmtNum(row.domesticInTransit, 0))}</b></div>
            <div><span>FBA总库存</span><b>${esc(fmtNum(num(row.fbaInWarehouse) + num(row.fbaInTransit), 0))}</b></div>
            <div><span>FBA在途</span><b>${esc(fmtNum(row.fbaInTransit, 0))}</b></div>
          </div>
          <div class="inventory-detail-tabs" role="tablist" aria-label="库存明细视图">
            <button type="button" class="is-active" data-detail-tab="fba" role="tab" aria-selected="true">FBA 调拨明细 <span>${esc(fmtNum(shipmentRows.length, 0))}</span></button>
            <button type="button" data-detail-tab="purchase" role="tab" aria-selected="false">国内采购明细 <span>${esc(fmtNum(purchaseRows.length, 0))}</span></button>
          </div>
          <section class="inventory-detail-pane" data-detail-pane="fba">
            <div class="inventory-detail-toolbar">
              <span data-detail-count="fba">显示 ${esc(fmtNum(fbaRowCount, 0))} 条</span>
              <label>时间范围
                <select data-detail-days="fba">
                  <option value="7">近7天</option>
                  <option value="30" selected>近30天</option>
                  <option value="90">近90天</option>
                  <option value="0">全部</option>
                </select>
              </label>
            </div>
            <p class="hint">每个调拨单只展示一行，数量按整单汇总；OA 状态为“被打回”“作废”“取消”的订单不记录、不展示。多个 shipmentID 的物流状态和预计妥投日期按占比从高到低排列，某个字段全部 shipmentID 一致时不标次数，存在差异时显示全部取值及数量；追踪表中的 -1/-2 后缀不会显示。预计妥投优先取追踪文件，缺失时按筛选器中的物流时效规则估算。时效优先取实际妥投时间，否则取预计妥投时间，超过对应全局规则时标记“时效异常”；“OA状态待核对”表示历史 OA 在途单本次刷新未返回。时间筛选只隐藏已完结历史单，在途单始终保留。</p>
            ${hasFbaRows ? `
              <div class="inventory-detail-scroll">
                <table class="data-table">
                  <thead>${fbaHead}</thead>
                  <tbody>${shipmentTable}</tbody>
                </table>
              </div>
            ` : `<p class="hint">当前${scope === "model" ? "型号" : scope === "color" ? "花色" : "SKU"}没有 FBA 调拨记录。</p>`}
          </section>
          <section class="inventory-detail-pane" data-detail-pane="purchase" hidden>
            <div class="inventory-detail-toolbar">
              <span data-detail-count="purchase">显示 ${esc(fmtNum(purchaseRows.length, 0))} 条</span>
              <label>时间范围
                <select data-detail-days="purchase">
                  <option value="7">近7天</option>
                  <option value="30" selected>近30天</option>
                  <option value="90">近90天</option>
                  <option value="0">全部</option>
                </select>
              </label>
            </div>
            ${purchaseSection}
          </section>
        </div>
      </div>
    `;
    W.$("#modal-root").appendChild(modal);
    const close = () => modal.remove();
    modal.querySelector(".modal-close").addEventListener("click", close);
    modal.addEventListener("click", (event) => {
      if (event.target === modal) close();
    });
    modal.querySelectorAll("[data-shipment-group]").forEach((button) => {
      button.addEventListener("click", () => {
        const groupId = button.dataset.shipmentGroup;
        const shipment = shipmentDetailByGroup.get(groupId) || shipmentLinks.get(groupId);
        const skuItems = Array.isArray(shipment?.skuItems)
          ? shipment.skuItems
          : shipment
            ? [{
              sku: shipment.sku,
              site: shipment.site,
              color: shipment.color || shipment.sku,
              applyQty: shipment.applyQty,
              pickingQty: shipment.pickingQty,
              labelQty: shipment.labelQty,
              packingQty: shipment.packingQty,
              packingDate: shipment.packingDate,
            }]
            : [];
        const sortedItems = skuItems.slice().sort((a, b) => (
          text(a.sku).localeCompare(text(b.sku), "zh-CN", { numeric: true })
          || text(a.site).localeCompare(text(b.site))
        ));
        const totalPackingQty = sortedItems.reduce((sum, item) => sum + num(item.packingQty), 0);
        const skuDetail = document.createElement("div");
        skuDetail.className = "modal-mask inventory-shipment-sku-mask";
        skuDetail.innerHTML = `
          <div class="modal inventory-shipment-sku-modal" role="dialog" aria-modal="true" aria-labelledby="inventory-sku-detail-title">
            <div class="modal-head">
              <div>
                <h3 id="inventory-sku-detail-title">SKU 装箱明细</h3>
                <p class="inventory-shipment-sku-subtitle">${esc(groupId || "-")}</p>
              </div>
              <button class="modal-close" aria-label="关闭">×</button>
            </div>
            <div class="modal-body">
              <div class="inventory-shipment-sku-summary">
                <div><span>对应型号</span><b>${esc(row.model || "-")}</b></div>
                <div><span>SKU 数量</span><b>${esc(fmtNum(sortedItems.length, 0))}</b></div>
                <div><span>装箱合计</span><b>${esc(fmtNum(totalPackingQty, 0))}</b></div>
              </div>
              <div class="inventory-detail-scroll inventory-shipment-sku-scroll">
                <table class="data-table">
                  <thead><tr><th>SKU</th><th>花色</th><th class="num">装箱数量</th><th class="num">申请数量</th><th>装箱时间</th></tr></thead>
                  <tbody>${sortedItems.map((item) => `
                    <tr>
                      <td><strong>${esc(item.sku || "-")}</strong></td>
                      <td>${esc(item.color || "-")}</td>
                      <td class="num">${esc(fmtNum(item.packingQty, 0))}</td>
                      <td class="num">${esc(fmtNum(item.applyQty, 0))}</td>
                      <td>${esc(item.packingDate || "-")}</td>
                    </tr>
                  `).join("")}</tbody>
                </table>
              </div>
              ${totalPackingQty ? "" : `<p class="hint inventory-shipment-sku-empty">该调拨单尚未装箱，装箱数量为 0，可参考申请数量。</p>`}
            </div>
          </div>
        `;
        W.$("#modal-root").appendChild(skuDetail);
        const closeSkuDetail = () => skuDetail.remove();
        skuDetail.querySelector(".modal-close").addEventListener("click", closeSkuDetail);
        skuDetail.addEventListener("click", (event) => {
          if (event.target === skuDetail) closeSkuDetail();
        });
        W.initIcons(skuDetail);
      });
    });
    modal.querySelectorAll("[data-detail-tab]").forEach((button) => {
      button.addEventListener("click", () => {
        const tab = button.dataset.detailTab;
        modal.querySelectorAll("[data-detail-tab]").forEach((item) => {
          const active = item === button;
          item.classList.toggle("is-active", active);
          item.setAttribute("aria-selected", active ? "true" : "false");
        });
        modal.querySelectorAll("[data-detail-pane]").forEach((pane) => {
          pane.hidden = pane.dataset.detailPane !== tab;
        });
      });
    });
    const applyDetailFilter = (paneName) => {
      const pane = modal.querySelector(`[data-detail-pane="${paneName}"]`);
      const select = modal.querySelector(`[data-detail-days="${paneName}"]`);
      const count = modal.querySelector(`[data-detail-count="${paneName}"]`);
      if (!pane || !select || !count) return;
      const cutoff = shanghaiCutoff(select.value);
      const rows = Array.from(pane.querySelectorAll("tbody tr[data-detail-date]"));
      let visible = 0;
      rows.forEach((tr) => {
        const active = tr.dataset.recordState === "in_transit";
        const date = dateOnly(tr.dataset.detailDate);
        const show = !cutoff || active || (date && date >= cutoff);
        tr.hidden = !show;
        if (show) visible += 1;
      });
      count.textContent = `显示 ${fmtNum(visible, 0)} / ${fmtNum(rows.length, 0)} 条`;
    };
    modal.querySelectorAll("[data-detail-days]").forEach((select) => {
      select.addEventListener("change", () => applyDetailFilter(select.dataset.detailDays));
    });
    applyDetailFilter("fba");
    applyDetailFilter("purchase");
    modal.querySelectorAll(".purchase-note").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        showFloatingNote(button, button.dataset.note || button.textContent || "");
      });
    });
    modal.querySelectorAll("[data-purchase-index]").forEach((button) => {
      button.addEventListener("click", () => {
        openPurchaseDetail(purchaseRows[Number(button.dataset.purchaseIndex)]);
      });
    });
    W.initIcons(modal);
  }

  const view = {
    _name: "inventory-model",
    _scope: "model",
    data: null,
    snapshots: [],
    rows: [],
    tableRows: [],
    syncRunning: false,
    state: {
      scope: "model",
      query: "",
      model: "",
      site: "",
      sales: "",
      category: "",
      planTime: "",
      status: "",
      onlyActive: true,
      page: 1,
      pageSize: 100,
      filteredCount: 0,
      selectedDates: [],
    },

    render(root) {
      const cfg = SCOPES[this._name] || SCOPES["inventory-model"];
      this.state.scope = this._scope;
      this.state.page = 1;
      root.innerHTML = `
        <div class="page-head">
          <div>
            <h1>库存监控 · ${esc(cfg.title)}</h1>
            <p>${esc(cfg.desc)}</p>
          </div>
          <div class="head-actions">
            ${SNAPSHOT_MODE ? `<span class="tag green">团队只读快照</span>` : `
              <button class="btn" id="inventory-update-team-link" title="生成最新在途库存快照并发布到团队链接">
                <i data-lucide="Link2"></i>更新团队链接
              </button>
              <button class="btn" id="inventory-refresh" data-lucide-icon="RefreshCw"><i data-lucide="RefreshCw"></i>同步OA</button>
            `}
          </div>
        </div>
        ${SNAPSHOT_MODE ? "" : `
          <div class="category-team-progress" id="inventory-team-progress" hidden>
            <div class="hstack">
              <span id="inventory-team-label">准备更新...</span>
              <span id="inventory-team-pct">0%</span>
            </div>
            <div class="progress"><div id="inventory-team-bar" style="width:0%"></div></div>
          </div>
        `}
        <div id="inventory-summary" class="inventory-summary-shell"></div>
        <div class="inventory-toolbar">
          <div class="inventory-search">
            <i data-lucide="Search"></i>
            <input id="inventory-query" placeholder="搜索型号、花色、SKU、账号" />
          </div>
          <select id="inventory-model-filter"><option value="">全部型号</option></select>
          ${this._scope === "model" ? `
            <select id="inventory-sales-filter"><option value="">全部销售</option></select>
            <select id="inventory-category-filter"><option value="">全部分类</option></select>
            <select id="inventory-plan-filter"><option value="">全部企划</option></select>
          ` : ""}
          <select id="inventory-site-filter"><option value="">全部站点</option></select>
          <select id="inventory-status-filter">
            <option value="">全部状态</option>
            <option value="正常销售中">正常销售中</option>
            <option value="重点推广">重点推广</option>
            <option value="新品推广中">新品推广中</option>
            <option value="暂停销售">暂停销售</option>
            <option value="商品清仓中">商品清仓中</option>
          </select>
          <div class="inventory-date-picker" id="inventory-date-filter">
            <button type="button" class="inventory-date-trigger" id="inventory-date-toggle" aria-expanded="false">
              <span id="inventory-date-label">最新</span><i data-lucide="ChevronDown"></i>
            </button>
            <div class="inventory-date-menu" id="inventory-date-menu" hidden>
              <button type="button" class="inventory-date-latest" data-inventory-date-latest><span>最新</span><i data-lucide="Check"></i></button>
              <div id="inventory-date-options"></div>
            </div>
          </div>
          ${SNAPSHOT_MODE ? "" : `
            <button type="button" class="btn btn-sm inventory-lead-rules-trigger" id="inventory-lead-rules">
              <i data-lucide="SlidersHorizontal"></i>调整物流时效
            </button>
          `}
          <label class="inventory-check"><input type="checkbox" id="inventory-active" checked />仅看有库存/在途</label>
          <span class="inventory-source" id="inventory-source"></span>
        </div>
        <div id="inventory-table"></div>
      `;
      root.querySelector("#inventory-query").addEventListener("input", (event) => {
        this.state.query = event.target.value;
        this.state.page = 1;
        this.renderTable(root);
      });
      root.querySelector("#inventory-model-filter").addEventListener("change", (event) => {
        this.state.model = event.target.value;
        this.state.page = 1;
        this.renderTable(root);
      });
      const salesFilter = root.querySelector("#inventory-sales-filter");
      if (salesFilter) salesFilter.addEventListener("change", (event) => {
        this.state.sales = event.target.value;
        this.state.page = 1;
        this.renderTable(root);
      });
      const categoryFilter = root.querySelector("#inventory-category-filter");
      if (categoryFilter) categoryFilter.addEventListener("change", (event) => {
        this.state.category = event.target.value;
        this.state.page = 1;
        this.renderTable(root);
      });
      const planFilter = root.querySelector("#inventory-plan-filter");
      if (planFilter) planFilter.addEventListener("change", (event) => {
        this.state.planTime = event.target.value;
        this.state.page = 1;
        this.renderTable(root);
      });
      root.querySelector("#inventory-site-filter").addEventListener("change", (event) => {
        this.state.site = event.target.value;
        this.state.page = 1;
        this.renderTable(root);
      });
      root.querySelector("#inventory-status-filter").addEventListener("change", (event) => {
        this.state.status = event.target.value;
        this.state.page = 1;
        this.renderTable(root);
      });
      const dateFilter = root.querySelector("#inventory-date-filter");
      const dateToggle = root.querySelector("#inventory-date-toggle");
      const dateMenu = root.querySelector("#inventory-date-menu");
      dateToggle.addEventListener("click", () => {
        dateMenu.hidden = !dateMenu.hidden;
        dateToggle.setAttribute("aria-expanded", dateMenu.hidden ? "false" : "true");
      });
      dateMenu.addEventListener("click", (event) => {
        if (!event.target.closest("[data-inventory-date-latest]")) return;
        this.state.selectedDates = [];
        this.state.page = 1;
        dateMenu.hidden = true;
        dateToggle.setAttribute("aria-expanded", "false");
        this.updateDateLabel(root);
        this.load(root, true, []);
      });
      dateMenu.addEventListener("change", (event) => {
        const checkbox = event.target.closest("[data-inventory-date]");
        if (!checkbox) return;
        const selected = new Set(this.state.selectedDates);
        if (checkbox.checked) selected.add(checkbox.value);
        else selected.delete(checkbox.value);
        this.state.selectedDates = Array.from(selected).sort().reverse();
        this.state.page = 1;
        this.updateDateLabel(root);
        this.load(root, true, this.state.selectedDates);
      });
      dateFilter.addEventListener("focusout", () => {
        setTimeout(() => {
          if (!dateFilter.contains(document.activeElement)) {
            dateMenu.hidden = true;
            dateToggle.setAttribute("aria-expanded", "false");
          }
        }, 0);
      });
      const leadRulesButton = root.querySelector("#inventory-lead-rules");
      if (leadRulesButton) leadRulesButton.addEventListener("click", () => {
        openFbaLeadRulesModal(root, this);
      });
      root.querySelector("#inventory-active").addEventListener("change", (event) => {
        this.state.onlyActive = event.target.checked;
        this.state.page = 1;
        this.renderTable(root);
      });
      const refreshButton = root.querySelector("#inventory-refresh");
      if (refreshButton) refreshButton.addEventListener("click", () => this.sync(root, true));
      const teamLinkButton = root.querySelector("#inventory-update-team-link");
      if (teamLinkButton) teamLinkButton.addEventListener("click", () => this.updateTeamLink(root));
      this.load(root);
    },

    afterRender() {},

    dailySyncKey() {
      return `wb.inventoryDailySync:${shanghaiDate(Date.now())}`;
    },

    setTeamProgress(root, pct, message) {
      const box = root.querySelector("#inventory-team-progress");
      if (!box) return;
      box.hidden = false;
      const bar = root.querySelector("#inventory-team-bar");
      const label = root.querySelector("#inventory-team-label");
      const value = root.querySelector("#inventory-team-pct");
      if (bar) bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
      if (label && message) label.textContent = message;
      if (value) value.textContent = `${Math.round(pct)}%`;
    },

    async pollTeamJob(root, jobId) {
      for (;;) {
        const job = await W.api("/api/inventory-team-link/status");
        if (!job || job.id !== jobId) {
          await delay(1000);
          continue;
        }
        this.setTeamProgress(root, job.progress || 0, job.message || job.stage || "更新中...");
        if (job.done) {
          if (!job.ok) throw new Error(job.error || "在途库存团队链接更新失败");
          return job;
        }
        await delay(1000);
      }
    },

    async updateTeamLink(root) {
      const button = root.querySelector("#inventory-update-team-link");
      this.setTeamProgress(root, 0, "正在创建在途库存团队链接更新任务...");
      if (button) {
        button.disabled = true;
        button.innerHTML = `<i data-lucide="LoaderCircle" class="spin"></i>更新中...`;
        W.initIcons(button);
      }
      try {
        const result = await W.api("/api/inventory-team-link/update", {
          method: "POST",
          body: "{}",
        });
        const jobId = result.jobId || result.job?.id;
        if (!jobId) throw new Error(result.error || "无法获取更新任务");
        const job = await this.pollTeamJob(root, jobId);
        this.setTeamProgress(root, 100, job.message || "更新完成");
        W.toast(job.message || "在途库存团队链接已更新", "success");
        this.showTeamLinkModal({ ...job, link: INVENTORY_TEAM_LINK });
      } catch (error) {
        W.toast(error.message || "团队链接更新失败", "error");
      } finally {
        setTimeout(() => {
          const box = root.querySelector("#inventory-team-progress");
          if (box) box.hidden = true;
        }, 1200);
        if (button) {
          button.disabled = false;
          button.innerHTML = `<i data-lucide="Link2"></i>更新团队链接`;
          W.initIcons(button);
        }
      }
    },

    showTeamLinkModal(result) {
      const link = result.link || INVENTORY_TEAM_LINK;
      const modalRoot = document.querySelector("#modal-root");
      if (!modalRoot) return;
      const mask = document.createElement("div");
      mask.className = "modal-mask";
      mask.innerHTML = `
        <div class="modal" style="max-width:620px">
          <div class="modal-head">
            <h3>在途库存追踪团队链接</h3>
            <button class="modal-close" type="button" data-close aria-label="关闭"><i data-lucide="X"></i></button>
          </div>
          <div class="modal-body">
            <p style="margin:0 0 10px;color:var(--ink-2)">${esc(result.message || "")}</p>
            <p style="margin:0 0 12px;word-break:break-all"><a href="${esc(link)}" target="_blank" rel="noopener">${esc(link)}</a></p>
            ${result.log?.length ? `<details><summary style="cursor:pointer;color:var(--muted);font-size:13px">查看更新日志</summary><pre class="team-publish-log">${esc(result.log.join("\n\n"))}</pre></details>` : ""}
          </div>
          <div class="inventory-team-link-actions">
            <button class="btn" type="button" data-copy><i data-lucide="Copy"></i>复制链接</button>
            <button class="btn btn-primary" type="button" data-open><i data-lucide="ExternalLink"></i>打开链接</button>
            <button class="btn" type="button" data-close>关闭</button>
          </div>
        </div>
      `;
      modalRoot.appendChild(mask);
      W.initIcons(mask);
      mask.querySelectorAll("[data-close]").forEach((element) => (
        element.addEventListener("click", () => mask.remove())
      ));
      mask.addEventListener("click", (event) => {
        if (event.target === mask) mask.remove();
      });
      mask.querySelector("[data-copy]").addEventListener("click", () => {
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(link)
            .then(() => W.toast("团队链接已复制", "success"))
            .catch(() => W.toast("复制失败，请手动复制", "error"));
        } else {
          W.toast("当前浏览器不支持自动复制，请手动复制", "error");
        }
      });
      mask.querySelector("[data-open]").addEventListener("click", () => {
        window.open(link, "_blank", "noopener");
      });
    },

    async sync(root, manual, options = {}) {
      if (SNAPSHOT_MODE) return;
      if (this.syncRunning) return;
      const key = this.dailySyncKey();
      if (!manual && !options.stale) {
        try {
          if (localStorage.getItem(key) === "1") return;
          localStorage.setItem(key, "1");
        } catch {
          /* 存储不可用时仍执行当天首次同步 */
        }
      }
      this.syncRunning = true;
      const button = root.querySelector("#inventory-refresh");
      if (button) {
        button.disabled = true;
        button.innerHTML = `<i data-lucide="LoaderCircle" class="spin"></i>同步中`;
        W.initIcons(button);
      }
      try {
        let result = await W.api("/api/inventory-monitor-sync", { method: "POST" });
        let waitingForRunningSync = false;
        while (result.busy) {
          if (!waitingForRunningSync) {
            waitingForRunningSync = true;
            W.toast("已有库存同步任务正在执行，完成后会自动刷新", "info");
          }
          if (button) {
            button.innerHTML = `<i data-lucide="LoaderCircle" class="spin"></i>等待同步`;
            W.initIcons(button);
          }
          await delay(4000);
          const status = await W.api("/api/inventory-monitor-sync-status");
          if (status.running) {
            const progress = String(status.progress || "").replace(/^\[inventory-sync\]\s*/, "").slice(0, 28);
            if (button) {
              button.innerHTML = `<i data-lucide="LoaderCircle" class="spin"></i>${W.esc(progress || "等待同步")}`;
              W.initIcons(button);
            }
            continue;
          }
          result = status.lastResult || { ok: true, message: "库存同步任务已结束" };
        }
        if (!result.ok && result.needLogin) {
          if (manual || options.stale) showOaLoginModal(() => this.sync(root, true));
          else W.toast("库存监控今日尚未同步，请登录 OA 后重试", "info");
          return;
        }
        if (!result.ok) throw new Error(result.message || result.error || "同步失败");
        this.data = null;
        dataCache.clear();
        this.state.selectedDates = [];
        await this.load(root, true, []);
        W.toast("库存数据已同步", "success");
      } catch (error) {
        W.toast(error.message || "同步失败", "error");
        try { localStorage.removeItem(key); } catch {}
      } finally {
        this.syncRunning = false;
        if (button) {
          button.disabled = false;
          button.innerHTML = `<i data-lucide="RefreshCw"></i>同步OA`;
          W.initIcons(button);
        }
      }
    },

    async load(root, force, dates) {
      const tableRoot = root.querySelector("#inventory-table");
      tableRoot.innerHTML = `<div class="empty-state"><p>正在读取库存数据…</p></div>`;
      try {
        const selectedDates = Array.isArray(dates)
          ? dates.filter(Boolean)
          : dates
            ? [dates]
            : this.state.selectedDates.slice();
        const requests = selectedDates.length ? selectedDates : [""];
        const loaded = await Promise.all(requests.map(async (date) => ({
          requestedDate: date,
          data: await loadData(force, date),
        })));
        this.snapshots = loaded.map(({ requestedDate, data }) => ({
          date: data.selectedDate || requestedDate || "latest",
          data,
          rows: this.buildRows(data),
        }));
        this.data = this.snapshots[0] ? this.snapshots[0].data : null;
        if (!this.data) {
          tableRoot.innerHTML = `<div class="empty-state"><p>没有可用的库存快照</p></div>`;
          return;
        }
        if (this.data.fbaLeadRules && typeof this.data.fbaLeadRules === "object") {
          writeFbaLeadRules(this.data.fbaLeadRules);
        }
        root.dataset.inventorySkuRows = String(this.snapshots.reduce((sum, snapshot) => sum + (snapshot.data.skuInventory || []).length, 0));
        root.dataset.inventoryColors = String(this.snapshots.reduce((sum, snapshot) => sum + (snapshot.data.colors || []).length, 0));
        this.state.selectedDates = selectedDates;
        this.prepareRows();
        root.dataset.inventoryPreparedRows = String(this.rows.length);
        root.dataset.inventoryHn0010Rows = String(this.rows.filter((row) => text(row.model) === "HN0010S27").length);
        this.fillFilters(root);
        this.renderTable(root);
        const todayCn = shanghaiDate(Date.now());
        const snapshotCn = this.data.updatedAt ? shanghaiDate(this.data.updatedAt) : "";
        if (!SNAPSHOT_MODE && snapshotCn !== todayCn) this.sync(root, false, { stale: true });
      } catch (error) {
        tableRoot.innerHTML = `<div class="empty-state"><p>库存数据读取失败：${esc(error.message)}</p></div>`;
      }
    },

    buildRows(data) {
      if (!data) return [];
      if (SNAPSHOT_MODE && data.precomputedRows) {
        return Array.isArray(data.precomputedRows[this._scope])
          ? data.precomputedRows[this._scope]
          : [];
      }
      return this._scope === "model"
        ? buildModelRows(data)
        : this._scope === "color"
          ? buildColorRows(data)
          : buildSkuRows(data);
    },

    prepareRows() {
      const snapshots = this.snapshots.length
        ? this.snapshots
        : this.data
          ? [{ date: this.data.selectedDate || "latest", data: this.data, rows: this.buildRows(this.data) }]
          : [];
      this.rows = snapshots.flatMap((snapshot) => (
        snapshot.rows.map((row) => ({ ...row, snapshotDate: snapshot.date }))
      ));
    },

    fillFilters(root) {
      const models = Array.from(new Set(this.rows.map((row) => text(row.model)).filter(Boolean))).sort((a, b) => {
        const aNumeric = /^\d+$/.test(a);
        const bNumeric = /^\d+$/.test(b);
        if (aNumeric !== bNumeric) return aNumeric ? 1 : -1;
        return a.localeCompare(b, "zh-CN", { numeric: true });
      });
      const sites = Array.from(new Set(this.rows.map((row) => text(row.site)).filter(Boolean))).sort();
      const modelSelect = root.querySelector("#inventory-model-filter");
      const siteSelect = root.querySelector("#inventory-site-filter");
      modelSelect.innerHTML = `<option value="">全部型号</option>${models.map((value) => `<option value="${esc(value)}">${esc(value)}</option>`).join("")}`;
      siteSelect.innerHTML = `<option value="">全部站点</option>${sites.map((value) => `<option value="${esc(value)}">${esc(value)}</option>`).join("")}`;
      if (this._scope === "model") {
        const splitOptions = (values) => Array.from(new Set(values
          .flatMap((value) => text(value).split(" / "))
          .map((value) => value.trim())
          .filter((value) => value && !value.startsWith("+"))))
          .sort((a, b) => a.localeCompare(b, "zh-CN"));
        const salesOptions = splitOptions(this.rows.map((row) => row.salesText));
        const categoryOptions = splitOptions(this.rows.map((row) => row.categoryText));
        const planOptions = splitOptions(this.rows.map((row) => row.planTimeText));
        root.querySelector("#inventory-sales-filter").innerHTML = `<option value="">全部销售</option>${salesOptions.map((value) => `<option value="${esc(value)}">${esc(value)}</option>`).join("")}`;
        root.querySelector("#inventory-category-filter").innerHTML = `<option value="">全部分类</option>${categoryOptions.map((value) => `<option value="${esc(value)}">${esc(value)}</option>`).join("")}`;
        root.querySelector("#inventory-plan-filter").innerHTML = `<option value="">全部企划</option>${planOptions.map((value) => `<option value="${esc(value)}">${esc(value)}</option>`).join("")}`;
      }
      const history = Array.from(new Set(
        this.snapshots.flatMap((snapshot) => snapshot.data.history || []),
      )).sort().reverse();
      const selectedDates = new Set(this.state.selectedDates);
      root.querySelector("#inventory-date-options").innerHTML = history.map((date) => `
        <label class="inventory-date-option">
          <input type="checkbox" data-inventory-date value="${esc(date)}"${selectedDates.has(date) ? " checked" : ""}>
          <span>${esc(date)}</span>
        </label>
      `).join("");
      this.updateDateLabel(root);
      const updated = this.data.updatedAt ? new Date(this.data.updatedAt).toLocaleString("zh-CN", { hour12: false }) : "未同步";
      const purchaseStates = this.data.sources && this.data.sources.purchaseInTransit && this.data.sources.purchaseInTransit.recordStates;
      const fbaStates = this.data.sources && this.data.sources.fbaInTransit && this.data.sources.fbaInTransit.recordStates;
      const historyText = purchaseStates || fbaStates
        ? ` · 采购 在途${fmtNum(purchaseStates && purchaseStates.in_transit, 0)}/已完结${fmtNum(purchaseStates && purchaseStates.completed, 0)} · FBA 在途${fmtNum(fbaStates && fbaStates.in_transit, 0)}/已完结${fmtNum(fbaStates && fbaStates.completed, 0)}`
        : "";
      const snapshotLabel = this.state.selectedDates.length
        ? `快照 ${this.state.selectedDates.join("、")}`
        : "最新快照";
      root.querySelector("#inventory-source").textContent = `${snapshotLabel} · 数据更新 ${updated}${historyText}`;
    },

    updateDateLabel(root) {
      const label = root.querySelector("#inventory-date-label");
      const latest = root.querySelector("[data-inventory-date-latest]");
      if (!label) return;
      const count = this.state.selectedDates.length;
      label.textContent = count === 0
        ? "最新"
        : count === 1
          ? this.state.selectedDates[0]
          : `已选 ${count} 天`;
      if (latest) latest.setAttribute("aria-pressed", count === 0 ? "true" : "false");
    },

    renderTable(root) {
      if (!this.data) return;
      const filtered = filterRows(this.rows, this.state);
      this.state.filteredCount = filtered.length;
      const pageSize = this.state.selectedDates.length > 1
        ? Math.max(this.state.pageSize, filtered.length)
        : this.state.pageSize;
      const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
      this.state.page = Math.min(this.state.page, pages);
      const start = (this.state.page - 1) * pageSize;
      this.tableRows = filtered.slice(start, start + pageSize);
      const primarySnapshot = this.snapshots.find((snapshot) => snapshot.date === this.tableRows[0]?.snapshotDate)
        || this.snapshots[0];
      const summaryRows = primarySnapshot
        ? filterRows(primarySnapshot.rows.map((row) => ({ ...row, snapshotDate: primarySnapshot.date })), this.state)
        : filtered;
      const summaryData = primarySnapshot ? primarySnapshot.data : this.data;
      const summaryState = { ...this.state, filteredCount: summaryRows.length };
      root.querySelector("#inventory-summary").innerHTML = renderSummary(summarize(summaryRows, this._scope, summaryData), summaryState, summaryData);
      const tableRoot = root.querySelector("#inventory-table");
      tableRoot.innerHTML = renderSnapshotTables(this.tableRows, this.state) + renderPager(this.state, filtered.length, pageSize);
      tableRoot.querySelectorAll("[data-page]").forEach((button) => {
        button.addEventListener("click", () => {
          this.state.page = Number(button.dataset.page);
          this.renderTable(root);
        });
      });
      tableRoot.querySelectorAll(".inventory-detail").forEach((button) => {
        button.addEventListener("click", async () => {
          const row = this.tableRows[Number(button.dataset.index)];
          const snapshot = this.snapshots.find((item) => item.date === row?.snapshotDate) || this.snapshots[0];
          if (SNAPSHOT_MODE && snapshot && row) {
            const label = button.textContent;
            button.disabled = true;
            button.textContent = "加载中…";
            try {
              const details = await loadSnapshotDetails(row.site);
              row.purchaseRows = details.purchaseRowsByModelKey?.[row.key] || [];
              snapshot.data = {
                ...snapshot.data,
                fbaShipments: details.fbaShipments || [],
              };
            } catch (error) {
              button.textContent = label;
              button.disabled = false;
              W.toast(error.message || "团队库存明细读取失败", "error");
              return;
            }
            button.textContent = label;
            button.disabled = false;
          }
          openDetail(root, row, this._scope, snapshot ? snapshot.data : this.data, this);
        });
      });
      W.initIcons(root);
    },
  };

  Object.keys(SCOPES).forEach((key) => {
    const instance = Object.create(view);
    instance._name = key;
    instance._scope = key.replace("inventory-", "");
    instance.data = null;
    instance.rows = [];
    instance.tableRows = [];
    instance.state = { ...view.state, scope: instance._scope };
    W.views[key] = instance;
  });
})();
