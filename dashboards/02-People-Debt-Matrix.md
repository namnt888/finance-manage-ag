---
title: "02 — People Debt Matrix (Grouped by Person & Cycle Filter)"
tags: [dashboard, people, debt, interactive]
---

# 🤝 Bảng Công Nợ Cá Nhân (Gộp Theo Người & Lọc Theo Kỳ)

> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[people/_INDEX|🤝 Danh Bạ Công Nợ]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]

```dataviewjs
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) ;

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

  const root = dv.el("div", "");
  const allCycles = Array.from(new Set(debts.map(d => d.debt_cycle_tag).filter(Boolean))).sort().reverse();
  const allPeople = Array.from(new Set(debts.map(d => d.person_name).filter(Boolean))).sort();

  const filterBar = document.createElement("div");
  filterBar.style.cssText = "display:flex;flex-wrap:wrap;gap:10px;background:var(--background-secondary);padding:10px 12px;border-radius:10px;margin-bottom:14px;border:1px solid var(--background-modifier-border);";
  filterBar.innerHTML =
    '<label style="font-size:12px;font-weight:600;">Chế độ: <select id="p-mode"><option value="person">👤 Gộp theo Người (Gọn)</option><option value="cycle">📅 Bảng chi tiết theo Kỳ</option></select></label>' +
    '<label style="font-size:12px;font-weight:600;">Kỳ nợ: <select id="p-cycle"><option value="ALL">Tất cả kỳ</option>' + allCycles.map(c => '<option value="' + c + '">' + c + '</option>').join("") + '</select></label>' +
    '<label style="font-size:12px;font-weight:600;">Người: <select id="p-person"><option value="ALL">Tất cả (' + allPeople.length + ')</option>' + allPeople.map(p => '<option value="' + p + '">' + p + '</option>').join("") + '</select></label>' +
    '<label style="font-size:12px;font-weight:600;">Trạng thái: <select id="p-status"><option value="UNPAID">🔥 Còn dư nợ (!= 0)</option><option value="ALL">Tất cả (Gồm đã trả hết)</option></select></label>';
  root.appendChild(filterBar);

  const bodyDiv = document.createElement("div");
  root.appendChild(bodyDiv);

  function render() {
    const mode = filterBar.querySelector("#p-mode").value;
    const cycle = filterBar.querySelector("#p-cycle").value;
    const person = filterBar.querySelector("#p-person").value;
    const status = filterBar.querySelector("#p-status").value;

    const filtered = debts.filter(d => {
      if (cycle !== "ALL" && d.debt_cycle_tag !== cycle) return false;
      if (person !== "ALL" && d.person_name !== person) return false;
      if (status === "UNPAID" && Math.round(Number(d.net_debt || 0)) === 0) return false;
      return true;
    });

    const totalNet = filtered.reduce((s, r) => s + Number(r.net_debt || 0), 0);

    if (mode === "person") {
      const byPerson = {};
      filtered.forEach(d => {
        const p = d.person_name || "Khác";
        if (!byPerson[p]) byPerson[p] = { person_name: p, wiki_path: d.wiki_path || ("people/" + slugifyVi(p)), sheet_url: d.sheet_url, total_net: 0, cycles: [] };
        byPerson[p].total_net += Number(d.net_debt || 0);
        if (!byPerson[p].sheet_url && d.sheet_url) byPerson[p].sheet_url = d.sheet_url;
        byPerson[p].cycles.push(d);
      });
      const groups = Object.values(byPerson).sort((a, b) => b.total_net - a.total_net);
      const sheetGroups = groups.filter(g => Boolean(g.sheet_url));
      const otherGroups = groups.filter(g => !g.sheet_url);
      const renderGroupList = (arr, startOpenIdx = 4) => arr.map((g, i) =>
        '<details style="background:var(--background-secondary);border:1px solid var(--background-modifier-border);border-radius:10px;margin-bottom:8px;padding:8px 12px;" ' + (i < startOpenIdx ? "open" : "") + '>' +
          '<summary style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;font-weight:700;">' +
            '<span style="display:inline-flex;align-items:center;gap:8px;">' +
              '<a class="internal-link" data-href="' + g.wiki_path + '" style="display:inline-flex;align-items:center;gap:4px;padding:3px 10px;border-radius:999px;background:#b45309;color:#ffffff !important;font-weight:700;font-size:12px;text-decoration:none !important;">👤 ' + g.person_name + ' ↗</a>' +
              '<span style="display:inline-flex;padding:2px 8px;border-radius:999px;background:#4338ca;color:#ffffff !important;font-size:11px;font-weight:700;">' + g.cycles.length + ' kỳ</span>' +
              (g.sheet_url ? '<a href="' + g.sheet_url + '" target="_blank" style="display:inline-flex;padding:2px 8px;border-radius:999px;background:#0369a1;color:#ffffff !important;font-size:11px;font-weight:700;text-decoration:none !important;">📄 Google Sheet</a>' : '') +
            '</span>' +
            '<span style="display:inline-flex;padding:3px 10px;border-radius:999px;background:' + (g.total_net > 0 ? '#be123c' : '#15803d') + ';color:#ffffff !important;font-size:12px;font-weight:800;">' + fmtVND(g.total_net) + '</span>' +
          '</summary>' +
          '<table style="width:100%;border-collapse:collapse;font-size:12.5px;margin-top:8px;">' +
            '<thead><tr><th style="text-align:left;">Kỳ nợ</th><th style="text-align:right;">Tổng gốc</th><th style="text-align:right;">Cashback</th><th style="text-align:right;">Phải trả</th><th style="text-align:right;">Đã trả</th><th style="text-align:right;">Còn nợ</th><th style="text-align:right;">Thao tác</th></tr></thead>' +
            '<tbody>' +
              g.cycles.map(c =>
                '<tr>' +
                  '<td><span style="display:inline-flex;padding:2px 7px;border-radius:6px;background:#334155;color:#ffffff !important;font-size:11px;font-weight:700;">' + c.debt_cycle_tag + '</span></td>' +
                  '<td style="text-align:right;">' + fmtVND(c.total_original) + '</td>' +
                  '<td style="text-align:right;color:#16a34a;font-weight:600;">' + fmtVND(c.total_cashback) + '</td>' +
                  '<td style="text-align:right;font-weight:600;">' + fmtVND(c.total_final_price) + '</td>' +
                  '<td style="text-align:right;color:#16a34a;font-weight:600;">' + fmtVND(c.total_repaid) + '</td>' +
                  '<td style="text-align:right;font-weight:800;color:' + (Number(c.net_debt) > 0 ? '#e11d48' : '#16a34a') + ';">' + fmtVND(c.net_debt) + '</td>' +
                  '<td style="text-align:right;">' + (Number(c.net_debt) > 0 ? '<button type="button" class="dm-repay-btn" data-person="' + g.person_name + '" data-cycle="' + c.debt_cycle_tag + '" data-amt="' + Math.round(Number(c.net_debt)) + '" style="padding:2px 8px;border-radius:999px;border:none;background:#15803d;color:#ffffff;font-size:11px;font-weight:700;cursor:pointer;">💸 Repay</button>' : '✅') + '</td>' +
                '</tr>'
              ).join("") +
            '</tbody>' +
          '</table>' +
        '</details>'
      ).join("");
      const sheetSum = sheetGroups.reduce((s, g) => s + g.total_net, 0);
      const otherSum = otherGroups.reduce((s, g) => s + g.total_net, 0);
      bodyDiv.innerHTML =
        '<div style="margin-bottom:10px;font-weight:800;">📌 Tổng Dư Nợ Đang Lọc: <span style="color:#e11d48;">' + fmtVND(totalNet) + '</span> (' + groups.length + ' người)</div>' +
        (sheetGroups.length ? '<div style="font-size:12px;font-weight:800;margin:10px 0 6px;color:#0369a1;">📊 Nhóm Có Google Sheet (' + sheetGroups.length + ' người • ' + fmtVND(sheetSum) + ')</div>' + renderGroupList(sheetGroups, 6) : '') +
        (otherGroups.length ? '<div style="font-size:12px;font-weight:800;margin:14px 0 6px;color:var(--text-muted);">👤 Nhóm Khác (' + otherGroups.length + ' người • ' + fmtVND(otherSum) + ')</div>' + renderGroupList(otherGroups, 2) : '');
      bodyDiv.querySelectorAll(".dm-repay-btn").forEach(btn => {
        btn.onclick = async () => {
          const p = btn.getAttribute("data-person");
          const cyc = btn.getAttribute("data-cycle");
          const amt = btn.getAttribute("data-amt");
          const promptText = "Ghi nhận trả nợ kỳ " + cyc + ": " + p + " đã trả " + fmtVND(amt) + " VND, rồi sync Google Sheet cho " + p + " kỳ " + cyc + " giúp mình.";
          try { await navigator.clipboard.writeText(promptText); new Notice("📋 Đã copy Prompt Repay " + cyc + " cho " + p + "!"); }
          catch (e) { new Notice(promptText); }
        };
      });
    } else {
      bodyDiv.innerHTML =
        '<div style="margin-bottom:10px;font-weight:800;">📌 Tổng Dư Nợ Đang Lọc: <span style="color:#e11d48;">' + fmtVND(totalNet) + '</span></div>' +
        '<table style="width:100%;border-collapse:collapse;font-size:12.5px;">' +
          '<thead><tr><th style="text-align:left;">Người nợ</th><th style="text-align:left;">Kỳ</th><th style="text-align:right;">Phải trả</th><th style="text-align:right;">Đã trả</th><th style="text-align:right;">Còn nợ</th></tr></thead>' +
          '<tbody>' +
            filtered.map(c =>
              '<tr><td><a class="internal-link" data-href="' + (c.wiki_path || ('people/' + slugifyVi(c.person_name))) + '" style="display:inline-flex;padding:2px 8px;border-radius:999px;background:#b45309;color:#ffffff !important;font-size:11.5px;font-weight:700;text-decoration:none !important;">👤 ' + c.person_name + ' ↗</a></td><td><span style="display:inline-flex;padding:2px 7px;border-radius:6px;background:#334155;color:#ffffff !important;font-size:11px;font-weight:700;">' + c.debt_cycle_tag + '</span></td><td style="text-align:right;">' + fmtVND(c.total_final_price) + '</td><td style="text-align:right;color:#16a34a;">' + fmtVND(c.total_repaid) + '</td><td style="text-align:right;font-weight:800;color:' + (Number(c.net_debt) > 0 ? '#e11d48' : '#16a34a') + ';">' + fmtVND(c.net_debt) + '</td></tr>'
            ).join("") +
          '</tbody>' +
        '</table>';
    }
  }

  filterBar.querySelectorAll("select").forEach(s => { s.onchange = render; });
  render();
} catch (err) {
  dv.paragraph("⚠️ " + err.message);
}
```
