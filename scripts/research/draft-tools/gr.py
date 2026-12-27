"""usage: gr.py g <regex> (grant rows) or gr.py c <regex> (contract rows)"""
import csv,sys,subprocess,io
csv.field_size_limit(10**9)
D="research-cache/gov-data/2026-10-13/"

def rows(file,pattern):
    """Rows of a dataset file that match a regex (grep first: the files are large)."""
    header=open(D+file,encoding="utf-8-sig").readline().strip().split(",")
    out=subprocess.run(["grep","-i","-E",pattern,D+file],capture_output=True,text=True,encoding="utf8",errors="replace").stdout
    return [dict(zip(header,r)) for r in csv.reader(io.StringIO(out))]

if __name__=="__main__":
    if sys.argv[1]=="c":
        for d in rows("contracts.csv",sys.argv[2]):
            print("C",d["reference_number"],d["procurement_id"],d["vendor_name"][:45],d["vendor_postal_code"],d["contract_date"],d["contract_value"],d["owner_org"],"|",d["description_en"][:50])
    else:
        for d in rows("grants.csv",sys.argv[2]):
            print("G",d["ref_number"],d["amendment_number"],d["owner_org"],d["recipient_legal_name"][:35],d["recipient_postal_code"][:3],d.get("recipient_city","")[:14],d.get("recipient_province","")[:3],d["agreement_value"],d["agreement_start_date"],d["prog_name_en"][:45],"|",d["agreement_title_en"][:70])
