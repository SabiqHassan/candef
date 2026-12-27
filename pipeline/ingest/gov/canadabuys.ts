import { assertColumns, parseAmendment, parseCells, type Cells, type ParsedCells } from "./tbs";

const text = {
  contractNumber: "contractNumber-numeroContrat",
  referenceNumber: "referenceNumber-numeroReference",
  solicitationNumber: "solicitationNumber-numeroSollicitation",
  status: "contractStatus-statutContrat-eng",
  instrumentType: "instrumentType-typeInstrument-eng",
  amendmentType: "amendmentType-typeModification-eng",
  title: "title-titre-eng",
  supplierOperatingName: "supplierOperatingName-nomCommercialFournisseur-eng",
  supplierPostal: "supplierAddressPostalCode-fournisseurAdresseCodePostal",
  contractingEntityName: "contractingEntityName-nomEntitContractante-eng",
  endUserEntitiesName: "endUserEntitiesName-nomEntitesUtilisateurFinal-eng",
};
const dates = {
  amendmentDate: "amendmentDate-dateModification",
  contractAwardDate: "contractAwardDate-dateAttributionContrat",
  contractStartDate: "contractStartDate-contratDateDebut",
  contractEndDate: "contractEndDate-dateFinContrat",
};
const money = {
  contractAmount: "contractAmount-montantContrat",
  totalContractValue: "totalContractValue-valeurTotaleContrat",
};
/** Explicit allowlist: no contactInfo column is ever selected or accessed. */
export const columns = {
  ...text,
  ...dates,
  ...money,
  amendmentNumber: "amendmentNumber-numeroModification",
  currency: "contractCurrency-contratMonnaie",
  supplierLegalName: "supplierLegalName-nomLegalFournisseur-eng",
};
export function validateHeader(headers: string[]): void {
  const required = [
    columns.contractNumber,
    columns.amendmentNumber,
    columns.supplierLegalName,
    columns.totalContractValue,
    columns.contractingEntityName,
  ];
  assertColumns("canadabuys", required, headers);
}
const keys = <K extends string>(headers: Record<K, string>) => Object.keys(headers) as K[];
const spec = { text: keys(text), dates: keys(dates), money: keys(money) };
export type CanadaBuysRow = ParsedCells<typeof spec> & {
  supplierLegalName: string;
  amendmentNumber: number;
  currency: string;
  currencyDefaulted: boolean;
};
export function toCanadaBuysRow(record: Cells): CanadaBuysRow {
  const amendmentNumber = parseAmendment(record[columns.amendmentNumber], "amendmentNumber");
  const currency = (record[columns.currency] ?? "").trim().toUpperCase();
  return {
    ...parseCells(spec, record, (column) => columns[column as keyof typeof columns]),
    // Preserve the legal name exactly as stated for the prime party's reportedName.
    supplierLegalName: record[columns.supplierLegalName] ?? "",
    amendmentNumber,
    currency: currency || "CAD",
    currencyDefaulted: !currency,
  };
}
