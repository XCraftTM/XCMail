// Small CSV/TSV reader for the table builder: Excel/Sheets copies (tab), German Excel exports
// (semicolon), plain CSV (comma) and pipe-separated text. Quoted fields may contain the
// delimiter, doubled quotes ("") and line breaks (RFC 4180).

const CANDIDATES = ["\t", ";", ",", "|"] as const;

/** Picks the delimiter that splits the first lines into the most consistent column count. */
export function detectDelimiter(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(0, 10);
  let best = ",";
  let bestScore = -1;
  for (const d of CANDIDATES) {
    const counts = lines.map((l) => countOutsideQuotes(l, d));
    if (counts.length === 0 || counts[0] === 0) continue;
    const consistent = counts.filter((c) => c === counts[0]).length;
    const score = consistent * 100 + counts[0];
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

function countOutsideQuotes(line: string, delimiter: string): number {
  let n = 0;
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === delimiter && !quoted) n++;
  }
  return n;
}

/** Parses delimited text into rows of equal length (short rows are padded). */
export function parseDelimited(text: string, delimiter = detectDelimiter(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/\r\n?/g, "\n");

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.trim() === "") {
      quoted = true;
      field = "";
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n") {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }

  // Pipe tables written by hand often start/end each line with "|".
  const cleaned =
    delimiter === "|"
      ? rows.map((r) => (r.length > 1 && r[0] === "" && r[r.length - 1] === "" ? r.slice(1, -1) : r))
      : rows;
  // Drop empty lines and Markdown separator rows like |---|:---:| or |-|-|.
  const meaningful = cleaned.filter(
    (r) => r.some((c) => c !== "") && !(delimiter === "|" && r.every((c) => /^:?-{1,}:?$/.test(c)))
  );
  const width = Math.max(0, ...meaningful.map((r) => r.length));
  return meaningful.map((r) => [...r, ...Array(width - r.length).fill("")]);
}

/** True if a text selection looks like a table (several lines with a common delimiter). */
export function looksTabular(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return false;
  const d = detectDelimiter(text);
  const counts = lines.map((l) => countOutsideQuotes(l, d));
  if (counts[0] <= 0 || !counts.every((c) => c === counts[0])) return false;
  // Two lines of normal prose often contain a single comma each ("Hallo Max, ...\nGrüße, Anna").
  if (d === "," && lines.length === 2 && counts[0] < 2) return false;
  return true;
}
