"""usage: lookup.py <BN or name-regex>"""
import csv,re,sys
csv.field_size_limit(10**9)
q=sys.argv[1]
for fn in ["corporations-active-cbca-en.csv","corporations-inactive-or-dissolved-cbca-en.csv"]:
    for r in csv.DictReader(open("research-cache/corporations-canada/2026-10-16/"+fn,encoding="utf-8-sig",newline="")):
        names=r["Corporate name - form 1"]+" "+r["Corporate name - form 2"]
        if r["Business number (BN)"]==q if q.isdigit() else re.search(q,names,re.I):
            print(fn[:20],r["Corporation number"],r["Business number (BN)"],r["Corporate name - form 1"],"|",r["Corporate name - form 2"],r["Status"],r["Status Detail"],r["Anniversary date"],r["City/town"],r["Province/territory"],r["Postal code"])
