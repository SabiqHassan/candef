import { describe, expect, it } from "vitest";
import { parseCsvText, readCsv } from "./csv";

async function* chunks(text: string, size = 7) {
  const bytes = Buffer.from(text);
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}
async function collect(input: AsyncIterable<Record<string, string>>) {
  const rows = [];
  for await (const row of input) rows.push(row);
  return rows;
}
describe("streaming CSV", () => {
  it("handles BOM, CRLF, escaped quotes, UTF-8 and quoted newlines in 7-byte chunks", async () => {
    expect(
      await collect(
        readCsv(chunks('\uFEFFname,note\r\nFictional Alpha,"été\r\nsaid ""hello"""\r\n')),
      ),
    ).toEqual([{ name: "Fictional Alpha", note: 'été\r\nsaid "hello"' }]);
  });
  it("supports LF, empty fields and no final newline", async () => {
    expect(await parseCsvText("a,b\n,\nx,y")).toEqual([
      { a: "", b: "" },
      { a: "x", b: "y" },
    ]);
  });
  it("reports the physical starting line for an unterminated quote", async () => {
    await expect(parseCsvText('a,b\n1,2\n3,"unfinished\nfield')).rejects.toThrow(/line 3/i);
  });
  it("rejects mismatched counts with the physical row line", async () => {
    await expect(parseCsvText('a,b\n"one\ntwo",x\nwrong')).rejects.toThrow(/line 4/i);
  });
  it("validates headers even for a header-only file", async () => {
    const headers: string[][] = [];
    expect(await collect(readCsv(chunks("a,b\n"), (h) => headers.push(h)))).toEqual([]);
    expect(headers).toEqual([["a", "b"]]);
  });
  it("rejects stray quotes, text after closing quotes and duplicate headers", async () => {
    for (const text of ['a\nab"c', 'a\n"abc"x', "a,a\nx,y"]) {
      await expect(parseCsvText(text)).rejects.toThrow(/line/i);
    }
  });
  it("names the exact problem and the physical line the record starts on", async () => {
    for (const [text, message] of [
      ['a,b\r\n1,2\r\n3,x"y\r\n', "CSV line 3: quote inside an unquoted field"],
      ['a,b\r1,"2\r\n\n3"\r3,"x"y', "CSV line 5: unexpected character after closing quote"],
      ['a\n"b""', "CSV line 2: unterminated quote"],
      ["a,b\n\n", "CSV line 2: expected 2 fields, got 1"],
      ["a,b\n1,2,3", "CSV line 2: expected 2 fields, got 3"],
      ["a,,b\n", "CSV line 1: empty or duplicate header"],
      ["\n", "CSV line 1: empty or duplicate header"],
    ] as const)
      for (const size of [1, 3, 100])
        await expect(collect(readCsv(chunks(text, size))), text).rejects.toThrow(message);
    expect(await parseCsvText("")).toEqual([]);
    expect(await parseCsvText("\uFEFF")).toEqual([]);
    expect(await parseCsvText('a\n\n""\n')).toEqual([{ a: "" }, { a: "" }]);
  });
  it("yields before asking for the rest of the input", async () => {
    let continued = false;
    async function* source() {
      yield "a\nfirst\n";
      continued = true;
      yield "second\n";
    }
    const reader = readCsv(source());
    expect((await reader.next()).value).toEqual({ a: "first" });
    expect(continued).toBe(false);
    await reader.return(undefined);
  });
  it("stops at a stray quote instead of reading on", async () => {
    for (const [text, message] of [
      ['a,b\n1,2\n3,x"y', "CSV line 3: quote inside an unquoted field"],
      ['\uFEFF"a","b"\r\n"1","2"\r\n"3"x"y', "CSV line 3: unexpected character after closing"],
      ['a,b"', "CSV line 1: quote inside an unquoted field"],
    ] as const) {
      let continued = false;
      async function* source() {
        yield text;
        continued = true;
        yield '\n4,"a, b"\n';
      }
      await expect(collect(readCsv(source())), text).rejects.toThrow(message);
      expect(continued, text).toBe(false);
    }
  });
  it("is independent of chunk sizes, including split escaped quotes and CRLF", async () => {
    const input =
      '\uFEFFname,note\r\n"Fictional été","one ""two""\r\nthree"\r\nFictional Beta,last';
    const expected = await parseCsvText(input);
    for (let size = 1; size <= Buffer.byteLength(input); size++) {
      expect(await collect(readCsv(chunks(input, size)))).toEqual(expected);
    }
  });
});
