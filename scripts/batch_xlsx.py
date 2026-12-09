#!/usr/bin/env python3
"""
Universal Zero-Dependency Excel Batch Inspector & Generator (`batch_xlsx.py`)
=============================================================================
Designed for `finance-manage-ag` (Zero-Code / Agent-First Personal Finance).
Uses 100% Python Standard Library (`zipfile`, `xml.etree.ElementTree`, `urllib.request`, `json`)
so it runs on any macOS / Linux / GitHub Actions runner without `pip install openpyxl`.

Capabilities:
1. `inspect <path_to_xlsx>`:
   Auto-discovers sheets, header row, column mappings (STT, Account No, Receiver,
   Bank Name, Amount, Note), sample dummy rows, cell style IDs (`s="..."`), and
   embedded Bank Lookup dropdown sheets for ANY new bank `.xlsx` template.
2. `generate --bank <MBB|VIB|...> [--batch-id <uuid> | --items-json <json_or_path>] [--output <out.xlsx>]`:
   Clones the original `.xlsx` template byte-for-byte, resolves `mapped_bank_name`
   via Neon `bank_mappings` (with fallback to the template's embedded bank sheet),
   removes sample dummy rows (e.g. rows 5..14 in `vib.xlsx`), writes real batch rows
   preserving exact cell styles (`s="..."`), and updates `xl/sharedStrings.xml`.
"""

import argparse
import copy
import hashlib
import json
import os
import re
import sys
import uuid
import zipfile
from datetime import datetime
import xml.etree.ElementTree as ET

SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)
import neon_cli as db_cli

MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
AC_NS = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac"
ET.register_namespace("", MAIN_NS)
ET.register_namespace("r", "http://schemas.openxmlformats.org/officeDocument/2006/relationships")
ET.register_namespace("mc", "http://schemas.openxmlformats.org/markup-compatibility/2006")
ET.register_namespace("x14ac", AC_NS)

REPO_ROOT = os.path.dirname(SCRIPTS_DIR)

# Built-in verified schemas for MBB and VIB; any new bank template in batches/templates/<bank>.xlsx
# is either loaded from Turso `batch_settings.export_config` or auto-detected via `inspect_xlsx()`.
BUILTIN_SCHEMAS = {
    "MBB": {
        "bank_type": "MBB",
        "template_file": os.path.join(REPO_ROOT, "batches", "templates", "mbb.xlsx"),
        "target_sheet_xml": "xl/worksheets/sheet1.xml",
        "header_row": 2,
        "start_row": 3,
        "bank_name_field": "mbb_name",
        "row_spans": "1:6",
        "columns": [
            {"col": "A", "field": "index", "type": "number", "style": "3"},
            {"col": "B", "field": "bank_number", "type": "string", "style": "3"},
            {"col": "C", "field": "receiver_name", "type": "string", "style": "3"},
            {"col": "D", "field": "mapped_bank_name", "type": "string", "style": "3"},
            {"col": "E", "field": "amount", "type": "number", "style": "4"},
            {"col": "F", "field": "note", "type": "string", "style": "3"},
        ],
    },
    "VIB": {
        "bank_type": "VIB",
        "template_file": os.path.join(REPO_ROOT, "batches", "templates", "vib.xlsx"),
        "target_sheet_xml": "xl/worksheets/sheet1.xml",
        "header_row": 4,
        "start_row": 5,
        "bank_name_field": "vib_name",
        "row_spans": "1:7",
        "columns": [
            {"col": "A", "field": "index", "type": "number", "style": "30"},
            {"col": "B", "field": "receiver_name", "type": "string", "style": "32"},
            {"col": "C", "field": "bank_number", "type": "string", "style": "31"},
            {"col": "D", "field": "amount", "type": "number", "style": "33"},
            {"col": "E", "field": "note", "type": "string", "style": "36"},
            {"col": "F", "field": "mapped_bank_name", "type": "string", "style": "37"},
        ],
    },
    "VPB": {
        "bank_type": "VPB",
        "template_file": os.path.join(REPO_ROOT, "batches", "templates", "vpbank.xlsx"),
        "target_sheet_xml": "xl/worksheets/sheet1.xml",
        "header_row": 1,
        "start_row": 2,
        "bank_name_field": "vpb_name",
        "row_spans": "1:7",
        "columns": [
            {"col": "A", "field": "index", "type": "number", "style": "2"},
            {"col": "B", "field": "bank_number", "type": "string", "style": "3"},
            {"col": "C", "field": "receiver_name", "type": "string", "style": "4"},
            {"col": "D", "field": "amount", "type": "number", "style": "5"},
            {"col": "E", "field": "mapped_bank_name", "type": "string", "style": "4"},
            {"col": "F", "field": "bank_id", "type": "number", "style": "2"},
            {"col": "G", "field": "note", "type": "string", "style": "4"},
        ],
    },
}


def db_query(sql, params=None):
    """Execute SQL against Live DB (Turso/libSQL primary via Bridge or local helper)."""
    res = db_cli.run_sql(sql, params or [])
    if isinstance(res, dict):
        return res.get("rows", [])
    return res or []


# Backward-compatible alias for any callers importing neon_query
neon_query = db_query


def split_col_row(cell_ref):
    col = "".join(ch for ch in cell_ref if ch.isalpha())
    row = int("".join(ch for ch in cell_ref if ch.isdigit()) or "0")
    return col, row


def col_num_to_letter(n):
    """Convert 1-based column index to Excel column letters (1 -> A, 27 -> AA)."""
    result = ""
    while n > 0:
        n, rem = divmod(n - 1, 26)
        result = chr(ord("A") + rem) + result
    return result


def read_shared_strings(zf):
    if "xl/sharedStrings.xml" not in zf.namelist():
        return []
    root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
    ns = {"m": MAIN_NS}
    strings = []
    for si in root.findall("m:si", ns):
        texts = [t.text or "" for t in si.findall(".//m:t", ns)]
        strings.append("".join(texts))
    return strings


def classify_header_field(header_text):
    h = header_text.lower()
    if h.strip() in ("#", "stt", "no") or h.strip() == "ord." or "số thứ tự" in h:
        return ("index", "number")
    if "số tài khoản" in h or "account no" in h or "stk" in h or "tài khoản nhận" in h:
        return ("bank_number", "string")
    if "người nhận" in h or "thụ hưởng" in h or "beneficiary" in h or "tên tài khoản" in h or "account name" in h:
        if "ngân hàng" not in h and "bank" not in h:
            return ("receiver_name", "string")
    if "bank id" in h or "bankid" in h or "bank_code" in h:
        return ("bank_id", "number")
    if "ngân hàng" in h or "bank" in h or "chi nhánh" in h:
        return ("mapped_bank_name", "string")
    if "số tiền" in h or "amount" in h:
        return ("amount", "number")
    if "nội dung" in h or "diễn giải" in h or "detail" in h or "description" in h or "remark" in h:
        return ("note", "string")
    return ("unknown", "string")


def inspect_xls(xls_path):
    """Auto-discover structure of a legacy .xls template using xlrd."""
    import xlrd
    wb = xlrd.open_workbook(xls_path)
    sheet = wb.sheet_by_index(0)
    rows_summary = []
    for r_idx in range(sheet.nrows):
        row_data = {}
        for c_idx in range(sheet.ncols):
            col_letter = col_num_to_letter(c_idx + 1)  # xlrd columns are 0-indexed, convert to 1-based
            val = sheet.cell_value(r_idx, c_idx)
            if val and str(val).strip():
                row_data[col_letter] = str(val)
        if row_data:
            rows_summary.append({"row": r_idx + 1, "cells": row_data, "styles": {}})

    # Detect header row (look for typical fields)
    header_row_info = None
    for r_info in rows_summary[:15]:
        joined = " | ".join(str(v) for v in r_info["cells"].values()).lower()
        if ("stt" in joined or "số tài khoản" in joined or "#" in joined) and ("số tiền" in joined or "amount" in joined or "tiền" in joined):
            header_row_info = r_info
            break
    if not header_row_info and rows_summary:
        header_row_info = rows_summary[0]

    if header_row_info:
        h_row = header_row_info["row"]
        start_row = h_row + 1
        sample_row = next((r for r in rows_summary if r["row"] == start_row), header_row_info)
        cols_config = []
        for col_letter, h_text in sorted(header_row_info["cells"].items()):
            field_name, field_type = classify_header_field(str(h_text))
            style_id = sample_row["styles"].get(col_letter) or header_row_info["styles"].get(col_letter) or "0"
            cols_config.append({
                "col": col_letter,
                "field": field_name,
                "type": field_type,
                "style": style_id,
                "header": h_text,
            })

        return {
            "file": xls_path,
            "sheet_names": [s.name for s in wb.sheets()],
            "sheets": {
                "xl/worksheets/sheet1.xml": {
                    "non_empty_rows": len(rows_summary),
                    "preview_rows": rows_summary[:10],
                }
            },
            "detected_schema": {
                "sheet_name": wb.sheet_by_index(0).name,
                "header_row": h_row,
                "start_row": start_row,
                "columns": cols_config,
            },
        }

    return {
        "file": xls_path,
        "sheet_names": [s.name for s in wb.sheets()],
        "sheets": {},
        "detected_schema": None,
    }


def inspect_xlsx(xlsx_path):
    """Auto-discover structure of any bank .xlsx or .xls template."""
    if not os.path.exists(xlsx_path):
        raise FileNotFoundError(f"File not found: {xlsx_path}")

    # Handle legacy .xls format via xlrd
    if xlsx_path.lower().endswith(".xls"):
        return inspect_xls(xlsx_path)

    with zipfile.ZipFile(xlsx_path, "r") as zf:
        strings = read_shared_strings(zf)
        ns = {"m": MAIN_NS}

        wb_root = ET.fromstring(zf.read("xl/workbook.xml"))
        sheet_names = [
            s.attrib.get("name")
            for s in wb_root.findall(".//m:sheets/m:sheet", ns)
        ]

        sheet_files = sorted(
            [f for f in zf.namelist() if f.startswith("xl/worksheets/sheet") and f.endswith(".xml")]
        )

        report = {
            "file": xlsx_path,
            "sheet_names": sheet_names,
            "sheets": {},
            "detected_schema": None,
        }

        for sf in sheet_files:
            s_root = ET.fromstring(zf.read(sf))
            rows_summary = []
            for row_el in s_root.findall(".//m:sheetData/m:row", ns):
                r_num = int(row_el.attrib.get("r", "0"))
                cells = {}
                styles = {}
                for c in row_el.findall("m:c", ns):
                    col, _ = split_col_row(c.attrib.get("r", ""))
                    t = c.attrib.get("t")
                    s = c.attrib.get("s")
                    v_el = c.find("m:v", ns)
                    is_el = c.find("m:is", ns)
                    val = None
                    if v_el is not None and v_el.text is not None:
                        val = strings[int(v_el.text)] if t == "s" and int(v_el.text) < len(strings) else v_el.text
                    elif is_el is not None:
                        val = "".join(t_el.text or "" for t_el in is_el.findall(".//m:t", ns))
                    if val is not None:
                        cells[col] = val
                    if s is not None:
                        styles[col] = s
                if cells:
                    rows_summary.append({"row": r_num, "cells": cells, "styles": styles})
            report["sheets"][sf] = {
                "non_empty_rows": len(rows_summary),
                "preview_rows": rows_summary[:10],
            }

            # Auto-detect header row on primary sheet (sheet1.xml)
            if sf == "xl/worksheets/sheet1.xml":
                header_row_info = None
                for r_info in rows_summary[:10]:
                    joined = " | ".join(str(v) for v in r_info["cells"].values()).lower()
                    if ("stt" in joined or "số tài khoản" in joined) and ("số tiền" in joined or "amount" in joined):
                        header_row_info = r_info
                        break
                if header_row_info:
                    h_row = header_row_info["row"]
                    start_row = h_row + 1
                    sample_row = next((r for r in rows_summary if r["row"] == start_row), header_row_info)
                    cols_config = []
                    for col_letter, h_text in sorted(header_row_info["cells"].items()):
                        field_name, field_type = classify_header_field(str(h_text))
                        style_id = sample_row["styles"].get(col_letter) or header_row_info["styles"].get(col_letter) or "0"
                        cols_config.append({
                            "col": col_letter,
                            "field": field_name,
                            "type": field_type,
                            "style": style_id,
                            "header": str(h_text).replace("\n", " "),
                        })
                    report["detected_schema"] = {
                        "bank_type": os.path.splitext(os.path.basename(xlsx_path))[0].upper(),
                        "template_file": xlsx_path,
                        "target_sheet_xml": sf,
                        "header_row": h_row,
                        "start_row": start_row,
                        "existing_sample_rows": [r["row"] for r in rows_summary if r["row"] >= start_row],
                        "columns": cols_config,
                    }

        return report


def fetch_export_profile(bank_type, profile_version=None):
    params = [bank_type.upper()]
    version_clause = ""
    if profile_version is not None:
        params.append(int(profile_version))
        version_clause = " AND profile_version = $2"
    try:
        rows = db_query(
            f"""
            SELECT bank_type, template_path, template_sha256, profile_version,
                   target_sheet_xml, header_row, start_row, bank_name_field,
                   columns_json, note_template, is_active
            FROM public.batch_export_profiles
            WHERE bank_type = $1 AND is_active = TRUE{version_clause}
            LIMIT 1
            """,
            params,
        )
    except RuntimeError as exc:
        if "batch_export_profiles" not in str(exc).lower():
            raise
        return None
    return rows[0] if rows else None


def schema_from_profile(profile):
    relative_template = str(profile.get("template_path") or "").strip()
    if not relative_template:
        raise RuntimeError("Export profile template_path is required")
    template_file = os.path.realpath(os.path.join(REPO_ROOT, relative_template))
    repo_root = os.path.realpath(REPO_ROOT)
    if os.path.commonpath([repo_root, template_file]) != repo_root:
        raise RuntimeError("Export profile template_path escapes the repository")
    if not os.path.exists(template_file):
        raise FileNotFoundError(f"Profile template file not found: {relative_template}")
    with open(template_file, "rb") as f:
        actual_sha256 = hashlib.file_digest(f, "sha256").hexdigest()
    expected_sha256 = str(profile.get("template_sha256") or "").lower()
    if actual_sha256 != expected_sha256:
        raise RuntimeError(
            f"Template checksum mismatch for {profile.get('bank_type')}: "
            f"expected {expected_sha256}, actual {actual_sha256}"
        )
    raw_columns = profile.get("columns_json") or []
    try:
        columns = json.loads(raw_columns) if isinstance(raw_columns, str) else raw_columns
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"Invalid columns_json for {profile.get('bank_type')}") from exc
    if not isinstance(columns, list):
        raise RuntimeError(f"Invalid columns_json for {profile.get('bank_type')}: expected array")
    required_fields = {"index", "bank_number", "receiver_name", "mapped_bank_name", "amount", "note"}
    actual_fields = {str(col.get("field")) for col in columns if isinstance(col, dict)}
    if len(columns) != len(required_fields) or actual_fields != required_fields:
        raise RuntimeError(
            f"Invalid export profile fields for {profile.get('bank_type')}: "
            f"expected {sorted(required_fields)}, got {sorted(actual_fields)}"
        )
    return {
        "bank_type": str(profile["bank_type"]).upper(),
        "profile_version": int(profile["profile_version"]),
        "template_file": template_file,
        "template_sha256": actual_sha256,
        "target_sheet_xml": profile["target_sheet_xml"],
        "header_row": int(profile["header_row"]),
        "start_row": int(profile["start_row"]),
        "bank_name_field": profile["bank_name_field"],
        "row_spans": f"1:{len(columns)}",
        "columns": columns,
        "note_template": profile.get("note_template"),
    }


def resolve_schema(bank_type, custom_template=None, profile_version=None):
    bt = bank_type.upper()
    if not custom_template:
        profile = fetch_export_profile(bt, profile_version=profile_version)
        if profile:
            return schema_from_profile(profile)
        if profile_version is not None:
            raise RuntimeError(f"No active export profile version {profile_version} for {bt}")
    if bt in BUILTIN_SCHEMAS and not custom_template:
        return copy.deepcopy(BUILTIN_SCHEMAS[bt])
    tpl_path = custom_template or os.path.join(REPO_ROOT, "batches", "templates", f"{bt.lower()}.xlsx")
    inspected = inspect_xlsx(tpl_path)
    if not inspected.get("detected_schema"):
        raise RuntimeError(f"Could not auto-detect header row in {tpl_path}. Please check the sheet layout.")
    schema = inspected["detected_schema"]
    schema["bank_name_field"] = f"{bt.lower()}_name"
    schema["row_spans"] = f"1:{len(schema['columns'])}"
    return schema


def load_bank_lookup_from_markdown(bank_name_field):
    """Fallback parser for config/bank-mappings/banks.md when Turso bank_mappings is unavailable."""
    md_path = os.path.join(REPO_ROOT, "config", "bank-mappings", "banks.md")
    lookup = {}
    if not os.path.exists(md_path):
        return lookup
    col_idx = 3 if bank_name_field == "vib_name" else 2
    with open(md_path, "r", encoding="utf-8") as f:
        for line in f:
            if not line.startswith("| `"):
                continue
            parts = [p.strip().strip("`") for p in line.strip().strip("|").split("|")]
            if len(parts) < 4:
                continue
            code, short_name, mbb_name, vib_name = parts[0], parts[1], parts[2], parts[3]
            chosen = parts[col_idx]
            if not chosen or chosen == "—":
                chosen = mbb_name if mbb_name and mbb_name != "—" else short_name
            if not chosen or chosen == "—":
                continue
            for k in (code, short_name):
                if k and k != "—":
                    lookup[k.strip().upper()] = chosen
    return lookup


def fetch_bank_lookup_map(bank_name_field, export_bank_type=None):
    """Load bank_code/short_name/aliases -> target bank name from Live DB (Turso), falling back to banks.md."""
    lookup = {}
    try:
        if export_bank_type:
            rows = db_query(
                """
                SELECT bm.bank_code, bm.short_name, bm.mbb_name, bm.vib_name, bm.aliases,
                       bem.display_name AS export_display_name
                FROM public.bank_mappings bm
                LEFT JOIN public.batch_export_bank_mappings bem
                  ON bem.export_bank_type = $1 AND bem.bank_code = bm.bank_code
                ORDER BY bm.bank_code
                """,
                [export_bank_type.upper()],
            )
        else:
            rows = db_query("SELECT bank_code, short_name, mbb_name, vib_name, aliases, NULL AS export_display_name FROM public.bank_mappings")
        for r in rows:
            target_val = r.get("export_display_name") or r.get(bank_name_field) or r.get("mbb_name") or r.get("short_name")
            if not target_val:
                continue
            for key in [r.get("bank_code"), r.get("short_name")]:
                if key:
                    lookup[key.strip().upper()] = target_val
            aliases = r.get("aliases")
            if isinstance(aliases, str):
                try:
                    aliases = json.loads(aliases)
                except Exception:
                    aliases = []
            if isinstance(aliases, list):
                for a in aliases:
                    if a:
                        lookup[str(a).strip().upper()] = target_val
    except Exception as e:
        sys.stderr.write(f"[warn] Could not query bank_mappings from Turso ({e}); falling back to config/bank-mappings/banks.md.\n")
        lookup = load_bank_lookup_from_markdown(bank_name_field)
    if not lookup:
        lookup = load_bank_lookup_from_markdown(bank_name_field)
    return lookup


def fetch_autopay_items(cycle_month, source_bank=None):
    """Fetch pending card_autopay_items for YYYY-MM from Turso, optionally filtered by source bank name."""
    params = [cycle_month]
    bank_clause = ""
    if source_bank:
        params.append(f"%{source_bank.strip().lower()}%")
        bank_clause = " AND LOWER(COALESCE(sb.name, '')) LIKE $2"
    rows = db_query(
        f"""
        WITH latest_destination AS (
            SELECT bi.target_account_id, bi.cleared_account_id,
                   ROW_NUMBER() OVER (PARTITION BY bi.target_account_id ORDER BY bi.created_at DESC, bi.id DESC) AS rn
            FROM public.batch_items bi
            WHERE bi.target_account_id IS NOT NULL
        )
        SELECT i.id AS item_id, i.statement_amount AS amount,
               c.cluster_name, c.cycle_month,
               c.payment_due_day, c.due_date,
               card.name AS card_name, card.receiver_name AS card_receiver,
               COALESCE(dest.receiver_name, card.receiver_name) AS receiver_name,
               COALESCE(dest.account_number, dest.bank_number, card.bank_number, card.account_number, '') AS receiver_account_number,
               COALESCE(dest.bank_receive, card.bank_receive, bm.bank_code, '') AS receiver_bank_code,
               sb.name AS source_bank_name
        FROM public.card_autopay_items i
        JOIN public.card_autopay_cycles c ON c.id = i.cycle_id
        JOIN public.accounts card ON card.id = i.card_account_id
        LEFT JOIN latest_destination hist ON hist.target_account_id = card.id AND hist.rn = 1
        LEFT JOIN public.accounts dest ON dest.id = COALESCE(hist.cleared_account_id, card.id)
        LEFT JOIN public.bank_mappings bm ON
          (NULLIF(TRIM(COALESCE(dest.bank_receive, card.bank_receive, '')), '') IS NOT NULL
            AND (UPPER(bm.bank_code) = UPPER(COALESCE(dest.bank_receive, card.bank_receive, ''))
              OR LOWER(bm.short_name) = LOWER(COALESCE(dest.bank_receive, card.bank_receive, ''))
              OR LOWER(COALESCE(bm.aliases, '')) LIKE '%' || LOWER(COALESCE(dest.bank_receive, card.bank_receive, '')) || '%'))
          OR (NULLIF(TRIM(COALESCE(dest.bank_receive, card.bank_receive, '')), '') IS NULL
            AND NULLIF(TRIM(bm.short_name), '') IS NOT NULL
            AND (LOWER(card.name) = LOWER(bm.short_name)
              OR LOWER(card.name) LIKE LOWER(bm.short_name) || ' %'))
        LEFT JOIN public.accounts sb ON sb.id = c.source_bank_id
        WHERE c.cycle_month = $1
          AND i.statement_amount > 0
          AND i.status NOT IN ('paid', 'manual_paid', 'archived')
          AND (
            SELECT COALESCE(SUM(t.amount), 0)
            FROM public.transactions t
            WHERE t.account_id = i.card_account_id
              AND t.status = 'posted'
              AND t.type = 'income'
              AND substr(t.occurred_at, 1, 7) = c.cycle_month
          ) = 0
          {bank_clause}
        ORDER BY c.payment_due_day ASC, card.name ASC
        """,
        params,
    )
    items = []
    for r in rows:
        items.append({
            "item_id": r.get("item_id") or "",
            "receiver_name": r.get("receiver_name") or "",
            "bank_number": r.get("receiver_account_number") or "",
            "bank_code": r.get("receiver_bank_code") or "",
            "amount": int(round(float(r.get("amount") or 0))),
            "card_name": r.get("card_name") or "",
            "cycle_month": cycle_month,
            "payment_due_day": r.get("payment_due_day"),
            "due_date": r.get("due_date"),
            "note": "",
        })
    return items


def batch_fingerprint(items):
    payload = [
        [str(item.get("item_id") or ""), int(round(float(item.get("amount") or 0)))]
        for item in items
        if int(round(float(item.get("amount") or 0))) > 0
    ]
    encoded = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode()
    return hashlib.sha256(encoded).hexdigest()


def fetch_batch_items_from_neon(batch_id=None, bank_type=None):
    """Fetch batch items from Live DB (Turso) by batch_id or latest batch of bank_type."""
    if not batch_id:
        rows = db_query(
            "SELECT id, name, bank_type, month_year FROM public.batches WHERE UPPER(bank_type) = $1 ORDER BY created_at DESC LIMIT 1",
            [bank_type.upper()],
        )
        if not rows:
            raise RuntimeError(f"No batch found in Live DB (Turso) for bank_type={bank_type}")
        batch_id = rows[0]["id"]
        batch_meta = rows[0]
    else:
        rows = db_query(
            "SELECT id, name, bank_type, month_year FROM public.batches WHERE id = $1",
            [batch_id],
        )
        batch_meta = rows[0] if rows else {"id": batch_id, "name": batch_id, "bank_type": bank_type}

    items = db_query(
        """
        SELECT
            bi.id,
            bi.receiver_name,
            bi.bank_number,
            bi.bank_code,
            bi.amount,
            bi.note,
            a.name AS target_account_name,
            a.account_number AS account_default_number,
            a.receiver_name AS account_default_receiver
        FROM public.batch_items bi
        LEFT JOIN public.accounts a ON a.id = bi.target_account_id
        WHERE bi.batch_id = $1
          AND bi.amount > 0
          AND LOWER(COALESCE(bi.status, 'pending')) NOT IN ('paid', 'confirmed', 'completed', 'cancelled')
        ORDER BY bi.created_at ASC, bi.id ASC
        """,
        [batch_id],
    )
    return batch_meta, items


def generate_batch_xlsx(bank_type, items, output_path, custom_template=None, profile_version=None):
    """Clone template .xlsx, clear dummy rows >= start_row, and write batch items preserving styles."""
    schema = resolve_schema(bank_type, custom_template=custom_template, profile_version=profile_version)
    original_count = len(items)
    items = [item for item in items if int(round(float(item.get("amount") or 0))) > 0]
    if not items:
        raise RuntimeError("No positive-amount batch items to export; zero/missing amounts were omitted")
    incomplete = []
    for item in items:
        missing = [
            field for field in ("receiver_name", "bank_number", "bank_code")
            if not str(item.get(field) or item.get({"receiver_name": "account_default_receiver", "bank_number": "account_default_number"}.get(field, "")) or "").strip()
        ]
        if missing:
            incomplete.append({
                "item_id": item.get("item_id") or item.get("id"),
                "target_account_name": item.get("target_account_name") or item.get("card_name"),
                "missing": missing,
            })
    if incomplete:
        raise RuntimeError(f"Incomplete beneficiary metadata; update the account before export: {json.dumps(incomplete, ensure_ascii=False)}")
    tpl_path = schema["template_file"]
    if not os.path.exists(tpl_path):
        raise FileNotFoundError(f"Template file not found: {tpl_path}")

    bank_lookup = fetch_bank_lookup_map(
        schema.get("bank_name_field", "mbb_name"),
        export_bank_type=bank_type,
    )

    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)

    with zipfile.ZipFile(tpl_path, "r") as zin:
        # 1. Parse sharedStrings.xml so we can append new strings cleanly
        ss_xml_bytes = zin.read("xl/sharedStrings.xml")
        ss_root = ET.fromstring(ss_xml_bytes)
        ns = {"m": MAIN_NS}
        existing_strings = []
        string_to_idx = {}
        for idx, si in enumerate(ss_root.findall("m:si", ns)):
            text_val = "".join(t.text or "" for t in si.findall(".//m:t", ns))
            existing_strings.append(text_val)
            if text_val not in string_to_idx:
                string_to_idx[text_val] = idx

        def get_or_add_shared_string(val):
            s_val = str(val if val is not None else "")
            if s_val in string_to_idx:
                return string_to_idx[s_val]
            new_idx = len(existing_strings)
            existing_strings.append(s_val)
            string_to_idx[s_val] = new_idx
            si_el = ET.SubElement(ss_root, f"{{{MAIN_NS}}}si")
            t_el = ET.SubElement(si_el, f"{{{MAIN_NS}}}t")
            if s_val.startswith(" ") or s_val.endswith(" ") or "\n" in s_val:
                t_el.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
            t_el.text = s_val
            return new_idx

        # 2. Parse target worksheet XML (e.g., xl/worksheets/sheet1.xml)
        sheet_xml_path = schema["target_sheet_xml"]
        sheet_root = ET.fromstring(zin.read(sheet_xml_path))
        sheet_data = sheet_root.find("m:sheetData", ns)

        start_row = int(schema["start_row"])
        # Remove all existing rows >= start_row (clears dummy rows like rows 5..14 in vib.xlsx)
        for row_el in list(sheet_data.findall("m:row", ns)):
            r_num = int(row_el.attrib.get("r", "0"))
            if r_num >= start_row:
                sheet_data.remove(row_el)

        # 3. Append new data rows starting at start_row
        for idx, item in enumerate(items, start=1):
            r_num = start_row + idx - 1
            row_el = ET.SubElement(sheet_data, f"{{{MAIN_NS}}}row")
            row_el.set("r", str(r_num))
            if schema.get("row_spans"):
                row_el.set("spans", schema["row_spans"])
            row_el.set(f"{{{AC_NS}}}dyDescent", "0.25")

            # Resolve bank name from bank_code or mapped_bank_name
            raw_bank_code = str(item.get("bank_code") or item.get("bank_name") or "").strip().upper()
            mapped_bank = (
                item.get("mapped_bank_name")
                or bank_lookup.get(raw_bank_code)
            )
            if not mapped_bank:
                raise RuntimeError(
                    f"Missing bank mapping for {raw_bank_code or '(empty bank_code)'} in {bank_type.upper()} export profile"
                )

            row_values = {
                "index": idx,
                "receiver_name": item.get("receiver_name") or item.get("account_default_receiver") or "NGUYEN THANH NAM",
                "bank_number": str(item.get("bank_number") or item.get("account_default_number") or ""),
                "mapped_bank_name": mapped_bank,
                "amount": int(round(float(item.get("amount") or 0))),
                "note": item.get("note") or render_batch_note(schema, item),
            }

            for col_cfg in schema["columns"]:
                col_letter = col_cfg["col"]
                field_name = col_cfg["field"]
                field_type = col_cfg["type"]
                style_id = col_cfg.get("style")
                cell_ref = f"{col_letter}{r_num}"

                c_el = ET.SubElement(row_el, f"{{{MAIN_NS}}}c")
                c_el.set("r", cell_ref)
                if style_id is not None:
                    c_el.set("s", str(style_id))

                val = row_values.get(field_name, "")
                v_el = ET.SubElement(c_el, f"{{{MAIN_NS}}}v")
                if field_type == "number":
                    v_el.text = str(val)
                else:
                    c_el.set("t", "s")
                    ss_idx = get_or_add_shared_string(val)
                    v_el.text = str(ss_idx)

        # Update sharedStrings count attributes
        ss_root.set("count", str(len(existing_strings)))
        ss_root.set("uniqueCount", str(len(existing_strings)))

        # Update dimension ref if present
        dim_el = sheet_root.find("m:dimension", ns)
        if dim_el is not None and items:
            last_col = schema["columns"][-1]["col"]
            last_row = start_row + len(items) - 1
            dim_el.set("ref", f"A1:{last_col}{last_row}")

        # 4. Write new .xlsx zip preserving every other file untouched
        with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED) as zout:
            for item_info in zin.infolist():
                fname = item_info.filename
                if fname == "xl/sharedStrings.xml":
                    zout.writestr(item_info, ET.tostring(ss_root, encoding="utf-8", xml_declaration=True))
                elif fname == sheet_xml_path:
                    zout.writestr(item_info, ET.tostring(sheet_root, encoding="utf-8", xml_declaration=True))
                else:
                    zout.writestr(item_info, zin.read(fname))

    with open(tpl_path, "rb") as template_file:
        template_sha256 = hashlib.file_digest(template_file, "sha256").hexdigest()
    return {
        "status": "ok",
        "bank_type": bank_type.upper(),
        "template_used": tpl_path,
        "template_sha256": template_sha256,
        "profile_version": schema.get("profile_version"),
        "output_file": os.path.abspath(output_path),
        "rows_written": len(items),
        "total_amount": sum(int(round(float(i.get("amount") or 0))) for i in items),
        "zero_amount_items_skipped": original_count - len(items),
    }


def render_batch_note(schema, item):
    template = str(schema.get("note_template") or "").strip()
    values = {
        "bank_type": schema.get("bank_type") or "",
        "bank_label": str(schema.get("bank_type") or "").title(),
        "cycle_month": item.get("cycle_month") or "",
        "card_name": item.get("card_name") or item.get("target_account_name") or "Batch Transfer",
        "phase": batch_phase(item.get("payment_due_day")),
        "month_label": batch_month_label(item.get("cycle_month")),
    }
    if not template:
        return f"Batch {values['cycle_month']} {values['card_name']}".strip()
    try:
        return template.format(**values)
    except KeyError as exc:
        raise RuntimeError(f"Unsupported batch note template placeholder: {exc.args[0]}") from exc


def batch_phase(payment_due_day):
    try:
        due_day = int(payment_due_day)
    except (TypeError, ValueError):
        return ""
    if due_day <= 5:
        return "Before 5"
    if due_day >= 20:
        return "After 20"
    return f"Due {due_day}"


def batch_month_label(cycle_month):
    if not cycle_month:
        return ""
    return datetime.strptime(str(cycle_month), "%Y-%m").strftime("%b%Y")


def create_period_batch(period_slug, bank_type, items_override=None, save_db=True):
    """
    Create a period batch (e.g. '2026-11-after-20' for 'VIB'), save to Live DB (Turso) (batches + batch_items),
    export to batches/exports/<slug>_<BANK>.xlsx, and generate an Obsidian note in batches/<slug>-<bank>.md.
    """
    bt = bank_type.upper()
    m = re.match(r"^(\d{4}-\d{2})-(.+)$", period_slug.strip())
    if m:
        month_year = m.group(1)
        raw_phase = m.group(2).replace("-", " ").title()
    else:
        month_year = datetime.now().strftime("%Y-%m")
        raw_phase = period_slug.replace("-", " ").title()

    batch_name = f"Batch {bt} - {raw_phase} - {month_year}"

    # Resolve source bank account ID (MBB Bank or VIB)
    src_acct_rows = neon_query(
        "SELECT id, name FROM public.accounts WHERE is_active = true AND (LOWER(name) = LOWER($1) OR LOWER(name) LIKE LOWER($2)) ORDER BY name LIMIT 1",
        [bt, f"{bt}%"],
    )
    src_acct_id = src_acct_rows[0]["id"] if src_acct_rows else None

    if items_override:
        items = items_override
    else:
        # Determine due-day filter based on phase name
        phase_lower = raw_phase.lower()
        if "after 20" in phase_lower or "end" in phase_lower:
            due_cond = "v.payment_due_day >= 20"
        elif "before 5" in phase_lower:
            due_cond = "v.payment_due_day <= 10"
        elif "after 15" in phase_lower:
            due_cond = "v.payment_due_day BETWEEN 15 AND 22"
        elif "after 5" in phase_lower:
            due_cond = "v.payment_due_day BETWEEN 6 AND 19"
        else:
            due_cond = "v.payment_due_day IS NOT NULL"

        # Query matching cards + latest historical routing from batch_items + current utilized debt (SQLite/Turso compatible)
        rows = db_query(f"""
            WITH latest_hist AS (
                SELECT
                    bi.target_account_id,
                    bi.receiver_name,
                    bi.bank_number,
                    bi.bank_code,
                    bi.cleared_account_id,
                    ROW_NUMBER() OVER (PARTITION BY bi.target_account_id ORDER BY bi.created_at DESC, bi.id DESC) AS rn
                FROM public.batch_items bi
            )
            SELECT
                v.account_id AS target_account_id,
                v.account_name AS target_account_name,
                v.payment_due_day,
                MAX(0, CAST(ROUND(COALESCE(v.effective_credit_limit, 0) - COALESCE(v.available_balance, 0)) AS INTEGER)) AS current_debt,
                COALESCE(hist.receiver_name, a.receiver_name, 'NGUYEN THANH NAM') AS receiver_name,
                COALESCE(NULLIF(hist.bank_number, ''), a.account_number, '') AS bank_number,
                COALESCE(NULLIF(hist.bank_code, ''), 'VIB') AS bank_code,
                hist.cleared_account_id
            FROM public.v_account_available_balance v
            JOIN public.accounts a ON a.id = v.account_id
            LEFT JOIN latest_hist hist ON hist.target_account_id = v.account_id AND hist.rn = 1
            WHERE v.is_active = 1 AND v.type = 'credit_card' AND ({due_cond})
            ORDER BY v.payment_due_day ASC, v.account_name ASC
        """)
        items = []
        for r in rows:
            debt_amt = int(r.get("current_debt") or 0)
            if debt_amt <= 0:
                continue
            items.append({
                "target_account_id": r["target_account_id"],
                "target_account_name": r["target_account_name"],
                "receiver_name": r["receiver_name"],
                "bank_number": r["bank_number"],
                "bank_code": r["bank_code"],
                "amount": debt_amt,
                "note": f"{r['target_account_name']} {raw_phase} {month_year}",
                "cleared_account_id": r.get("cleared_account_id"),
            })

    batch_id = None
    if save_db:
        existing = db_query(
            "SELECT id FROM public.batches WHERE name = $1 LIMIT 1",
            [batch_name],
        )
        if existing:
            batch_id = existing[0]["id"]
            db_query("DELETE FROM public.batch_items WHERE batch_id = $1 AND status = 'pending'", [batch_id])
        else:
            batch_id = str(uuid.uuid4())
            db_query(
                """
                INSERT INTO public.batches (id, name, bank_type, status, source_account_id, month_year, phase_name)
                VALUES ($1, $2, $3, 'draft', $4, $5, $6)
                """,
                [batch_id, batch_name, bt, src_acct_id, month_year, raw_phase],
            )

        for it in items:
            db_query(
                """
                INSERT INTO public.batch_items (
                    id, batch_id, receiver_name, bank_number, bank_code, amount, note,
                    status, target_account_id, cleared_account_id
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9)
                """,
                [
                    str(uuid.uuid4()),
                    batch_id,
                    it.get("receiver_name") or "NGUYEN THANH NAM",
                    it.get("bank_number") or "",
                    it.get("bank_code") or bt,
                    it.get("amount") or 0,
                    it.get("note") or "",
                    it.get("target_account_id"),
                    it.get("cleared_account_id"),
                ],
            )

    safe_slug = re.sub(r"[^a-z0-9-]+", "-", f"{period_slug.lower()}-{bt.lower()}").strip("-")
    xlsx_out = os.path.join(REPO_ROOT, "batches", "exports", f"{safe_slug}.xlsx")
    xlsx_res = generate_batch_xlsx(bt, items, xlsx_out)

    # Also write Obsidian Markdown summary page in batches/<safe_slug>.md
    md_out = os.path.join(REPO_ROOT, "batches", f"{safe_slug}.md")
    total_amt = xlsx_res["total_amount"]
    fmt_vnd = lambda v: f"{int(round(float(v or 0))):,}".replace(",", ".") + " đ"
    md_lines = [
        "---",
        f'batch_id: "{batch_id or ""}"',
        f'batch_name: "{batch_name}"',
        f'bank_type: "{bt}"',
        f'month_year: "{month_year}"',
        f'phase_name: "{raw_phase}"',
        f'xlsx_export: "batches/exports/{safe_slug}.xlsx"',
        "---",
        "",
        f"# 📦 {batch_name}",
        "",
        "> 🔗 **Điều hướng nhanh:** [[dashboards/00-Command-Center|🏠 Command Center]] • [[batches/_INDEX|📦 Danh Sách Batch]] • [[accounts/banks/_INDEX|🗺️ Cheat Sheet Bank]]",
        f"> - **File Excel đã xuất (Upload lên Internet Banking {bt}):** `batches/exports/{safe_slug}.xlsx`",
        f"> - **Tổng số lệnh:** `{len(items)}` lệnh • **Tổng tiền:** **`{fmt_vnd(total_amt)}`**",
        "",
        "## Danh Sách Lệnh Chuyển Khoản Trong Batch",
        "| STT | Thẻ Đích | Người Nhận | Số TK Nhận | Mã Bank | Số Tiền | Nội Dung Chuyển Khoản |",
        "| ---: | :--- | :--- | :--- | :--- | ---: | :--- |",
    ]
    for i, it in enumerate(items, start=1):
        md_lines.append(
            f"| {i} | **{it.get('target_account_name') or '—'}** | `{it.get('receiver_name')}` | `{it.get('bank_number')}` | `{it.get('bank_code')}` | **{fmt_vnd(it.get('amount'))}** | {it.get('note')} |"
        )
    with open(md_out, "w", encoding="utf-8") as f:
        f.write("\n".join(md_lines) + "\n")

    return {
        "status": "ok",
        "batch_id": batch_id,
        "batch_name": batch_name,
        "xlsx_file": xlsx_out,
        "markdown_note": md_out,
        "items_count": len(items),
        "total_amount": total_amt,
        "items": items,
    }


def main():
    parser = argparse.ArgumentParser(description="Universal Batch Excel Inspector & Generator")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_inspect = sub.add_parser("inspect", help="Inspect any .xlsx template and auto-detect its schema")
    p_inspect.add_argument("xlsx_path", help="Path to the .xlsx template file")

    p_gen = sub.add_parser("generate", help="Generate a populated batch .xlsx from template")
    p_gen.add_argument("--bank", required=True, help="Bank type (MBB, VIB, or new bank code)")
    p_gen.add_argument("--template", help="Optional custom template .xlsx path")
    p_gen.add_argument("--batch-id", help="Load batch_items from Live DB (Turso) by batch UUID")
    p_gen.add_argument("--latest-batch", action="store_true", help="Load latest batch for --bank from Live DB (Turso)")
    p_gen.add_argument("--from-autopay-month", help="Pre-fill Excel batch directly from card_autopay_cycles/items for YYYY-MM")
    p_gen.add_argument("--source-bank", default=None, help="Optional source bank name filter when using --from-autopay-month (e.g. MBB, VIB)")
    p_gen.add_argument("--profile-version", type=int, help="Require a specific active export profile version from Turso")
    p_gen.add_argument("--expected-fingerprint", help="Fail if live positive item IDs/amounts changed since dispatch")
    p_gen.add_argument("--items-json", help="JSON string or path to .json file of batch items")
    p_gen.add_argument("--output", help="Output .xlsx path (default: batches/exports/<BANK>_<TIMESTAMP>.xlsx)")

    p_period = sub.add_parser("create-period", help="Create a period batch (e.g. 2026-11-after-20) in Live DB (Turso) + export .xlsx + create Obsidian .md")
    p_period.add_argument("--period", required=True, help="Period slug, e.g. 2026-11-after-20 or 2026-11-before-5")
    p_period.add_argument("--bank", required=True, help="Source bank template (VIB or MBB)")
    p_period.add_argument("--items-json", default=None, help="Optional JSON override of items")
    p_period.add_argument("--no-db", action="store_true", help="Generate Excel & MD only without inserting into Live DB (Turso)")

    p_validate = sub.add_parser("validate-profiles", help="Validate all active bank export profiles against local templates")
    p_validate.add_argument("--bank", help="Validate one bank profile only")

    args = parser.parse_args()

    if args.cmd == "inspect":
        res = inspect_xlsx(args.xlsx_path)
        print(json.dumps(res, ensure_ascii=False, indent=2))
    elif args.cmd == "validate-profiles":
        rows = db_query(
            """
            SELECT bank_type, template_path, template_sha256, profile_version,
                   target_sheet_xml, header_row, start_row, bank_name_field,
                   columns_json, note_template, is_active
            FROM public.batch_export_profiles
            WHERE is_active = TRUE
            ORDER BY bank_type
            """
        )
        if args.bank:
            rows = [row for row in rows if str(row.get("bank_type")).upper() == args.bank.upper()]
        if not rows:
            raise RuntimeError("No active export profiles found")
        profiles = []
        for row in rows:
            schema = schema_from_profile(row)
            profiles.append({
                "bank_type": schema["bank_type"],
                "profile_version": schema["profile_version"],
                "template_file": schema["template_file"],
                "template_sha256": schema["template_sha256"],
                "columns": schema["columns"],
            })
        print(json.dumps({"status": "ok", "profiles": profiles}, ensure_ascii=False, indent=2))
    elif args.cmd == "create-period":
        override = None
        if args.items_json:
            override = json.load(open(args.items_json, "r", encoding="utf-8")) if os.path.exists(args.items_json) else json.loads(args.items_json)
        res = create_period_batch(args.period, args.bank, items_override=override, save_db=(not args.no_db))
        print(json.dumps(res, ensure_ascii=False, indent=2))
    elif args.cmd == "generate":
        if args.items_json:
            if os.path.exists(args.items_json):
                with open(args.items_json, "r", encoding="utf-8") as f:
                    items = json.load(f)
            else:
                items = json.loads(args.items_json)
        elif args.from_autopay_month:
            items = fetch_autopay_items(args.from_autopay_month, source_bank=args.source_bank)
            if not items:
                raise SystemExit(f"No pending card_autopay_items found for month {args.from_autopay_month}")
            actual_fingerprint = batch_fingerprint(items)
            if args.expected_fingerprint and actual_fingerprint != args.expected_fingerprint:
                raise SystemExit("Batch fingerprint changed between dispatch and export")
        elif args.batch_id or args.latest_batch:
            _, items = fetch_batch_items_from_neon(batch_id=args.batch_id, bank_type=args.bank)
        else:
            raise SystemExit("Must provide --items-json, --batch-id, --latest-batch, or --from-autopay-month")
        if args.expected_fingerprint and not args.from_autopay_month:
            raise SystemExit("--expected-fingerprint requires --from-autopay-month")

        out_path = args.output or os.path.join(
            REPO_ROOT,
            "batches",
            "exports",
            f"{args.bank.upper()}_Batch_{datetime.now().strftime('%Y%m%d_%H%M%S')}.xlsx",
        )
        result = generate_batch_xlsx(
            args.bank,
            items,
            out_path,
            custom_template=args.template,
            profile_version=args.profile_version,
        )
        print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
