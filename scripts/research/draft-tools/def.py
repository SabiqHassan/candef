"""usage: def.py <BN> "<vendor regex>" """
import sys
sys.dont_write_bytecode=True  # no __pycache__ in the repository
from gr import rows
bn,pattern=sys.argv[1:3]
contracts=[d for d in rows("contracts.csv",pattern) if d.get("owner_org")=="dnd-mdn"]
contracts.sort(key=lambda d:-float(d["contract_value"] or 0))
print("DND contracts:",len(contracts))
for d in contracts[:6]:
    print("  C",d["reference_number"],"|",d["procurement_id"],"|",d["vendor_name"][:40],d["vendor_postal_code"],d["contract_date"],d["contract_value"],"|",d["description_en"][:40])
grants=rows("grants.csv",bn)
for d in grants:
    program=d.get("prog_name_en","")
    if d.get("owner_org")=="dnd-mdn" or "Defence" in program or "IDEaS" in program:
        print("  G",d["ref_number"],"|",d["amendment_number"],"|",d.get("owner_org"),d["recipient_legal_name"][:34],d["recipient_postal_code"][:3],d["recipient_city"][:12],d["agreement_value"],d["agreement_start_date"],"|",d["prog_name_en"][:40],"|",d["agreement_title_en"][:60])
print("  all grants for BN:",len(grants),"legal names:",sorted({d["recipient_legal_name"] for d in grants})[:4])
