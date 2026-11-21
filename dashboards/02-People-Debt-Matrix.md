---
title: "02 — People Debt Matrix (Grouped by Person & Year/Cycle Cascade)"
tags: [dashboard, people, debt, interactive]
---

# 🤝 Bảng Công Nợ Cá Nhân (Search, Avatar, Year↔Cycle Cascade & Sort)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]] • [[dashboards/08-System-Settings|⚙️ System Settings]]

```dataviewjs
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0)));
const uiCode = await app.vault.adapter.read("dashboards/_views/ui_components.js");
const ui = new Function(uiCode)();

function slugifyVi(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d").replace(/Đ/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

try {
  const rawSnap = await app.vault.adapter.read("dashboards/_data/neon_snapshot.json");
  const snap = JSON.parse(rawSnap);
  const debts = snap.debts || [];
  const peopleMeta = {};
  (snap.people || []).forEach((p) => {
    if (p.person_name) peopleMeta[String(p.person_name).toLowerCase()] = p;
  });

  const allCycles = Array.from(new Set(debts.map((d) => d.debt_cycle_tag).filter(Boolean))).sort().reverse();
  const allYears = Array.from(new Set(allCycles.map((c) => c.slice(0, 4)).filter(Boolean))).sort().reverse();
  const allPeopleNames = Array.from(new Set(debts.map((d) => d.person_name).filter(Boolean))).sort();

  const state = {
    mode: "person",
    search: "",
    year: "ALL",
    cycle: "ALL",
    person: "ALL",
    actionFilter: "UNPAID", // UNPAID | ALL | PAID | HAS_SHEET
    sortKey: "net_debt",
    sortDir: "desc",
    personSorts: {}, // per-person independent sort: { [personName]: { key, dir } }
  };

  const root = dv.el("div", "");
  root.style.cssText = "font-family:var(--font-interface);";

  const filterBar = document.createElement("div");
  filterBar.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;align-items:center;background:var(--background-secondary);padding:10px 12px;border-radius:10px;margin-bottom:14px;border:1px solid var(--background-modifier-border);";

  const searchBox = document.createElement("div");
  searchBox.className = "fin-search-box";
  searchBox.innerHTML = `<span style="opacity:0.75;font-size:12px;">🔍</span>`;
  const searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.placeholder = "Tìm tên người, kỳ nợ, số tiền...";
  const clearSearchBtn = document.createElement("button");
  clearSearchBtn.type = "button";
  clearSearchBtn.className = "fin-clear-btn fin-tip";
  clearSearchBtn.setAttribute("data-tip", "Xoá từ khoá tìm kiếm");
  clearSearchBtn.setAttribute("aria-label", "Xoá từ khoá tìm kiếm");
  clearSearchBtn.innerHTML = ui.CLEAR_ICON_SVG;
  const syncClearBtn = () => clearSearchBtn.classList.toggle("visible", String(searchInput.value || "").length > 0);
  searchInput.oninput = (e) => { state.search = e.target.value; syncClearBtn(); render(); };
  clearSearchBtn.onclick = () => {
    searchInput.value = "";
    state.search = "";
    syncClearBtn();
    render();
    searchInput.focus();
  };
  searchBox.appendChild(searchInput);
  searchBox.appendChild(clearSearchBtn);
  filterBar.appendChild(searchBox);

  const modePicker = ui.createAutocompleteSelect({
    options: [
      { value: "person", label: "👤 Gộp theo Người" },
      { value: "cycle", label: "📅 Chi tiết theo Kỳ" },
    ],
    value: state.mode,
    defaultValue: "person",
    placeholder: "Chế độ",
    width: "155px",
    tooltipPrefix: "Chế độ xem",
    onChange: (v) => { state.mode = v; render(); },
  });
  filterBar.appendChild(modePicker.el);

  const personOptions = [
    { value: "ALL", label: `Tất cả người (${allPeopleNames.length})`, img: "" },
    ...allPeopleNames.map((name) => {
      const meta = peopleMeta[name.toLowerCase()] || {};
      return { value: name, label: name, sublabel: meta.person_label || "", img: meta.image_url || "" };
    }),
  ];
  const personPicker = ui.createAutocompleteSelect({
    options: personOptions,
    value: state.person,
    defaultValue: "ALL",
    placeholder: "Chọn người...",
    width: "170px",
    showAvatar: true,
    tooltipPrefix: "Lọc người",
    onChange: (v) => { state.person = v; render(); },
  });
  filterBar.appendChild(personPicker.el);

  const actionPicker = ui.createAutocompleteSelect({
    options: [
      { value: "UNPAID", label: "🔥 Còn nợ (Cần Repay)" },
      { value: "PAID", label: "✅ Đã trả hết (= 0)" },
      { value: "HAS_SHEET", label: "📄 Có Google Sheet" },
      { value: "ALL", label: "📋 Tất cả trạng thái" },
    ],
    value: state.actionFilter,
    defaultValue: "UNPAID",
    placeholder: "Thao tác / Trạng thái",
    width: "180px",
    tooltipPrefix: "Lọc trạng thái",
    onChange: (v) => { state.actionFilter = v; render(); },
  });
  filterBar.appendChild(actionPicker.el);

  const sortLabels = {
    net_debt: "Còn nợ",
    total_original: "Tổng gốc",
    total_cashback: "Cashback",
    total_final_price: "Phải trả",
    total_repaid: "Đã trả",
  };
  const sortPicker = ui.createAutocompleteSelect({
    options: [
      { value: "net_debt:desc", label: "⇅ Còn nợ (Lớn → Nhỏ)" },
      { value: "net_debt:asc", label: "⇅ Còn nợ (Nhỏ → Lớn)" },
      { value: "total_original:desc", label: "⇅ Tổng gốc (Lớn → Nhỏ)" },
      { value: "total_original:asc", label: "⇅ Tổng gốc (Nhỏ → Lớn)" },
      { value: "total_cashback:desc", label: "⇅ Cashback (Lớn → Nhỏ)" },
      { value: "total_final_price:desc", label: "⇅ Phải trả (Lớn → Nhỏ)" },
      { value: "total_repaid:desc", label: "⇅ Đã trả (Lớn → Nhỏ)" },
    ],
    value: `${state.sortKey}:${state.sortDir}`,
    defaultValue: "net_debt:desc",
    placeholder: "Sắp xếp theo...",
    width: "185px",
    tooltipPrefix: "Đang sắp xếp theo",
    onChange: (v) => {
      const [k, d] = String(v).split(":");
      state.sortKey = k || "net_debt";
      state.sortDir = d || "desc";
      render();
    },
  });
  filterBar.appendChild(sortPicker.el);

  const buildCycleOptionsForYear = (yr) => {
    const filteredCycles = yr === "ALL" ? allCycles : allCycles.filter((c) => c.startsWith(`${yr}-`));
    return [
      { value: "ALL", label: yr === "ALL" ? `♾️ Tất cả kỳ (${filteredCycles.length})` : `♾️ Cả năm ${yr} (${filteredCycles.length} kỳ)` },
      ...filteredCycles.map((c) => ({ value: c, label: `📅 Kỳ ${c}` })),
    ];
  };

  let cyclePicker = null;
  const yearPicker = ui.createAutocompleteSelect({
    options: [
      { value: "ALL", label: "♾️ Tất cả năm" },
      ...allYears.map((y) => ({ value: y, label: `🗓️ Năm ${y}` })),
    ],
    value: state.year,
    placeholder: "Chọn năm...",
    width: "140px",
    onChange: (newYear) => {
      state.year = newYear;
      // Cascade Year -> Cycle consistently
      if (newYear === "ALL") {
        state.cycle = "ALL";
      } else if (state.cycle !== "ALL" && !state.cycle.startsWith(`${newYear}-`)) {
        state.cycle = "ALL";
      }
      cyclePicker.setOptions(buildCycleOptionsForYear(state.year), state.cycle);
      updateEntireBtn();
      render();
    },
  });
  filterBar.appendChild(yearPicker.el);

  cyclePicker = ui.createAutocompleteSelect({
    options: buildCycleOptionsForYear(state.year),
    value: state.cycle,
    placeholder: "Chọn kỳ nợ...",
    width: "170px",
    onChange: (newCycle) => {
      state.cycle = newCycle;
      // Cascade Cycle -> Year consistently
      if (newCycle !== "ALL") {
        const yr = newCycle.slice(0, 4);
        if (state.year !== yr) {
          state.year = yr;
          yearPicker.setValue(yr);
          cyclePicker.setOptions(buildCycleOptionsForYear(yr), newCycle);
        }
      }
      updateEntireBtn();
      render();
    },
  });
  filterBar.appendChild(cyclePicker.el);

  const entireBtn = document.createElement("button");
  entireBtn.type = "button";
  entireBtn.textContent = "♾️ Entire Year / All";
  entireBtn.style.cssText = "height:32px;padding:0 10px;border-radius:7px;cursor:pointer;font-size:12px;font-weight:700;border:1px solid var(--interactive-accent);";
  function updateEntireBtn() {
    const isAll = state.year === "ALL" && state.cycle === "ALL";
    entireBtn.style.background = isAll ? "var(--interactive-accent)" : "var(--background-primary)";
    entireBtn.style.color = isAll ? "var(--text-on-accent)" : "var(--text-normal)";
  }
  entireBtn.onclick = () => {
    state.year = "ALL";
    state.cycle = "ALL";
    yearPicker.setValue("ALL");
    cyclePicker.setOptions(buildCycleOptionsForYear("ALL"), "ALL");
    updateEntireBtn();
    render();
  };
  updateEntireBtn();
  filterBar.appendChild(entireBtn);

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.textContent = "↺ Reset";
  resetBtn.title = "Đưa toàn bộ bộ lọc & sắp xếp về mặc định";
  resetBtn.style.cssText = "height:32px;padding:0 10px;border-radius:7px;cursor:pointer;font-size:12px;font-weight:700;border:1px solid var(--background-modifier-border);background:var(--background-primary);color:var(--text-normal);";
  resetBtn.onclick = () => {
    state.mode = "person";
    state.search = "";
    state.year = "ALL";
    state.cycle = "ALL";
    state.person = "ALL";
    state.actionFilter = "UNPAID";
    state.sortKey = "net_debt";
    state.sortDir = "desc";
    state.personSorts = {};
    searchInput.value = "";
    syncClearBtn();
    modePicker.setValue("person");
    personPicker.setValue("ALL");
    actionPicker.setValue("UNPAID");
    sortPicker.setValue("net_debt:desc");
    yearPicker.setValue("ALL");
    cyclePicker.setOptions(buildCycleOptionsForYear("ALL"), "ALL");
    updateEntireBtn();
    render();
  };
  filterBar.appendChild(resetBtn);
  ui.bindFloatingTooltips(filterBar);

  root.appendChild(filterBar);

  const bodyDiv = document.createElement("div");
  root.appendChild(bodyDiv);

  function sortIconFor(curKey, curDir, key) {
    if (curKey !== key) return "↕";
    return curDir === "desc" ? "↓" : "↑";
  }

  function toggleSort(key, personName = null) {
    if (personName) {
      const prev = state.personSorts[personName] || { key: state.sortKey, dir: state.sortDir };
      state.personSorts[personName] = prev.key === key
        ? { key, dir: prev.dir === "desc" ? "asc" : "desc" }
        : { key, dir: "desc" };
      render();
      return;
    }
    if (state.sortKey === key) {
      state.sortDir = state.sortDir === "desc" ? "asc" : "desc";
    } else {
      state.sortKey = key;
      state.sortDir = "desc";
    }
    sortPicker.setValue(`${state.sortKey}:${state.sortDir}`);
    render();
  }

  function numCmp(a, b, key, dir = state.sortDir) {
    const va = Number(a[key] || 0);
    const vb = Number(b[key] || 0);
    return dir === "desc" ? vb - va : va - vb;
  }

  function thSort(key, label, personName = null) {
    const cur = personName ? (state.personSorts[personName] || { key: state.sortKey, dir: state.sortDir }) : { key: state.sortKey, dir: state.sortDir };
    const isActive = cur.key === key;
    const curDirUpper = cur.dir.toUpperCase();
    const nextDirUpper = cur.dir === "desc" ? "ASC" : "DESC";
    const bg = isActive ? "background:color-mix(in srgb, var(--interactive-accent) 18%, transparent);color:var(--interactive-accent);border-radius:4px;" : "";
    const tip = isActive
      ? `Sort: ${label} (${curDirUpper}) — Click để đổi sang ${nextDirUpper}`
      : `Click để sort theo ${label} (DESC / ASC)`;
    const pAttr = personName ? ` data-person-sort="${ui.escHtml(personName)}"` : "";
    return `<th class="dm-sort-th fin-tip" data-sort="${key}"${pAttr} data-tip="${ui.escHtml(tip)}" style="text-align:right;cursor:pointer;user-select:none;white-space:nowrap;padding:4px 6px;${bg}">${label} <span>${sortIconFor(cur.key, cur.dir, key)}</span></th>`;
  }

  function tdSortBg(key, personName = null) {
    const cur = personName ? (state.personSorts[personName] || { key: state.sortKey, dir: state.sortDir }) : { key: state.sortKey, dir: state.sortDir };
    return cur.key === key ? "background:color-mix(in srgb, var(--interactive-accent) 9%, transparent);" : "";
  }

  function render() {
    const q = ui.foldVi(state.search);
    const filtered = debts.filter((d) => {
      if (state.year !== "ALL" && !String(d.debt_cycle_tag || "").startsWith(`${state.year}-`)) return false;
      if (state.cycle !== "ALL" && d.debt_cycle_tag !== state.cycle) return false;
      if (state.person !== "ALL" && d.person_name !== state.person) return false;
      const net = Math.round(Number(d.net_debt || 0));
      if (state.actionFilter === "UNPAID" && net <= 0) return false;
      if (state.actionFilter === "PAID" && net !== 0) return false;
      if (state.actionFilter === "HAS_SHEET" && !d.sheet_url) return false;
      if (q) {
        const meta = peopleMeta[String(d.person_name || "").toLowerCase()] || {};
        const hay = ui.foldVi(`${d.person_name} ${meta.person_label || ""} ${d.debt_cycle_tag} ${Math.round(Number(d.net_debt || 0))} ${Math.round(Number(d.total_original || 0))}`);
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const totalNet = filtered.reduce((s, r) => s + Number(r.net_debt || 0), 0);

    if (state.mode === "person") {
      const byPerson = {};
      filtered.forEach((d) => {
        const p = d.person_name || "Khác";
        const meta = peopleMeta[p.toLowerCase()] || {};
        if (!byPerson[p]) {
          byPerson[p] = {
            person_name: p,
            image_url: d.image_url || meta.image_url || "",
            wiki_path: d.wiki_path || meta.wiki_path || ("people/" + slugifyVi(p)),
            sheet_url: d.sheet_url || meta.sheet_url || null,
            total_original: 0,
            total_cashback: 0,
            total_final_price: 0,
            total_repaid: 0,
            net_debt: 0,
            cycles: [],
          };
        }
        byPerson[p].total_original += Number(d.total_original || 0);
        byPerson[p].total_cashback += Number(d.total_cashback || 0);
        byPerson[p].total_final_price += Number(d.total_final_price || 0);
        byPerson[p].total_repaid += Number(d.total_repaid || 0);
        byPerson[p].net_debt += Number(d.net_debt || 0);
        if (!byPerson[p].sheet_url && d.sheet_url) byPerson[p].sheet_url = d.sheet_url;
        byPerson[p].cycles.push(d);
      });

      const groups = Object.values(byPerson).sort((a, b) => numCmp(a, b, state.sortKey, state.sortDir));
      groups.forEach((g) => {
        const ps = state.personSorts[g.person_name] || { key: state.sortKey, dir: state.sortDir };
        g.cycles.sort((a, b) => numCmp(a, b, ps.key, ps.dir));
      });

      const activeSortLbl = `${sortLabels[state.sortKey] || state.sortKey} (${state.sortDir.toUpperCase()})`;
      const renderGroupList = (arr, startOpenIdx = 5) => arr.map((g, i) => `
        <details style="background:var(--background-secondary);border:1px solid var(--background-modifier-border);border-radius:10px;margin-bottom:8px;padding:8px 12px;" ${i < startOpenIdx ? "open" : ""}>
          <summary style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;font-weight:700;gap:8px;flex-wrap:wrap;">
            <span style="display:inline-flex;align-items:center;gap:8px;">
              ${ui.renderAvatarHtml(g.image_url, g.person_name, 26)}
              <a class="internal-link" data-href="${ui.escHtml(g.wiki_path)}" style="display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:999px;background:#b45309;color:#ffffff !important;font-weight:700;font-size:12px;text-decoration:none !important;">${ui.escHtml(g.person_name)} ↗</a>
              <span style="display:inline-flex;padding:2px 8px;border-radius:999px;background:#4338ca;color:#ffffff !important;font-size:11px;font-weight:700;">${g.cycles.length} kỳ</span>
              ${g.sheet_url ? `<a href="${ui.escHtml(g.sheet_url)}" target="_blank" style="display:inline-flex;padding:2px 8px;border-radius:999px;background:#0369a1;color:#ffffff !important;font-size:11px;font-weight:700;text-decoration:none !important;">📄 Sheet</a>` : ""}
            </span>
            <span class="fin-tip" data-tip="Sort Total: ${ui.escHtml(activeSortLbl)}" style="display:inline-flex;padding:3px 10px;border-radius:999px;background:${g.net_debt > 0 ? "#be123c" : "#15803d"};color:#ffffff !important;font-size:12px;font-weight:800;">${fmtVND(g[state.sortKey])} ₫</span>
          </summary>
          <table style="width:100%;border-collapse:collapse;font-size:12.5px;margin-top:8px;">
            <thead>
              <tr>
                <th style="text-align:left;">Kỳ nợ</th>
                ${thSort("total_original", "Tổng gốc", g.person_name)}
                ${thSort("total_cashback", "Cashback", g.person_name)}
                ${thSort("total_final_price", "Phải trả", g.person_name)}
                ${thSort("total_repaid", "Đã trả", g.person_name)}
                ${thSort("net_debt", "Còn nợ", g.person_name)}
                <th style="text-align:right;">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              ${g.cycles.map((c) => `
                <tr>
                  <td><span style="display:inline-flex;padding:2px 7px;border-radius:6px;background:#334155;color:#ffffff !important;font-size:11px;font-weight:700;">${ui.escHtml(c.debt_cycle_tag)}</span></td>
                  <td style="text-align:right;padding:4px 6px;${tdSortBg("total_original", g.person_name)}">${fmtVND(c.total_original)}</td>
                  <td style="text-align:right;padding:4px 6px;color:#16a34a;font-weight:600;${tdSortBg("total_cashback", g.person_name)}">${fmtVND(c.total_cashback)}</td>
                  <td style="text-align:right;padding:4px 6px;font-weight:600;${tdSortBg("total_final_price", g.person_name)}">${fmtVND(c.total_final_price)}</td>
                  <td style="text-align:right;padding:4px 6px;color:#16a34a;font-weight:600;${tdSortBg("total_repaid", g.person_name)}">${fmtVND(c.total_repaid)}</td>
                  <td style="text-align:right;padding:4px 6px;font-weight:800;color:${Number(c.net_debt) > 0 ? "#e11d48" : "#16a34a"};${tdSortBg("net_debt", g.person_name)}">${fmtVND(c.net_debt)}</td>
                  <td style="text-align:right;">${Number(c.net_debt) > 0 ? `<button type="button" class="dm-repay-btn" data-person="${ui.escHtml(g.person_name)}" data-cycle="${ui.escHtml(c.debt_cycle_tag)}" data-amt="${Math.round(Number(c.net_debt))}" style="padding:2px 8px;border-radius:999px;border:none;background:#15803d;color:#ffffff;font-size:11px;font-weight:700;cursor:pointer;">💸 Repay</button>` : "✅"}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </details>
      `).join("");

      bodyDiv.innerHTML = `
        <div style="margin-bottom:10px;font-size:13px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;align-items:center;">
          <span>📌 Tổng công nợ theo bộ lọc: <b style="color:${totalNet > 0 ? "#e11d48" : "#16a34a"};">${fmtVND(totalNet)} ₫</b> (${groups.length} người / ${filtered.length} kỳ)</span>
          <span class="fin-tip" data-tip="Sắp xếp danh sách người theo tổng ${ui.escHtml(activeSortLbl)}" style="font-size:11.5px;padding:2px 8px;border-radius:999px;background:color-mix(in srgb, var(--interactive-accent) 16%, transparent);color:var(--interactive-accent);font-weight:700;">⇅ Sort Total: ${activeSortLbl}</span>
        </div>
        ${groups.length ? renderGroupList(groups, 5) : `<div style="padding:16px;text-align:center;color:var(--text-muted);">Không có bản ghi công nợ nào khớp bộ lọc.</div>`}
      `;
    } else {
      const sorted = [...filtered].sort((a, b) => numCmp(a, b, state.sortKey));
      bodyDiv.innerHTML = `
        <div style="margin-bottom:10px;font-size:13px;">📌 Tổng công nợ theo bộ lọc: <b style="color:${totalNet > 0 ? "#e11d48" : "#16a34a"};">${fmtVND(totalNet)} ₫</b> (${sorted.length} dòng)</div>
        <table style="width:100%;border-collapse:collapse;font-size:12.5px;">
          <thead>
            <tr>
              <th style="text-align:left;">Người</th>
              <th style="text-align:left;">Kỳ nợ</th>
              ${thSort("total_original", "Tổng gốc")}
              ${thSort("total_cashback", "Cashback")}
              ${thSort("total_final_price", "Phải trả")}
              ${thSort("total_repaid", "Đã trả")}
              ${thSort("net_debt", "Còn nợ")}
              <th style="text-align:right;">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            ${sorted.map((c) => {
              const meta = peopleMeta[String(c.person_name || "").toLowerCase()] || {};
              const wp = c.wiki_path || meta.wiki_path || ("people/" + slugifyVi(c.person_name));
              const img = c.image_url || meta.image_url || "";
              return `
                <tr>
                  <td>
                    <span style="display:inline-flex;align-items:center;gap:6px;">
                      ${ui.renderAvatarHtml(img, c.person_name, 22)}
                      <a class="internal-link" data-href="${ui.escHtml(wp)}" style="font-weight:700;text-decoration:none;">${ui.escHtml(c.person_name)}</a>
                    </span>
                  </td>
                  <td><span style="padding:2px 7px;border-radius:6px;background:#334155;color:#ffffff !important;font-size:11px;font-weight:700;">${ui.escHtml(c.debt_cycle_tag)}</span></td>
                  <td style="text-align:right;padding:4px 6px;${tdSortBg("total_original")}">${fmtVND(c.total_original)}</td>
                  <td style="text-align:right;padding:4px 6px;color:#16a34a;font-weight:600;${tdSortBg("total_cashback")}">${fmtVND(c.total_cashback)}</td>
                  <td style="text-align:right;padding:4px 6px;font-weight:600;${tdSortBg("total_final_price")}">${fmtVND(c.total_final_price)}</td>
                  <td style="text-align:right;padding:4px 6px;color:#16a34a;font-weight:600;${tdSortBg("total_repaid")}">${fmtVND(c.total_repaid)}</td>
                  <td style="text-align:right;padding:4px 6px;font-weight:800;color:${Number(c.net_debt) > 0 ? "#e11d48" : "#16a34a"};${tdSortBg("net_debt")}">${fmtVND(c.net_debt)}</td>
                  <td style="text-align:right;">${Number(c.net_debt) > 0 ? `<button type="button" class="dm-repay-btn" data-person="${ui.escHtml(c.person_name)}" data-cycle="${ui.escHtml(c.debt_cycle_tag)}" data-amt="${Math.round(Number(c.net_debt))}" style="padding:2px 8px;border-radius:999px;border:none;background:#15803d;color:#ffffff;font-size:11px;font-weight:700;cursor:pointer;">💸 Repay</button>` : "✅"}</td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table>
      `;
    }

    bodyDiv.querySelectorAll(".dm-sort-th").forEach((th) => {
      th.onclick = () => toggleSort(th.getAttribute("data-sort"), th.getAttribute("data-person-sort"));
    });
    ui.bindFloatingTooltips(bodyDiv);
    bodyDiv.querySelectorAll(".dm-repay-btn").forEach((btn) => {
      btn.onclick = async () => {
        const p = btn.getAttribute("data-person");
        const c = btn.getAttribute("data-cycle");
        const amt = btn.getAttribute("data-amt");
        const promptTxt = `Thu nợ cho ${p} kỳ ${c} số tiền ${Number(amt).toLocaleString("en-US")} theo skill repay-debt, sau đó sync Google Sheet.`;
        await navigator.clipboard.writeText(promptTxt);
        new Notice(`📋 Đã copy Prompt Repay ${p} (${c})!`);
      };
    });
  }

  render();
} catch (err) {
  dv.paragraph("⚠️ Lỗi hiển thị People Debt Matrix: " + err.message);
}
```
