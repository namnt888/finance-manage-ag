/** Purpose: Coordinate scheduled system automation; Owns: salary and service reminders and callbacks.
 * Dependencies: Injected database, ledger and Telegram services.
 * Invariants: Unreadable settings stop automation; monthly service transfers are atomic, keyed ledger operations.
 */
import { getVnDateParts, roundUpTopup } from "./autopay_cycle.mjs";
import { BridgeError } from "./core/errors.mjs";
import { z } from "zod";

const SETTINGS_CONFIG_ID = "system_settings_v1";
const hour = z.number().int().min(0).max(23);
const day = z.number().int().min(1).max(31);
const amount = z.number().finite().nonnegative();
const accountName = z.string().trim().min(1);
const settingsSchema = z.object({
  autopay: z.object({
    morning_hour_vn: hour.optional(), evening_hour_vn: hour.optional(),
  }).passthrough().optional(),
  salary: z.object({
    enabled: z.boolean().optional(), day_of_month: day.optional(), hour_vn: hour.optional(),
    account_name: accountName.optional(), default_amount: amount.optional(),
  }).passthrough().optional(),
  services_digi: z.object({
    source_account: accountName.optional(), target_account: accountName.optional(),
    auto_transfer_enabled: z.boolean().optional(), auto_transfer_day: day.optional(),
    pre_check_enabled: z.boolean().optional(),
    items: z.array(z.object({
      key: z.string().optional(), name: z.string().optional(), amount: amount.optional(),
      pay_day: day.optional(), enabled: z.boolean().optional(),
    }).passthrough()).optional(),
  }).passthrough().optional(),
}).passthrough();

export const DEFAULT_SYSTEM_SETTINGS = {
  autopay: {
    morning_hour_vn: 8,
    evening_hour_vn: 17,
    precondition_days: 10,
    rounding_step_small: 10000,
    rounding_step_large: 100000,
  },
  salary: {
    enabled: true,
    day_of_month: 30,
    hour_vn: 18,
    account_name: "Vcb Salad",
    default_amount: 0,
  },
  services_digi: {
    source_account: "Vcb Salad",
    target_account: "Vcb Digi",
    auto_transfer_enabled: true,
    auto_transfer_day: 1,
    pre_check_enabled: true,
    items: [
      { key: "google_one", name: "Google One", amount: 145456, pay_day: 1, enabled: true },
      { key: "icloud", name: "iCloud", amount: 308900, pay_day: 18, enabled: true },
      { key: "youtube", name: "YouTube", amount: 175456, pay_day: 20, enabled: true },
    ],
  },
};

function fmtVnd(amount) {
  return `${Math.round(Number(amount || 0)).toLocaleString("vi-VN")} ₫`;
}

function mergeSettings(raw) {
  const base = JSON.parse(JSON.stringify(DEFAULT_SYSTEM_SETTINGS));
  if (!raw || typeof raw !== "object") return base;
  if (raw.autopay && typeof raw.autopay === "object") {
    Object.assign(base.autopay, raw.autopay);
  }
  if (raw.salary && typeof raw.salary === "object") {
    Object.assign(base.salary, raw.salary);
  }
  if (raw.services_digi && typeof raw.services_digi === "object") {
    const { items, ...rest } = raw.services_digi;
    Object.assign(base.services_digi, rest);
    if (Array.isArray(items) && items.length > 0) {
      base.services_digi.items = items.map((it) => ({
        key: String(it.key || it.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "_"),
        name: String(it.name || it.key || "Service").trim(),
        amount: Math.max(0, Math.round(Number(it.amount || 0))),
        pay_day: Math.min(31, Math.max(1, Number(it.pay_day || 1))),
        enabled: it.enabled !== false,
      }));
    }
  }
  return base;
}

function parseVndAmount(raw) {
  const cleaned = String(raw || "").trim().toLowerCase().replace(/\s+/g, "");
  if (!cleaned) return null;
  const trMatch = cleaned.match(/^(\d+(?:[.,]\d+)?)tr(?:(\d+))?$/);
  if (trMatch) {
    const base = Number(trMatch[1].replace(",", ".")) * 1000000;
    const tail = trMatch[2] ? Number(trMatch[2].padEnd(3, "0").slice(0, 3)) * 1000 : 0;
    return Math.round(base + tail);
  }
  const kMatch = cleaned.match(/^(\d+(?:[.,]\d+)?)k$/);
  if (kMatch) return Math.round(Number(kMatch[1].replace(",", ".")) * 1000);
  const digits = cleaned.replace(/[.,₫đd]/g, "");
  if (/^\d+$/.test(digits)) return Number(digits);
  return null;
}

function getVnNowDetails(now = new Date()) {
  const vn = new Date(now.getTime() + 7 * 3600 * 1000);
  const parts = getVnDateParts(now);
  const hour = vn.getUTCHours();
  const lastDayOfMonth = new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate();
  const tomorrowDate = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
  const tomorrowDay = tomorrowDate.getUTCDate();
  return { ...parts, hour, lastDayOfMonth, tomorrowDay };
}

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

  /** Scheduled settings authorize the transfer. One cycle key replays both UUIDs; ledger rolls back all legs
   * on failure and never retries unknown outcomes. Receipt summaries and Telegram follow commit; no GAS. */
  async function runMorningServicesTasks(env, settings, vn, chatId) {
    const svcCfg = settings.services_digi;
    const enabledItems = (svcCfg.items || []).filter((it) => it.enabled);
    const totalEnabled = enabledItems.reduce((sum, it) => sum + Number(it.amount || 0), 0);
    const results = [];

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
