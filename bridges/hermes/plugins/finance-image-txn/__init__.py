"""finance-image-txn plugin — bank screenshot → reviewed draft → confirmed ledger write.

Flow (Telegram only):
  1. The adapter downloads the pasted photo and the post-admission hook receives
     its local path in ``media_urls``.
  2. The plugin posts the image (base64) to the Bridge ``/webhook/samsung``
     preview endpoint. The Worker's Vision Router reads the screenshot, guesses
     the bank/account, the expense/income/transfer direction and the amount, and
     returns a signed draft (``confirmation_token`` + frozen ``parsed`` plan).
  3. The plugin replies with a plain-text preview and stores the signed draft for
     that chat (5-minute expiry, same as the Worker signature).
  4. Replying "ok" / "xác nhận" / "ghi" confirms via the same endpoint with
     ``confirm: true`` and prints the real UUID; "hủy" drops the draft.

Nothing is written before an explicit confirmation. Failures fall through to the
normal agent turn (return []), never a silent write.
"""
from __future__ import annotations

import base64
import json
import re
import time
import urllib.request
from pathlib import Path

HOME = Path.home()
STATE_PATH = HOME / ".hermes" / "cache" / "finance_image_pending.json"
REPO_ENV_CANDIDATES = [
    Path("/Users/rei/Library/Mobile Documents/com~apple~CloudDocs/github2027/finance-manage-ag/.env.local"),
    HOME / ".hermes" / ".env",
]
BRIDGE_BASE = "https://finance-manage-ag-bridge.namnt05.workers.dev"
PREVIEW_URL = f"{BRIDGE_BASE}/webhook/samsung"
PENDING_TTL = 300  # Worker draft signature expires after 5 minutes.
MAX_IMAGE_BYTES = 4 * 1024 * 1024

CONFIRM_RE = re.compile(r"^(ok|oke|okay|okie|yes|y|xác nhận|xac nhan|đồng ý|dong y|ghi|ghi db|duyệt|duyet|lưu|luu)\b")
CANCEL_RE = re.compile(r"^(hủy|huỷ|huy|cancel|thôi|thoi|không|khong|ko|no)\b", re.IGNORECASE)
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def _token() -> str:
    for path in REPO_ENV_CANDIDATES:
        try:
            for line in path.read_text().splitlines():
                if line.startswith("BRIDGE_API_TOKEN="):
                    value = line.split("=", 1)[1].strip().strip("'\"")
                    if value:
                        return value
        except Exception:
            continue
    return ""


def _post(payload: dict, timeout: int = 35):
    token = _token()
    if not token:
        raise RuntimeError("BRIDGE_API_TOKEN not set")
    req = urllib.request.Request(
        PREVIEW_URL, data=json.dumps(payload).encode(),
        headers={"X-Bridge-Token": token, "Content-Type": "application/json",
                 "User-Agent": "hermes-finance-image/1.0"},
        method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.load(resp)


def _load_state() -> dict:
    try:
        return json.loads(STATE_PATH.read_text())
    except Exception:
        return {}


def _save_state(state: dict) -> None:
    try:
        STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
        STATE_PATH.write_text(json.dumps(state))
    except Exception:
        pass


def _chat_id(source) -> str:
    if isinstance(source, dict):
        return str(source.get("chat_id") or source.get("user_id") or "")
    return ""


def _vnd(value) -> str:
    try:
        return f"{int(round(float(value))):,} ₫".replace(",", ".")
    except Exception:
        return str(value)


def _type_label(parsed: dict) -> str:
    return {"expense": "💸 Chi (tiền ra)", "income": "💰 Thu (tiền vào)",
            "transfer": "🔁 Chuyển khoản nội bộ"}.get(parsed.get("type") or "", "❔ Chưa rõ chiều tiền")


def _format_preview(parsed: dict, inserted: dict) -> str:
    lines = ["🧾 *Nháp giao dịch từ ảnh*"]
    amount = parsed.get("amount") or inserted.get("amount")
    lines.append(f"• Số tiền: {_vnd(amount)}")
    lines.append(f"• Loại: {_type_label(parsed)}")
    account = parsed.get("account_name") or inserted.get("account_name")
    if parsed.get("type") == "transfer" and parsed.get("target_account_name"):
        lines.append(f"• Tài khoản: {account} → {parsed.get('target_account_name')}")
    elif account:
        lines.append(f"• Tài khoản: {account}")
    if parsed.get("category_name"):
        lines.append(f"• Danh mục: {parsed['category_name']}")
    if parsed.get("person_name"):
        lines.append(f"• Người: {parsed['person_name']}")
    if parsed.get("notes"):
        lines.append(f"• Ghi chú: {parsed['notes']}")
    if parsed.get("occurred_at"):
        lines.append(f"• Thời gian: {parsed['occurred_at']}")
    conf = parsed.get("confidence")
    if isinstance(conf, (int, float)):
        flag = " ⚠️ thấp" if conf < 0.7 else ""
        lines.append(f"• Độ tin cậy: {conf:.2f}{flag}")
    lines.append("")
    lines.append('Trả lời "ok" để ghi DB, "hủy" để bỏ (hết hạn sau 5 phút).')
    return "\n".join(lines)


def _handle_image(chat_id: str, media_urls: list, media_types: list, text: str) -> list:
    image_path = None
    for path, mtype in zip(media_urls, media_types or [""] * len(media_urls)):
        if str(mtype).startswith("image/") or str(path).lower().endswith((".jpg", ".jpeg", ".png", ".webp")):
            image_path = str(path)
            break
    if not image_path:
        return []
    try:
        raw = Path(image_path).read_bytes()
    except Exception:
        return []
    if not raw or len(raw) > MAX_IMAGE_BYTES:
        return [{"action": "handled", "reply": "Ảnh quá lớn hoặc không đọc được (giới hạn 4 MB)."}]
    payload = {"image_base64": base64.b64encode(raw).decode()}
    if text:
        payload["text"] = text
    try:
        result = _post(payload)
    except Exception:
        return []

    if result.get("status") == "duplicate":
        ids = UUID_RE.findall(json.dumps(result.get("inserted") or {}))
        return [{"action": "handled",
                 "reply": f"Ảnh này đã được ghi trước đó{(' — UUID ' + ids[0]) if ids else ''}."}]
    if result.get("error_code"):
        return [{"action": "handled", "reply": f"Không tạo được nháp: {result['error_code']}"}]
    parsed = result.get("parsed") or {}
    inserted = result.get("inserted") or {}
    token = result.get("confirmation_token")
    if not token:
        return [{"action": "handled", "reply": "Worker không trả về confirmation token; chưa thể ghi DB."}]
    if parsed.get("kind") == "balance_snapshot":
        diff = (inserted or {}).get("diff") or (inserted or {}).get("balance_diff")
        body = ["📸 *Ảnh số dư* (không ghi DB)"]
        if parsed.get("balance_after") is not None:
            body.append(f"• Số dư trong ảnh: {_vnd(parsed.get('balance_after'))}")
        if diff is not None:
            body.append(f"• Lệch so với Live DB: {_vnd(diff)}")
        return [{"action": "handled", "reply": "\n".join(body)}]

    state = _load_state()
    state[chat_id] = {"token": token, "parsed": parsed, "inserted": inserted,
                      "ts": time.time(), "image": image_path}
    _save_state(state)
    return [{"action": "handled", "reply": _format_preview(parsed, inserted)}]


def _handle_text(chat_id: str, text: str) -> list:
    state = _load_state()
    pending = state.get(chat_id)
    if not pending:
        return []
    if time.time() - float(pending.get("ts") or 0) > PENDING_TTL:
        state.pop(chat_id, None)
        _save_state(state)
        return [{"action": "handled", "reply": "Nháp đã hết hạn (5 phút). Gửi lại ảnh nếu vẫn muốn ghi."}]
    lowered = text.strip().lower()
    if CANCEL_RE.match(lowered):
        state.pop(chat_id, None)
        _save_state(state)
        return [{"action": "handled", "reply": "Đã bỏ nháp, không ghi gì vào DB."}]
    if not CONFIRM_RE.match(lowered):
        return []
    try:
        result = _post({"confirm": True, "confirmation_token": pending["token"],
                        "parsed": pending["parsed"]})
    except Exception as exc:
        return [{"action": "handled", "reply": f"Ghi DB thất bại: {exc}. Nháp vẫn giữ, thử lại \"ok\"."}]
    if result.get("error_code"):
        return [{"action": "handled", "reply": f"Ghi DB bị từ chối: {result['error_code']}"}]
    state.pop(chat_id, None)
    _save_state(state)
    inserted = result.get("inserted") or {}
    ids = UUID_RE.findall(json.dumps(inserted))
    uid = ids[0] if ids else "(không thấy UUID trong receipt)"
    parsed = result.get("parsed") or pending.get("parsed") or {}
    lines = ["✅ *Đã ghi DB*", f"• UUID: {uid}", f"• Số tiền: {_vnd(parsed.get('amount'))}",
             f"• Loại: {_type_label(parsed)}"]
    if parsed.get("account_name"):
        lines.append(f"• Tài khoản: {parsed['account_name']}")
    return [{"action": "handled", "reply": "\n".join(lines)}]


def handle(session_key, platform, source, message_id, text, media_urls=None, media_types=None):
    if platform and platform != "telegram":
        return []
    chat_id = _chat_id(source)
    if not chat_id:
        return []
    if media_urls:
        return _handle_image(chat_id, media_urls, list(media_types or []), text or "")
    if text:
        return _handle_text(chat_id, text)
    return []


def register(ctx) -> None:
    ctx.register_hook("post_gateway_admission", handle)
