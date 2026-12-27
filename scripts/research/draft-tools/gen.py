import json,sys,subprocess,re,os
REPO=os.environ.get("CANDEF_REPO",os.getcwd()).replace("\\","/")
AUTHOR=json.dumps(os.environ.get("CANDEF_AUTHOR","agent:claude-code/claude-sonnet-5-5"),ensure_ascii=False)
DATE=os.environ.get("CANDEF_DATE","2026-10-21")
CONTRACTS="src_54baa50305c0"; GRANTS="src_06a51c1749c5"
spec=json.load(open(sys.argv[1],encoding="utf8"))
path=f"{REPO}/research/orgs/{spec['slug']}.yaml"
org_id=re.search(r"id: (org_\w+)",open(path,encoding="utf8").read()).group(1)
def q(s): return json.dumps(s,ensure_ascii=False)
out=[
    "# Created by candef new. Everything here stays proposed until the owner reviews it.\n"+f"# {spec.get('card','')} Drafted {DATE}. {spec.get('note','')}".rstrip(),
    f"org:\n  id: {org_id}\n  kind: company\n  slug: {spec['slug']}\n  name: {q(spec['name'])}\ndefaults:\n  createdBy: {AUTHOR}\nfacts:",
]
def fact(pred,value,srcs,extra=""):
    cited="".join(f"        {q(x)},\n" for x in srcs)
    out.append(f"  - predicate: {pred}\n{extra}    value: {value}\n    src: [\n{cited}      ]")
corp=str(spec.get("corp") or "")  # corporation number digits, in the federal dataset
def registry(columns): return [f"src_172c3a6916b7@cap_01M5EKFAF4XWY3GFXKCD957YPK#corporation_number={corp} ({columns})"] if corp else []
def registry_id(system,value,srcs): fact("registry_id",f"{{ system: {system}, value: {q(value)} }}",srcs)
fact("legal_name",q(spec["legal"]),registry("Corporate name - form 1")+spec.get("legal_src",[]))
for r in spec.get("extra_regs",[]): registry_id(r["system"],r["value"],r["srcs"])
if corp: registry_id("corporations-canada",corp[:-1]+"-"+corp[-1],registry("Corporation number"))
if spec.get("bn"): registry_id("cra-bn",spec["bn"],registry("Business number (BN)")+spec.get("bn_src",[]))
h=spec["hq"]
postal=f", postalCode: {h['postal']}" if h.get("postal") else ""
fact("hq_location",f"{{ city: {q(h['city'])}, region: null, province: {h['prov']}, country: CA{postal} }}",
     (registry("City/town, Province/territory, Postal code") if h.get("registry",True) else [])+h.get("src",[]),
     extra=f"    # {h['comment']}\n" if h.get("comment") else "")
interpretation="    epistemic: analyst_interpretation\n"
if spec.get("class"): fact("classified_as",q(spec["class"]),spec["class_src"],extra="    primary: true\n"+interpretation)
e=spec["elig"]
evidence=[f"{CONTRACTS}#reference_number={r}"+(f";procurement_id={p}" if p else "")+" (vendor_name, vendor_postal_code, contract_value, owner_org)" for r,p in e.get("contracts",[])]
evidence+=[f"{GRANTS}#ref_number={r};amendment_number={a} (recipient_legal_name, agreement_title_en, agreement_value)" for r,a in e.get("grants",[])]
fact("eligibility",f'''
      decision: {e.get("decision","included")}
      rationale: {q(e["rationale"])}
      segments: [{spec.get("class") or ""}]
      exclusion_check: {{ weapons_primary: {str(e.get("weapons",False)).lower()}, notes: {q(e.get("wnotes",""))} }}
      entity_boundary: {q(e["boundary"])}
      reassess_by: "2027-04"''',evidence+e.get("src",[]),extra=interpretation)
for m in spec.get("more",[]): fact(m["pred"],m["value"],m["srcs"],extra=m.get("extra",""))
out+=spec.get("facts",[])
out.append((spec.get("rounds_yaml") or "rounds: []")+"\nagreements: []\nacquisitions: []\nresearch:")
for t in spec["ledger"]:
    out.append(f"  - {{ topic: {t['topic']}, sourcesSearched: {q(t['searched'])}, outcome: {t['outcome']}, by: {AUTHOR}, at: \"{DATE}\", nextReview: \"2027-04\" }}")
open(path,"w",encoding="utf8").write("\n".join(out)+"\n")
subprocess.run(["npx","prettier","--write",path],cwd=REPO,shell=True,capture_output=True)
print("wrote",path)
