import { createReadStream } from "node:fs";

const QUOTE = 0x22;
const LF = 0x0a;
const CR = 0x0d;
const BOM_END = 0xbf;
/** What may stand before a quote that opens a field, or continues one after an escaped quote. */
const BEFORE_OPENING = [0x2c, QUOTE, LF, CR];
const FIELD = /(?:"([^"]*(?:""[^"]*)*)"|([^",]*))(,|$)/y;

/** The fields of one record, unquoted. */
function splitRecord(text: string): string[] {
  if (!text.includes('"')) return text.split(",");
  const fields: string[] = [];
  let end = false;
  for (let at = 0; !end; at = FIELD.lastIndex) {
    FIELD.lastIndex = at;
    const match = FIELD.exec(text);
    if (!match) {
      if (text[at] !== '"') throw new Error("quote inside an unquoted field");
      const closed = /^"[^"]*(?:""[^"]*)*"[^"]/.test(text.slice(at));
      throw new Error(closed ? "unexpected character after closing quote" : "unterminated quote");
    }
    fields.push(match[1]?.replaceAll('""', '"') ?? match[2]!);
    end = !match[3];
  }
  return fields;
}

/** Buffers only the current record; line numbers refer to physical input lines. */
export async function* readCsv(
  input: AsyncIterable<string | Buffer> | Iterable<string | Buffer>,
  onHeader?: (headers: string[]) => void,
  includeColumn: (header: string) => boolean = () => true,
): AsyncGenerator<Record<string, string>> {
  let headers: string[] | null = null;
  let columns: (readonly [header: string, index: number])[] = [];
  let pending: Buffer[] = [];
  let quoted = false;
  let previous = LF;
  let line = 1;
  let rowLine = 1;

  /** Ends the record being read; the first one is the header, which yields no row. */
  function finishRecord(atEnd = false): Record<string, string> | null {
    let text = Buffer.concat(pending).toString();
    pending = [];
    if (!headers) text = text.replace(/^\uFEFF/, "");
    if (atEnd && !text) return null;
    let values: string[];
    try {
      values = splitRecord(text);
      if (headers && values.length !== headers.length)
        throw new Error(`expected ${headers.length} fields, got ${values.length}`);
      if (!headers && (new Set(values).size !== values.length || values.includes("")))
        throw new Error("empty or duplicate header");
    } catch (error) {
      throw new Error(`CSV line ${rowLine}: ${(error as Error).message}`, { cause: error });
    }
    rowLine = line;
    if (headers) return Object.fromEntries(columns.map(([header, i]) => [header, values[i]!]));
    headers = values;
    onHeader?.(headers);
    columns = headers.map((h, i) => [h, i] as const).filter(([h]) => includeColumn(h));
    return null;
  }

  for await (const part of input) {
    const chunk = typeof part === "string" ? Buffer.from(part) : part;
    let start = 0;
    for (let i = 0; i < chunk.length; i++) {
      const byte = chunk[i]!;
      if (byte === QUOTE) {
        quoted = !quoted;
        const afterBom = !headers && previous === BOM_END;
        if (quoted && !BEFORE_OPENING.includes(previous) && !afterBom) {
          // A stray quote: finishing here reports it, before the rest of the file is buffered.
          pending.push(chunk.subarray(start, i + 1));
          finishRecord();
        }
      } else if (byte === LF && previous === CR) {
        // Second half of a line end that was already counted (and, outside quotes, ended a record).
        if (!quoted) start = i + 1;
      } else if (byte === LF || byte === CR) {
        line++;
        if (!quoted) {
          pending.push(chunk.subarray(start, i));
          start = i + 1;
          const row = finishRecord();
          if (row) yield row;
        }
      }
      previous = byte;
    }
    pending.push(chunk.subarray(start));
  }
  const row = finishRecord(true);
  if (row) yield row;
}

/** Reads only the named columns of a file. */
export const readColumns = (
  path: string,
  columns: readonly string[],
  onHeader?: (headers: string[]) => void,
) => readCsv(createReadStream(path), onHeader, (header) => columns.includes(header));

/** The same, with the header checked even when the file is empty. */
export async function* readCheckedColumns(
  path: string,
  columns: readonly string[],
  validateHeader: (headers: string[]) => void,
): AsyncGenerator<Record<string, string>> {
  let empty = true;
  yield* readColumns(path, columns, (headers) => {
    validateHeader(headers);
    empty = false;
  });
  if (empty) validateHeader([]);
}

export async function parseCsvText(text: string): Promise<Record<string, string>[]> {
  const rows: Record<string, string>[] = [];
  for await (const row of readCsv([text])) rows.push(row);
  return rows;
}
