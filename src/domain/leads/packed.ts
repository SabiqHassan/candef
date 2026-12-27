/**
 * How the leads travel to the site. `leads.json` holds what the page opens with: the best leads of
 * an empty search, complete and in order, and the name of a second file with all the others. That name contains
 * a hash of the content, so a page never mixes two releases.
 *
 * Both files hold tables stored by column, and a column that repeats itself holds each value once:
 * a quarter of the size of a list of objects, and far less text to read before the first search.
 */
import type { LeadsFile, SiteLead, SiteLine } from "./siteData";

/** How many leads the page lists at most, and how many `leads.json` holds. */
export const PAGE_LEADS = 100;

type Column<V> = V[] | { values: V[]; index: number[] };
type Table<Row> = { [K in keyof Row]?: Column<Row[K]> };

/**
 * The leads (`lines` is how many rows belong to each) and their rows, in the same order. A list,
 * because pages of the earlier version tell a newer file from a damaged one by that.
 */
export type PackedLeads = [
  leads: Table<Omit<SiteLead, "lines"> & { lines: number }>,
  lines: Table<SiteLine>,
];

export interface LeadsStart extends Omit<LeadsFile, "leads"> {
  leads: PackedLeads;
  /** The file in the same folder with the other leads (PackedLeads); null when there are none. */
  rest: string | null;
}

function packColumn<V>(column: V[]): Column<V> {
  const places = new Map<string, number>();
  const values: V[] = [];
  const index = column.map((value) => {
    const id = JSON.stringify(value);
    let place = places.get(id);
    if (place === undefined) {
      place = values.push(value) - 1;
      places.set(id, place);
    }
    return place;
  });
  return values.length < column.length / 2 ? { values, index } : column;
}

const packTable = <Row extends object>(rows: Row[]): Table<Row> =>
  Object.fromEntries(
    Object.keys(rows[0] ?? {}).map((key) => [
      key,
      packColumn(rows.map((row) => row[key as keyof Row])),
    ]),
  ) as Table<Row>;

function unpackTable<Row extends object>(table: Table<Row>): Row[] {
  const rows: Row[] = [];
  for (const key in table) {
    const column = table[key]!;
    const values = Array.isArray(column) ? column : column.index.map((i) => column.values[i]!);
    values.forEach((value, i) => ((rows[i] ??= {} as Row)[key] = value));
  }
  return rows;
}

export const packLeads = (leads: SiteLead[]): PackedLeads => [
  packTable(leads.map((lead) => ({ ...lead, lines: lead.lines.length }))),
  packTable(leads.flatMap((lead) => lead.lines)),
];

/**
 * Lets the page answer a tap or a key before the next piece of work. By a message, not a timer: a
 * busy phone can run a timer hundreds of milliseconds late.
 */
export const pause = () =>
  new Promise<void>((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      done();
    };
    port2.postMessage(null);
  });

export async function unpackLeads([leads, rows]: PackedLeads): Promise<SiteLead[]> {
  await pause();
  const lines = unpackTable(rows);
  await pause();
  let at = 0;
  return unpackTable(leads).map((lead) => ({
    ...lead,
    lines: lines.slice(at, (at += lead.lines)),
  }));
}
