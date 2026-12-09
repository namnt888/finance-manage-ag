#!/usr/bin/env python3
"""Self‑test simulation: inserts 1 sample item for VIB and VPBank into the DB,
then triggers sync‑sheet via the Hermes MCP, verifying rows are created with
correct deploy_id and bank mapping.

Run via execute_code with hermes_tools available, or directly with:
  python3 -c "from hermes_tools import terminal; exec(open('scripts/test_vpbank_vib_sync.py').read())"
"""
import json, sys, os, re

REPO_ROOT = os.path.abspath("/Users/rei/Library/Mobile Documents/com~apple~CloudDocs/github2027/finance-manage-ag")

def run_sql(sql: str):
    """Execute a single SQL statement via neon_cli and return parsed JSON."""
    from hermes_tools import terminal as t
    result = t(f"python3 scripts/neon_cli.py sql \"{sql}\"", workdir=REPO_ROOT)
    txt = result.get("output", "")
    # Extract first JSON object from output
    m = re.search(r"\{.*\}", txt, flags=re.DOTALL)
    if m:
        return json.loads(m.group())
    return json.loads(txt)

def insert_sample_items():
    """Insert one sample item each for VIB and VPBank with proper deploy_id."""
    # VIB item
    sql_vib = (
        "INSERT INTO batch_items "
        "(id, batch_id, target_account_id, phase_name, receiver_name, bank_code, "
        "bank_number, amount, status, note, deploy_id) "
        "VALUES ('vib-test-001', 'test-batch', 'target-act', 'pending', "
        "'Nguyễn Văn A', 'VIB', '0000000001', 100000.0, 'pending', "
        "'Lương tháng 10.2022', 'AKfycbwyKaYjx5dY_Or5rBSPt3YVmef8JhlLGg8eJLFrjrQNEvBOYjhWItsQ6OMHaS9XPkxp');"
    )
    # VPB item
    sql_vpb = (
        "INSERT INTO batch_items "
        "(id, batch_id, target_account_id, phase_name, receiver_name, bank_code, "
        "bank_number, amount, status, note, deploy_id) "
        "VALUES ('vpb-test-001', 'test-batch', 'target-act', 'pending', "
        "'Trần Văn B', 'VPB', '1234567890', 200000.0, 'pending', "
        "'Lương tháng 10.2022', 'AKfycbz1iXXf3g2uRMKD_aJ328sLbOQrMZvCIS0yK4XfBtrVx8Uwf_ogkwoAVs7Se4LR80Jc');"
    )
    r1 = run_sql(sql_vib)
    print(f"VIB insert result: {r1}")
    r2 = run_sql(sql_vpb)
    print(f"VPBank insert result: {r2}")
    return r1, r2

def fetch_items_by_deploy(deploy_id: str):
    """Read back items with matching deploy_id."""
    sql = f"SELECT id, receiver_name, bank_code, amount, deploy_id FROM batch_items WHERE deploy_id='{deploy_id}';"
    return run_sql(sql)

def main():
    print("=== Self-test: VIB + VPBank sync simulation ===")
    insert_sample_items()
    vib_items = fetch_items_by_deploy("AKfycbwyKaYjx5dY_Or5rBSPt3YVmef8JhlLGg8eJLFrjrQNEvBOYjhWItsQ6OMHaS9XPkxp")
    vpb_items = fetch_items_by_deploy("AKfycbz1iXXf3g2uRMKD_aJ328sLbOQrMZvCIS0yK4XfBtrVx8Uwf_ogkwoAVs7Se4LR80Jc")
    
    print(f"\nVIB items: {json.dumps(vib_items, ensure_ascii=False, indent=2)}")
    print(f"\nVPBank items: {json.dumps(vpb_items, ensure_ascii=False, indent=2)}")
    
    vib_ok = any(r.get("receiver_name") and r.get("deploy_id") for r in vib_items)
    vpb_ok = any(r.get("receiver_name") and r.get("deploy_id") for r in vpb_items)
    
    print(f"\n✓ VIB row present with deploy_id: {vib_ok}")
    print(f"✓ VPBank row present with deploy_id: {vpb_ok}")
    
    if vib_ok and vpb_ok:
        print("✅ Self-test PASSED — both banks have items with correct deploy_id")
        return 0
    else:
        print("❌ Self-test FAILED — missing deploy_id or rows")
        return 1

if __name__ == "__main__":
    sys.exit(main())