const fmt = (n) => new Intl.NumberFormat("vi-VN").format(Number(n)) + " ₫";
const amount = (n) => n !== null && n !== undefined && n !== "" && Number.isFinite(Number(n)) ? Number(n) : null;

try {
  const snap = JSON.parse(await app.vault.adapter.read("dashboards/_data/neon_snapshot.json"));
  if (!Array.isArray(snap.balances) || !Array.isArray(snap.recent_txns)) {
    throw new Error("Snapshot thiếu balances hoặc recent_txns; hãy cập nhật snapshot.");
  }
  const accounts = new Map(snap.balances.map((row) => [String(row.account_id), row]));
  const pockets = snap.balances.filter((row) => row.is_yield_pocket === true || row.is_yield_pocket === 1);
  const pocketIds = new Set(pockets.map((row) => String(row.account_id)));
  dv.paragraph(`Snapshot: ${snap.generated_at || "không rõ thời điểm"}; không phải truy vấn Live DB trực tiếp.`);
  dv.table(["Hũ", "Bank mẹ", "Số dư riêng", "Tổng family", "Tỷ trọng", "Mốc đối soát"], pockets.map((row) => {
    const own = amount(row.own_balance);
    const family = amount(row.available_balance);
    const checkpoint = row.last_reconciliation;
    return [
      row.account_name,
      row.parent_account_name || accounts.get(String(row.parent_id))?.account_name || "Không xác định",
      own === null ? "Không có dữ liệu" : fmt(own),
      family === null ? "Không có dữ liệu" : fmt(family),
      own === null || family === null || family <= 0 ? "—" : `${(own / family * 100).toFixed(2)}%`,
      checkpoint ? `${checkpoint.checkpoint_at} · số dư riêng đã xác nhận: ${amount(checkpoint.verified_own_balance) === null ? "không có" : fmt(checkpoint.verified_own_balance)}` : "Chưa có",
    ];
  }));
  dv.paragraph("Chênh lệch đối soát cần số dư ngân hàng tại cùng thời điểm; snapshot không đủ dữ liệu để xác nhận chênh lệch.");

  const transfers = snap.recent_txns.filter((row) =>
    pocketIds.has(String(row.account_id)) &&
    String(row.category_name || "").toLowerCase() === "internal transfer" &&
    row.from_account_id && ["income", "expense"].includes(row.type) &&
    !row.not_calculate_balance && amount(row.amount) !== null
  );
  const periods = new Map();
  for (const row of transfers) {
    const month = String(row.ngay || "").slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) continue;
    const key = `${row.account_id}|${month}`;
    const summary = periods.get(key) || { account: row.account_name, month, deposit: 0, withdrawal: 0 };
    if (row.type === "income") summary.deposit += Number(row.amount);
    else summary.withdrawal += Number(row.amount);
    periods.set(key, summary);
  }
  dv.header(2, "Nạp/rút trong snapshot theo kỳ (có thể chưa đủ)");
  dv.paragraph(`Chỉ gồm leg có thông tin tài khoản đối tác trong ${snap.recent_txns.length} giao dịch gần nhất của snapshot toàn hệ thống; chưa kiểm chứng leg đối ứng, không dùng như tổng kỳ đầy đủ. Lãi chưa thể tách đáng tin cậy khỏi thu nhập khác.`);
  dv.table(["Hũ", "Kỳ", "Nạp", "Rút"], [...periods.values()]
    .sort((a, b) => b.month.localeCompare(a.month) || a.account.localeCompare(b.account))
    .map((row) => [row.account, row.month, fmt(row.deposit), fmt(row.withdrawal)]));
  dv.header(2, "Lịch sử chuyển khoản gần đây");
  dv.table(["Ngày", "Nguồn", "Đích", "Số tiền", "UUID"], transfers.map((row) => {
    const counterpart = row.target_account_name || accounts.get(String(row.from_account_id))?.account_name || `ID ${row.from_account_id}`;
    return [row.ngay, row.type === "expense" ? row.account_name : counterpart,
      row.type === "expense" ? counterpart : row.account_name, fmt(row.amount), row.id];
  }));
} catch (error) {
  dv.paragraph(`⚠️ Không thể hiển thị dashboard hũ: ${error.message}`);
}
