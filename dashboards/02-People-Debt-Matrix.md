---
title: "02 — People Debt Matrix (Grouped by Person & Cycle Filter)"
tags: [dashboard, people, debt, interactive]
---

# 🤝 Bảng Công Nợ Cá Nhân (Gộp Theo Người & Lọc Theo Kỳ)

```dataviewjs
const fmtVND = (n) => new Intl.NumberFormat("vi-VN").format(Math.round(Number(n || 0))) + " đ";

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
    '<label style="font-size:12px;">Chế độ: <select id="p-mode"><option value="person">👤 Gộp theo Người (Gọn)</option><option value="cycle">📅 Bảng chi tiết theo Kỳ</option></select></label>' +
    '<label style="font-size:12px;">Kỳ nợ: <select id="p-cycle"><option value="ALL">Tất cả kỳ</option>' + allCycles.map(c => '<option value="' + c + '">' + c + '</option>').join("") + '</select></label>' +
    '<label style="font-size:12px;">Người: <select id="p-person"><option value="ALL">Tất cả (' + allPeople.length + ')</option>' + allPeople.map(p => '<option value="' + p + '">' + p + '</option>').join("") + '</select></label>' +
    '<label style="font-size:12px;">Trạng thái: <select id="p-status"><option value="UNPAID">🔥 Còn dư nợ (!= 0 đ)</option><option value="ALL">Tất cả (Gồm đã trả hết)</option></select></label>';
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
        if (!byPerson[p]) byPerson[p] = { person_name: p, sheet_url: d.sheet_url, total_net: 0, cycles: [] };
        byPerson[p].total_net += Number(d.net_debt || 0);
        if (!byPerson[p].sheet_url && d.sheet_url) byPerson[p].sheet_url = d.sheet_url;
        byPerson[p].cycles.push(d);
      });
      const groups = Object.values(byPerson).sort((a, b) => b.total_net - a.total_net);
      bodyDiv.innerHTML =
        '<div style="margin-bottom:10px;font-weight:700;">📌 Tổng Dư Nợ Đang Lọc: ' + fmtVND(totalNet) + ' (' + groups.length + ' người)</div>' +
        groups.map((g, i) =>
          '<details style="background:var(--background-secondary);border:1px solid var(--background-modifier-border);border-radius:10px;margin-bottom:8px;padding:8px 12px;" ' + (i < 4 ? "open" : "") + '>' +
            '<summary style="cursor:pointer;display:flex;justify-content:space-between;font-weight:600;">' +
              '<span>👤 ' + g.person_name + ' (' + g.cycles.length + ' kỳ) ' + (g.sheet_url ? '<a href="' + g.sheet_url + '" target="_blank" style="margin-left:8px;font-size:12px;">📄 Sheet</a>' : '') + '</span>' +
              '<span style="color:' + (g.total_net > 0 ? '#f87171' : '#4ade80') + ';">' + fmtVND(g.total_net) + '</span>' +
            '</summary>' +
            '<table style="width:100%;border-collapse:collapse;font-size:12.5px;margin-top:8px;">' +
              '<thead><tr><th style="text-align:left;">Kỳ nợ</th><th style="text-align:right;">Tổng gốc</th><th style="text-align:right;">Cashback</th><th style="text-align:right;">Phải trả</th><th style="text-align:right;">Đã trả</th><th style="text-align:right;">Còn nợ</th></tr></thead>' +
              '<tbody>' +
                g.cycles.map(c =>
                  '<tr>' +
                    '<td><b>' + c.debt_cycle_tag + '</b></td>' +
                    '<td style="text-align:right;">' + fmtVND(c.total_original) + '</td>' +
                    '<td style="text-align:right;">' + fmtVND(c.total_cashback) + '</td>' +
                    '<td style="text-align:right;">' + fmtVND(c.total_final_price) + '</td>' +
                    '<td style="text-align:right;">' + fmtVND(c.total_repaid) + '</td>' +
                    '<td style="text-align:right;font-weight:700;">' + fmtVND(c.net_debt) + '</td>' +
                  '</tr>'
                ).join("") +
              '</tbody>' +
            '</table>' +
          '</details>'
        ).join("");
    } else {
      bodyDiv.innerHTML =
        '<div style="margin-bottom:10px;font-weight:700;">📌 Tổng Dư Nợ Đang Lọc: ' + fmtVND(totalNet) + '</div>' +
        '<table style="width:100%;border-collapse:collapse;font-size:12.5px;">' +
          '<thead><tr><th style="text-align:left;">Người nợ</th><th style="text-align:left;">Kỳ</th><th style="text-align:right;">Phải trả</th><th style="text-align:right;">Đã trả</th><th style="text-align:right;">Còn nợ</th></tr></thead>' +
          '<tbody>' +
            filtered.map(c =>
              '<tr><td><b>' + c.person_name + '</b></td><td>' + c.debt_cycle_tag + '</td><td style="text-align:right;">' + fmtVND(c.total_final_price) + '</td><td style="text-align:right;">' + fmtVND(c.total_repaid) + '</td><td style="text-align:right;font-weight:700;">' + fmtVND(c.net_debt) + '</td></tr>'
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
