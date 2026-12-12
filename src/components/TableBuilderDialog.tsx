import { useRef, useState, type ReactElement } from "react";
import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  MessageBar,
  MessageBarBody,
  Text,
  Textarea,
  Tooltip,
} from "@fluentui/react-components";
import {
  Add16Regular,
  Delete16Regular,
  DocumentArrowUp20Regular,
  TableSimple20Regular,
  TextAlignCenter16Regular,
  TextAlignLeft16Regular,
  TextAlignRight16Regular,
} from "@fluentui/react-icons";
import { parseDelimited } from "../compose/csv";
import { type ColumnAlign, type TableData } from "../compose/snippets";
import { composeText } from "../i18n/messages/compose";

const MAX_COLS = 20;
const MAX_ROWS = 300;

interface Props {
  /** Prefill (e.g. a selected CSV block); otherwise a 3×3 table with header. */
  initial?: string[][];
  onInsert: (table: TableData) => void;
  onClose: () => void;
}

const blank = (rows: number, cols: number) => Array.from({ length: rows }, () => Array(cols).fill(""));

const ALIGN_ICON: Record<ColumnAlign, ReactElement> = {
  left: <TextAlignLeft16Regular />,
  center: <TextAlignCenter16Regular />,
  right: <TextAlignRight16Regular />,
};
const NEXT_ALIGN: Record<ColumnAlign, ColumnAlign> = { left: "center", center: "right", right: "left" };

/** Looks like a number column → right-aligned by default after an import. */
function guessAlign(rows: string[][], col: number, header: boolean): ColumnAlign {
  const values = rows.slice(header ? 1 : 0).map((r) => r[col]?.trim()).filter(Boolean);
  return values.length > 0 &&
    values.every((v) => /\d/.test(v!) && /^(?:€|\$|EUR)?\s*[-+]?[\d.,\s]+%?\s*(?:€|\$|EUR)?$/.test(v!))
    ? "right"
    : "left";
}

function clampTable(data: string[][] | undefined): string[][] {
  if (!data || data.length === 0) return blank(3, 3);
  return data.slice(0, MAX_ROWS).map((r) => r.slice(0, MAX_COLS));
}

export function TableBuilderDialog({ initial, onInsert, onClose }: Props) {
  const t = composeText.use();
  const ALIGN_LABEL: Record<ColumnAlign, string> = { left: t.alignLeft, center: t.alignCenter, right: t.alignRight };
  const [rows, setRows] = useState<string[][]>(() => clampTable(initial));
  const [header, setHeader] = useState(true);
  const [align, setAlign] = useState<ColumnAlign[]>(() => {
    const r = clampTable(initial);
    return Array.from({ length: r[0]?.length ?? 3 }, (_, i) => guessAlign(r, i, true));
  });
  const [csvOpen, setCsvOpen] = useState(false);
  const [csvText, setCsvText] = useState("");
  const [notice, setNotice] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const cols = rows[0]?.length ?? 0;

  const setCell = (r: number, c: number, value: string) =>
    setRows((prev) => prev.map((row, i) => (i === r ? row.map((v, j) => (j === c ? value : v)) : row)));

  const addRow = (at = rows.length) => {
    if (rows.length >= MAX_ROWS) return;
    setRows((prev) => [...prev.slice(0, at), Array(cols).fill(""), ...prev.slice(at)]);
  };
  const removeRow = (r: number) => rows.length > 1 && setRows((prev) => prev.filter((_, i) => i !== r));
  const addCol = () => {
    if (cols >= MAX_COLS) return;
    setRows((prev) => prev.map((row) => [...row, ""]));
    setAlign((prev) => [...prev, "left"]);
  };
  const removeCol = (c: number) => {
    if (cols <= 1) return;
    setRows((prev) => prev.map((row) => row.filter((_, j) => j !== c)));
    setAlign((prev) => prev.filter((_, j) => j !== c));
  };

  const importTable = (text: string) => {
    const parsed = parseDelimited(text);
    if (parsed.length === 0) {
      setNotice(composeText.get().noTableData);
      return;
    }
    const truncated = parsed.length > MAX_ROWS || parsed[0].length > MAX_COLS;
    const next = parsed.slice(0, MAX_ROWS).map((r) => r.slice(0, MAX_COLS));
    setRows(next);
    setAlign(Array.from({ length: next[0].length }, (_, i) => guessAlign(next, i, header)));
    setNotice(
      truncated
        ? composeText.get().importTruncated(MAX_ROWS, MAX_COLS)
        : composeText.get().imported(next.length, next[0].length)
    );
    setCsvOpen(false);
    setCsvText("");
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setNotice(composeText.get().csvTooLarge);
      return;
    }
    importTable(await file.text());
  };

  // Excel/Sheets copy pastes as tab-separated text: pasting into a cell with several
  // cells on the clipboard fills the grid from there.
  const onCellPaste = (e: React.ClipboardEvent, r: number, c: number) => {
    const text = e.clipboardData.getData("text/plain");
    if (!text.includes("\t") && !text.includes("\n")) return;
    e.preventDefault();
    const block = parseDelimited(text, text.includes("\t") ? "\t" : undefined);
    const truncated = r + block.length > MAX_ROWS || c + (block[0]?.length ?? 0) > MAX_COLS;
    if (truncated) setNotice(composeText.get().importTruncated(MAX_ROWS, MAX_COLS));
    setRows((prev) => {
      const needRows = Math.min(MAX_ROWS, Math.max(prev.length, r + block.length));
      const needCols = Math.min(MAX_COLS, Math.max(prev[0]?.length ?? 0, c + (block[0]?.length ?? 0)));
      const next = Array.from({ length: needRows }, (_, i) =>
        Array.from({ length: needCols }, (_, j) => prev[i]?.[j] ?? "")
      );
      block.forEach((row, i) =>
        row.forEach((v, j) => {
          if (r + i < needRows && c + j < needCols) next[r + i][c + j] = v;
        })
      );
      return next;
    });
    setAlign((prev) => {
      const needCols = Math.min(MAX_COLS, Math.max(prev.length, c + (block[0]?.length ?? 0)));
      return Array.from({ length: needCols }, (_, j) => prev[j] ?? "left");
    });
  };

  const isEmpty = rows.every((r) => r.every((v) => !v.trim()));

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 940, width: "92vw" }}>
        <DialogBody>
          <DialogTitle>{t.tableTitle}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
              <Button size="small" icon={<Add16Regular />} onClick={() => addRow()} disabled={rows.length >= MAX_ROWS}>
                {t.row}
              </Button>
              <Button size="small" icon={<Add16Regular />} onClick={addCol} disabled={cols >= MAX_COLS}>
                {t.column}
              </Button>
              <Checkbox label={t.headerRow} checked={header} onChange={(_, d) => setHeader(Boolean(d.checked))} />
              <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
                <Button size="small" icon={<TableSimple20Regular />} onClick={() => setCsvOpen((v) => !v)}>
                  {t.pasteCsv}
                </Button>
                <Button size="small" icon={<DocumentArrowUp20Regular />} onClick={() => fileRef.current?.click()}>
                  {t.openCsv}
                </Button>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
                  hidden
                  onChange={(e) => {
                    onFile(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </div>
            </div>

            {csvOpen && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <Textarea
                  value={csvText}
                  onChange={(_, d) => setCsvText(d.value)}
                  placeholder={t.csvPlaceholder}
                  resize="vertical"
                  textarea={{ style: { fontFamily: "Consolas, monospace", minHeight: 110 } }}
                />
                <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                  <Button size="small" onClick={() => setCsvOpen(false)}>
                    {t.cancel}
                  </Button>
                  <Button size="small" appearance="primary" disabled={!csvText.trim()} onClick={() => importTable(csvText)}>
                    {t.csvApply}
                  </Button>
                </div>
              </div>
            )}

            {notice && (
              <MessageBar intent="info">
                <MessageBarBody>{notice}</MessageBarBody>
              </MessageBar>
            )}

            <div className="table-builder-scroll">
              <table className="table-builder">
                <thead>
                  <tr>
                    <th />
                    {Array.from({ length: cols }, (_, c) => (
                      <th key={c}>
                        <div className="table-builder-colbar">
                          <Tooltip content={t.alignTooltip(ALIGN_LABEL[align[c] ?? "left"])} relationship="label">
                            <Button
                              size="small"
                              appearance="subtle"
                              icon={ALIGN_ICON[align[c] ?? "left"]}
                              onClick={() =>
                                setAlign((prev) => prev.map((a, j) => (j === c ? NEXT_ALIGN[a ?? "left"] : a)))
                              }
                            />
                          </Tooltip>
                          <Tooltip content={t.removeColumn} relationship="label">
                            <Button size="small" appearance="subtle" icon={<Delete16Regular />} disabled={cols <= 1} onClick={() => removeCol(c)} />
                          </Tooltip>
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, r) => (
                    <tr key={r} className={header && r === 0 ? "is-header" : undefined}>
                      <td className="table-builder-rowbar">
                        <Tooltip content={t.removeRow} relationship="label">
                          <Button size="small" appearance="subtle" icon={<Delete16Regular />} disabled={rows.length <= 1} onClick={() => removeRow(r)} />
                        </Tooltip>
                      </td>
                      {row.map((value, c) => (
                        <td key={c}>
                          <input
                            className="table-builder-cell"
                            value={value}
                            style={{ textAlign: align[c] ?? "left" }}
                            aria-label={t.cellAria(r + 1, c + 1)}
                            placeholder={header && r === 0 ? t.columnPlaceholder(c + 1) : ""}
                            onChange={(e) => setCell(r, c, e.target.value)}
                            onPaste={(e) => onCellPaste(e, r, c)}
                            onKeyDown={(e) => {
                              // Enter in the last row adds a row, like in a spreadsheet.
                              if (e.key === "Enter" && r === rows.length - 1) {
                                e.preventDefault();
                                addRow();
                              }
                            }}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Text size={200} style={{ opacity: 0.7 }}>
              {t.tableTip}
            </Text>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>{t.cancel}</Button>
            <Button appearance="primary" disabled={isEmpty} onClick={() => onInsert({ rows, header, align })}>
              {t.insert}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
