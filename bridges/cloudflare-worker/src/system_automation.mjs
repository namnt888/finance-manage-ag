/** Purpose: Coordinate scheduled system automation; Owns: salary and service reminders and callbacks.
 * Dependencies: system_settings_defaults.mjs, injected database, ledger and Telegram services.
 * Invariants: Unreadable settings stop automation; monthly service transfers are atomic, keyed ledger operations.
 */
import { roundUpTopup } from "./autopay/index.mjs";
import { BridgeError } from "./core/errors.mjs";
import {
  DEFAULT_SYSTEM_SETTINGS,
  fmtVnd,
  getVnNowDetails,
  mergeSettings,
  parseVndAmount,
  SETTINGS_CONFIG_ID,
  settingsSchema,
} from "./system_settings_defaults.mjs";

export { DEFAULT_SYSTEM_SETTINGS };

export function createSystemAutomation({
  config,
  queryPrimary,
  executeSqlTransaction,
  submitTxn,
  previewPayment,
  sendTgText,
  editTgText,
}) {
  async function getSystemSettings(env) {
    let rows;
    try {
      rows = await queryPrimary(
        env,
        "SELECT config_json FROM public.deploy_configs WHERE id = $1 OR type = 'system_settings' ORDER BY updated_at DESC LIMIT 1",
        [SETTINGS_CONFIG_ID],
      );
    } catch {
      throw new BridgeError("SYSTEM_SETTINGS_READ_FAILED", "System settings could not be read; automation stopped.");
    }
    if (!rows.length) return mergeSettings(null);
    try {
      const parsed = typeof rows[0].config_json === "string"
        ? JSON.parse(rows[0].config_json)
        : rows[0].config_json;
      settingsSchema.parse(parsed);
      return mergeSettings(parsed);
    } catch {
      throw new BridgeError("SYSTEM_SETTINGS_INVALID", "System settings are invalid; automation stopped.");
    }
  }

  async function saveSystemSettings(env, incoming) {
    const merged = mergeSettings(incoming);
    await executeSqlTransaction(env, [{
      sql: `INSERT INTO public.deploy_configs (id, type, config_json, updated_at)
            VALUES ($1, 'system_settings', $2, datetime('now'))
            ON CONFLICT(id) DO UPDATE SET
              config_json = excluded.config_json,
              updated_at = datetime('now')`,
      params: [SETTINGS_CONFIG_ID, JSON.stringify(merged)],
    }]);
    return merged;
  }

  async function resolveDefaultChatId(env) {
    const configuredChatId = config.telegramChatId(env);
    if (configuredChatId) return String(configuredChatId).trim();
    const rows = await queryPrimary(
      env,
      "SELECT chat_id FROM public.telegram_sessions ORDER BY updated_at DESC LIMIT 1",
    ).catch(() => []);
    return rows?.[0]?.chat_id ? String(rows[0].chat_id) : null;
  }

  async function alreadyPostedNoteInMonth(env, noteLike, cycleMonth, atomicKey = null) {
    const rows = await queryPrimary(
      env,
      `SELECT COUNT(*) AS cnt FROM public.transactions
       WHERE status = 'posted'
         AND LOWER(COALESCE(notes, '')) LIKE LOWER($1)
         AND substr(occurred_at, 1, 7) = $2
         ${atomicKey ? "AND COALESCE(idempotency_key, '') NOT IN ($3, $3 || ':paired')" : ""}`,
      [`%${noteLike}%`, cycleMonth, ...(atomicKey ? [atomicKey] : [])],
    );
    return Number(rows?.[0]?.cnt || 0) > 0;
  }

  async function getLastSalaryAmount(env, accountName, fallbackDefault = 0) {
    const rows = await queryPrimary(
      env,
      `SELECT t.amount FROM public.transactions t
       JOIN public.accounts a ON a.id = t.account_id
       LEFT JOIN public.categories c ON c.id = t.category_id
       WHERE t.status = 'posted' AND t.type = 'income'
         AND LOWER(a.name) = LOWER($1)
         AND (LOWER(COALESCE(c.name, '')) = 'salary' OR LOWER(COALESCE(t.notes, '')) LIKE '%salad%' OR LOWER(COALESCE(t.notes, '')) LIKE '%lương%')
       ORDER BY t.occurred_at DESC LIMIT 1`,
      [accountName],
    ).catch(() => []);
    if (rows.length && Number(rows[0].amount) > 0) return Math.round(Number(rows[0].amount));
    return Math.round(Number(fallbackDefault || 0));
  }

  async function getAccountOwnBalance(env, accountName) {
    const rows = await queryPrimary(
      env,
      "SELECT own_balance, available_balance FROM public.v_account_available_balance WHERE LOWER(account_name) = LOWER($1) LIMIT 1",
      [accountName],
    ).catch(() => []);
    return {
      own: Number(rows?.[0]?.own_balance || 0),
      available: Number(rows?.[0]?.available_balance || 0),
    };
  }

  async function getMemberSplitPreflight(env, tomorrowIsoDate) {
    const rows = await queryPrimary(env, `
      SELECT
        sub.id AS subscription_id,
        sub.slot_number,
        srv.name AS service_name,
        srv.price_per_cycle,
        srv.total_slots,
        p.name AS person_name,
        p.label AS person_label,
        COALESCE(p.sheet_mode, 'cycle') AS sheet_mode,
        COALESCE(
          NULLIF(dc.spreadsheet_url, ''),
          CASE
            WHEN LOWER(COALESCE(p.sheet_mode, '')) = 'year'
            THEN COALESCE(NULLIF(p.sheet_year_url, ''), p.sheet_url)
            ELSE p.sheet_url
          END
        ) AS spreadsheet_url
      FROM public.subscriptions sub
      JOIN public.services srv ON srv.id = sub.service_id
      LEFT JOIN public.people p ON p.id = sub.person_id
      LEFT JOIN public.deploy_configs dc
        ON dc.person_id = p.id AND dc.type = 'people_sync'
      WHERE sub.is_active = true
        AND srv.is_active = true
        AND substr(CAST(sub.next_due AS TEXT), 1, 10) <= $1
        AND (
          sub.prepaid_until IS NULL
          OR substr(CAST(sub.prepaid_until AS TEXT), 1, 10) <= $1
        )
      ORDER BY srv.name, sub.slot_number`,
      [tomorrowIsoDate],
    );
    const people = [...new Set(rows.map((row) => row.person_label || row.person_name).filter(Boolean))].sort();
    const services = [...new Set(rows.map((row) => row.service_name).filter(Boolean))].sort();
    const sheetGroups = new Map();
    for (const row of rows) {
      const destination = row.spreadsheet_url || "NO_SHEET_CONFIG";
      if (!sheetGroups.has(destination)) sheetGroups.set(destination, new Set());
      const person = row.person_label || row.person_name;
      if (person) sheetGroups.get(destination).add(person);
    }
    return {
      due_count: rows.length,
      total_amount: rows.reduce(
        (sum, row) => sum + Math.round(Number(row.price_per_cycle || 0) / Math.max(1, Number(row.total_slots || 1))),
        0,
      ),
      people,
      services,
      sheet_groups: [...sheetGroups].map(([spreadsheet_url, names]) => ({
        spreadsheet_url,
        people: [...names].sort(),
        year_mode: rows.some((row) => row.spreadsheet_url === spreadsheet_url
          && String(row.sheet_mode || "").toLowerCase() === "year"),
      })),
    };
  }

  /** Scheduled settings authorize the transfer. One cycle key replays both UUIDs; ledger rolls back all legs
   * on failure and never retries unknown outcomes. Receipt summaries and Telegram follow commit; no GAS. */
  async function runMorningServicesTasks(env, settings, vn, chatId) {
    const svcCfg = settings.services_digi;
    const enabledItems = (svcCfg.items || []).filter((it) => it.enabled);
    const totalEnabled = enabledItems.reduce((sum, it) => sum + Number(it.amount || 0), 0);
    const results = [];

    if (vn.isLastDayOfMonth && chatId) {
      const preflight = await getMemberSplitPreflight(env, vn.tomorrowIsoDate);
      const sheetLines = preflight.sheet_groups.map((group) => {
        const names = group.people.join(" + ");
        const destination = group.spreadsheet_url === "NO_SHEET_CONFIG"
          ? "⚪ chưa có Sheet"
          : (group.year_mode ? `tab ${vn.tomorrowCycleMonth.slice(0, 4)}` : "theo cycle tháng");
        return `• ${names}: ${destination}`;
      });
      const status = preflight.due_count > 0 ? "🟢" : "⚠️";
      const msg = [
        `${status} *[Services Cron Preflight] Chốt kiểm tra ngày cuối tháng*`,
        `• Kỳ dự kiến: *${vn.tomorrowCycleMonth}*`,
        `• Slot đủ hạn: *${preflight.due_count}* • Người: *${preflight.people.length}* • Tổng chia slot: *${fmtVnd(preflight.total_amount)}*`,
        `• Dịch vụ: ${preflight.services.length ? preflight.services.join(", ") : "không có slot đủ hạn"}`,
        `• Lịch chạy: *07:15 VN ngày 01* qua GitHub Actions \`services-member-split\``,
        ...(sheetLines.length ? ["──────────────", ...sheetLines] : []),
        ...(preflight.due_count === 0 ? ["⚠️ Không có slot đủ hạn; kiểm tra subscriptions.next_due trước ngày 01."] : []),
      ].join("\n");
      await sendTgText(env, chatId, msg);
      results.push({
        task: "member_split_preflight",
        cycle_month: vn.tomorrowCycleMonth,
        ...preflight,
      });
    }

    // 1. Day 1 (auto_transfer_day): Auto transfer Vcb Salad -> Vcb Digi (NO prompt, direct execution + notify)
    if (svcCfg.auto_transfer_enabled && totalEnabled > 0 && vn.day === Number(svcCfg.auto_transfer_day || 1)) {
      const transferTag = `Auto-pay Services (${vn.cycleMonth})`;
      const idempotencyKey = `system:services-transfer:${vn.cycleMonth}`;
      // Old unkeyed/partial transfers need manual reconciliation, never an automatic repair.
      const exists = await alreadyPostedNoteInMonth(env, transferTag, vn.cycleMonth, idempotencyKey);
      if (!exists) {
        const namesList = enabledItems.map((i) => i.name).join(" + ");
        const transfer = await submitTxn(env, {
          account_name: svcCfg.source_account,
          target_account_name: svcCfg.target_account,
          type: "transfer",
          amount: totalEnabled,
          category_name: "Internal Transfer",
          notes: `${transferTag}: ${namesList}`,
          occurred_at: `${vn.isoDate}T${String(vn.hour).padStart(2, "0")}:00:00+07:00`,
          idempotency_key: idempotencyKey,
        });
        if (!transfer.id || !transfer.paired_transaction_id) {
          throw new BridgeError("SERVICE_TRANSFER_RECEIPT_UNAVAILABLE", "Service transfer receipt is incomplete; reconcile the cycle key before retrying.");
        }
        const digiBal = transfer.updated_target_account;
        const saladBal = transfer.updated_account;
        if (!transfer.idempotent_replay && chatId) {
          if (!digiBal || !saladBal) {
            throw new BridgeError("SERVICE_TRANSFER_RECEIPT_UNAVAILABLE", "Service transfer committed but balance summaries are unavailable; reconcile the cycle key.");
          }
          const msg = [
            `🔁 *[Auto-Transfer Ngày ${String(vn.day).padStart(2, "0")}] Đã tự động chuyển tiền dịch vụ (\`${vn.cycleMonth}\`)*`,
            `• Nguồn: *${svcCfg.source_account}* → Đích: *${svcCfg.target_account}*`,
            `• Số tiền: *${fmtVnd(totalEnabled)}* (${namesList})`,
            `• Out UUID: \`${transfer.id}\``,
            `• In UUID: \`${transfer.paired_transaction_id}\``,
            `──────────────`,
            `🏦 *${svcCfg.source_account}:* ${fmtVnd(saladBal.available_balance)} | *${svcCfg.target_account}:* *${fmtVnd(digiBal.available_balance)}*`,
          ].join("\n");
          await sendTgText(env, chatId, msg);
        }
        results.push({ task: "auto_transfer", total: totalEnabled, out_id: transfer.id, in_id: transfer.paired_transaction_id });
      }
    }

    // 2. Pre-check Vcb Digi balance 1 day before any enabled service pay_day (silent if enough!)
    if (svcCfg.pre_check_enabled && enabledItems.length > 0 && chatId) {
      const dueTomorrow = enabledItems.filter((it) => Number(it.pay_day) === vn.tomorrowDay);
      if (dueTomorrow.length > 0) {
        const neededTomorrow = dueTomorrow.reduce((s, i) => s + Number(i.amount || 0), 0);
        const digiBal = await getAccountOwnBalance(env, svcCfg.target_account);
        if (digiBal.own < neededTomorrow) {
          const exactShort = Math.round(neededTomorrow - digiBal.own);
          const roundedShort = roundUpTopup(exactShort);
          const names = dueTomorrow.map((i) => `• *${i.name}*: *${fmtVnd(i.amount)}*`).join("\n");
          const alertMsg = [
            `⚠️ *[Nhắc trước 1 ngày] Số dư \`${svcCfg.target_account}\` chưa đủ trả dịch vụ ngày mai!*`,
            names,
            `──────────────`,
            `∑ Cần trả ngày mai: *${fmtVnd(neededTomorrow)}*`,
            `🏦 Số dư \`${svcCfg.target_account}\` hiện tại: *${fmtVnd(digiBal.own)}*`,
            `👉 Thiếu thực tế: \`${fmtVnd(exactShort)}\` • Gợi ý nạp: *${fmtVnd(roundedShort)}*`,
          ].join("\n");
          await sendTgText(env, chatId, alertMsg);
          results.push({ task: "digi_precheck_shortfall", shortfall: exactShort });
        }
      }
    }

    // 3. On service pay_day: DO NOT auto-post; ask user to confirm before creating Bills & Utilities txn
    if (chatId) {
      const dueToday = enabledItems.filter((it) => Number(it.pay_day) === vn.day);
      for (const svc of dueToday) {
        const noteMarker = `Thanh toán ${svc.name}`;
        const exists = await alreadyPostedNoteInMonth(env, noteMarker, vn.cycleMonth);
        if (exists) continue;
        const digiBal = await getAccountOwnBalance(env, svcCfg.target_account);
        const askMsg = [
          `🔔 *[Đến hạn dịch vụ - Ngày ${String(vn.day).padStart(2, "0")}] ${svc.name} (\`${vn.cycleMonth}\`)*`,
          `• Số tiền: *${fmtVnd(svc.amount)}*`,
          `• Tài khoản: *${svcCfg.target_account}* (Số dư hiện tại: ${fmtVnd(digiBal.own)})`,
          ``,
          `Ngân hàng đã trừ tiền gói *${svc.name}* chưa? Bấm xác nhận để ghi giao dịch \`Bills & Utilities\`:`,
        ].join("\n");
        await sendTgText(env, chatId, askMsg, {
          inline_keyboard: [[
            { text: "✅ Đã trừ — Tạo Txn", callback_data: `svc_pay_ok:${svc.key}:${vn.cycleMonth}` },
            { text: "❌ Chưa trừ / Bỏ qua", callback_data: `svc_pay_skip:${svc.key}:${vn.cycleMonth}` },
          ]],
        });
        results.push({ task: "service_pay_ask", service: svc.name });
      }
    }

    return results;
  }

  async function runSalaryAskTask(env, settings, vn, chatId) {
    const sal = settings.salary;
    if (!sal.enabled || !chatId) return { status: "skipped" };
    const targetDay = Math.min(Number(sal.day_of_month || 30), vn.lastDayOfMonth);
    if (vn.day !== targetDay) return { status: "not_due_today" };

    const alreadyPosted = await alreadyPostedNoteInMonth(env, `Salad T${vn.month}`, vn.cycleMonth);
    if (alreadyPosted) return { status: "already_posted" };

    const lastAmt = await getLastSalaryAmount(env, sal.account_name, sal.default_amount);
    const totalSvc = (settings.services_digi?.items || [])
      .filter((i) => i.enabled)
      .reduce((s, i) => s + Number(i.amount || 0), 0);

    const text = [
      `💰 *[18:00 - Ngày ${targetDay}] Bạn đã nhận lương \`${sal.account_name}\` kỳ \`${vn.cycleMonth}\` chưa?*`,
      `• Mức lương tháng trước (DB): *${fmtVnd(lastAmt)}*`,
      totalSvc > 0 ? `• _(Lưu ý: Sáng mùng 1 hệ thống sẽ tự chuyển *${fmtVnd(totalSvc)}* sang \`${settings.services_digi.target_account}\` cho các dịch vụ đang bật)_` : "",
      ``,
      `Chọn thao tác bên dưới:`,
    ].filter(Boolean).join("\n");

    const row1 = [];
    if (lastAmt > 0) {
      row1.push({ text: `✅ Có (${fmtVnd(lastAmt)})`, callback_data: `sal_ok:${vn.cycleMonth}:${lastAmt}` });
    }
    row1.push({ text: "✏️ Nhập số khác", callback_data: `sal_custom:${vn.cycleMonth}` });
    await sendTgText(env, chatId, text, {
      inline_keyboard: [
        row1,
        [{ text: "❌ Chưa nhận / Bỏ qua", callback_data: `sal_skip:${vn.cycleMonth}` }],
      ],
    });
    return { status: "asked", cycleMonth: vn.cycleMonth, lastAmt };
  }

  async function runHourlySystemCron(env, { now = new Date(), autopayCycle } = {}) {
    const settings = await getSystemSettings(env);
    const vn = getVnNowDetails(now);
    const chatId = await resolveDefaultChatId(env);
    const out = { vn_date: vn.isoDate, vn_hour: vn.hour, actions: [] };

    if (vn.hour === Number(settings.autopay.morning_hour_vn ?? 8)) {
      if (autopayCycle) {
        out.actions.push({ autopay_08h: await autopayCycle.runAutopayCron(env, { stage: "08h", now }) });
      }
      out.actions.push({ services_08h: await runMorningServicesTasks(env, settings, vn, chatId) });
    }
    if (vn.hour === Number(settings.autopay.evening_hour_vn ?? 17)) {
      if (autopayCycle) {
        out.actions.push({ autopay_17h: await autopayCycle.runAutopayCron(env, { stage: "17h", now }) });
      }
    }
    if (vn.hour === Number(settings.salary.hour_vn ?? 18)) {
      out.actions.push({ salary_18h: await runSalaryAskTask(env, settings, vn, chatId) });
    }
    return out;
  }

  async function handleSystemCallback(env, { chatId, msgId, data, loadTgSession, saveTgSession }) {
    const settings = await getSystemSettings(env);
    const parts = String(data || "").split(":");
    const action = parts[0];

    if (action === "sal_skip") {
      await editTgText(env, chatId, msgId, `❎ Đã bỏ qua ghi nhận lương kỳ \`${parts[1] || ""}\`.`);
      return;
    }

    if (action === "sal_custom") {
      const cycleMonth = parts[1] || getVnDateParts().cycleMonth;
      if (loadTgSession && saveTgSession) {
        const session = await loadTgSession(env, chatId);
        await saveTgSession(env, chatId, session.history || [], {
          type: "salary_input",
          cycle_month: cycleMonth,
          account_name: settings.salary.account_name,
          msg_id: msgId,
        });
      }
      await editTgText(
        env,
        chatId,
        msgId,
        `✏️ *Nhập số tiền lương \`${settings.salary.account_name}\` kỳ \`${cycleMonth}\`:*\n👉 Nhắn trực tiếp số tiền (VD: \`35000000\` hoặc \`35tr\`), hoặc nhắn \`huỷ\` để dừng.`,
      );
      return;
    }

    if (action === "sal_ok") {
      const cycleMonth = parts[1] || getVnDateParts().cycleMonth;
      const amount = Number(parts[2] || 0);
      if (!settings.salary.enabled || !Number.isFinite(amount) || amount <= 0) {
        await editTgText(env, chatId, msgId, "⚠️ Số tiền lương không hợp lệ.");
        return;
      }
      const monthNum = Number(cycleMonth.slice(5, 7));
      return previewPayment(env, chatId, msgId, {
        account_name: settings.salary.account_name,
        type: "income",
        amount,
        category_name: "Salary",
        notes: `Salad T${monthNum}`,
      }, `salary:${cycleMonth}`);
    }

    if (action === "svc_pay_skip") {
      const svcKey = parts[1];
      const svc = (settings.services_digi.items || []).find((i) => i.key === svcKey);
      await editTgText(env, chatId, msgId, `❎ Đã bỏ qua thanh toán *${svc?.name || svcKey}* kỳ \`${parts[2] || ""}\`.`);
      return;
    }

    if (action === "svc_pay_ok") {
      const svcKey = parts[1];
      const cycleMonth = parts[2] || getVnDateParts().cycleMonth;
      const svc = (settings.services_digi.items || []).find((i) => i.key === svcKey);
      if (!svc?.enabled) {
        await editTgText(env, chatId, msgId, `⚠️ Không tìm thấy cấu hình dịch vụ \`${svcKey}\`.`);
        return;
      }
      const exists = await alreadyPostedNoteInMonth(env, `Thanh toán ${svc.name}`, cycleMonth);
      if (exists) {
        await editTgText(env, chatId, msgId, `✅ Giao dịch *Thanh toán ${svc.name}* kỳ \`${cycleMonth}\` đã tồn tại trong DB rồi.`);
        return;
      }
      return previewPayment(env, chatId, msgId, {
        account_name: settings.services_digi.target_account,
        type: "expense",
        amount: svc.amount,
        category_name: "Bills & Utilities",
        notes: `Thanh toán ${svc.name}`,
      }, `service:${svcKey}:${cycleMonth}`);
    }
  }

  async function handleSalaryTextInput(env, { chatId, text, session, saveTgSession }) {
    const pending = session?.pending_action;
    if (!pending || pending.type !== "salary_input") return false;
    const norm = String(text || "").trim().toLowerCase();
    if (/^(huỷ|hủy|huy|cancel|dừng|dung|thôi|thoi)$/i.test(norm)) {
      await saveTgSession(env, chatId, session.history || [], null);
      await sendTgText(env, chatId, "❎ Đã huỷ nhập lương.");
      return true;
    }
    const amt = parseVndAmount(text);
    if (!amt || amt <= 0) {
      await sendTgText(env, chatId, `⚠️ Không nhận diện được số tiền \`${text}\`. Nhắn số tiền hợp lệ (VD: \`35000000\` hoặc \`35tr\`) hoặc \`huỷ\`.`);
      return true;
    }
    const cycleMonth = pending.cycle_month || getVnDateParts().cycleMonth;
    const monthNum = Number(cycleMonth.slice(5, 7));
    await previewPayment(env, chatId, pending.msg_id, {
      account_name: pending.account_name || "Vcb Salad",
      type: "income",
      amount: amt,
      category_name: "Salary",
      notes: `Salad T${monthNum}`,
    }, `salary:${cycleMonth}`);
    return true;
  }

  return {
    getSystemSettings,
    saveSystemSettings,
    runHourlySystemCron,
    handleSystemCallback,
    handleSalaryTextInput,
  };
}
