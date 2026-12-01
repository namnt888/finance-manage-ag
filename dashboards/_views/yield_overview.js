const fmt = (n) => new Intl.NumberFormat("vi-VN").format(Number(n)) + " ₫";
const amount = (n) => n !== null && n !== undefined && n !== "" && Number.isFinite(Number(n)) ? Number(n) : null;

try {
  const snap = JSON.parse(await app.vault.adapter.read("dashboards/_data/neon_snapshot.json"));
  if (!Array.isArray(snap.balances) || !Array.isArray(snap.recent_txns)) {
    throw new Error("Snapshot thiếu balances hoặc recent_txns; hãy cập nhật snapshot.");
  }
  const accounts = new Map(snap.balances.map((row) => [String(row.account_id), row]));
  const config = typeof cfg === "undefined" ? {} : cfg;
  const pockets = snap.balances.filter((row) =>
    (row.is_yield_pocket === true || row.is_yield_pocket === 1) &&
    (!config.account_id || String(row.account_id) === String(config.account_id)));
  if (config.account_id && pockets.length === 0) {
    throw new Error("Không tìm thấy tài khoản Yield trong snapshot; hãy cập nhật snapshot hoặc kiểm tra account_id.");
  }
  const pocketIds = new Set(pockets.map((row) => String(row.account_id)));
  dv.paragraph(`Snapshot: ${snap.generated_at || "không rõ thời điểm"}; không phải truy vấn Live DB trực tiếp.`);
  dv.table(["Hũ", "Bank mẹ", "Số dư riêng", "Tổng family", "Tỷ trọng", "Mốc đối soát", "Δ đối soát"], pockets.map((row) => {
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
      "Chưa xác định",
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
  const summaryFor = (row) => {
    const month = String(row.ngay || "").slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) return null;
    const key = `${row.account_id}|${month}`;
    if (!periods.has(key)) periods.set(key, { account: row.account_name, month, deposit: 0, withdrawal: 0, interest: 0, otherIncome: 0 });
    return periods.get(key);
  };
  for (const row of transfers) {
    const summary = summaryFor(row);
    if (!summary) continue;
    if (row.type === "income") summary.deposit += Number(row.amount);
    else summary.withdrawal += Number(row.amount);
  }
  for (const row of snap.recent_txns) {
    if (!pocketIds.has(String(row.account_id)) || row.type !== "income" || row.not_calculate_balance ||
        String(row.category_name || "").toLowerCase() === "internal transfer" || amount(row.amount) === null) continue;
    const summary = summaryFor(row);
    if (!summary) continue;
    if (String(row.subtype || "").trim().toLowerCase() === "interest") summary.interest += Number(row.amount);
    else summary.otherIncome += Number(row.amount);
  }
  dv.header(2, "Nạp/rút/lãi trong snapshot theo kỳ (có thể chưa đủ)");
  dv.paragraph(`Chỉ gồm ${snap.recent_txns.length} giao dịch gần nhất của snapshot toàn hệ thống; leg chuyển khoản chưa kiểm chứng đối ứng. Lãi chỉ gồm income ghi subtype=interest; thu khác có thể chứa lãi cũ chưa phân loại. Không dùng như tổng kỳ đầy đủ.`);
  dv.table(["Hũ", "Kỳ", "Nạp", "Rút", "Lãi có phân loại", "Thu khác/chưa phân loại"], [...periods.values()]
    .sort((a, b) => b.month.localeCompare(a.month) || a.account.localeCompare(b.account))
    .map((row) => [row.account, row.month, fmt(row.deposit), fmt(row.withdrawal), fmt(row.interest), fmt(row.otherIncome)]));
  dv.header(2, "Lịch sử chuyển khoản gần đây");
  dv.table(["Ngày", "Nguồn", "Đích", "Số tiền", "UUID"], transfers.map((row) => {
    const counterpart = row.target_account_name || accounts.get(String(row.from_account_id))?.account_name || `ID ${row.from_account_id}`;
    return [row.ngay, row.type === "expense" ? row.account_name : counterpart,
      row.type === "expense" ? counterpart : row.account_name, fmt(row.amount), row.id];
  }));
} catch (error) {
  dv.paragraph(`⚠️ Không thể hiển thị dashboard hũ: ${error.message}`);
}
