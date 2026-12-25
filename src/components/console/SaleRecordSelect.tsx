"use client";
import { useEffect, useId, useRef, useState } from "react";
import { inputCls } from "./form-classes";

type Opt = { id: number; name: string; phone?: string | null };

/** Looks like the existing sale-form select, and searches when the book is too large to list in full. */
export default function SaleRecordSelect({ id, name, kind, options, defaultValue, emptyLabel }: {
  id: string; name: string; kind: "lead" | "prospect"; options: Opt[]; defaultValue?: number | null; emptyLabel: string;
}) {
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [value, setValue] = useState(defaultValue ? String(defaultValue) : "");
  const [rows, setRows] = useState(options);
  const selected = rows.find((r) => String(r.id) === value) ?? options.find((r) => String(r.id) === value);
  const label = selected ? `${selected.name}${selected.phone ? ` · ${selected.phone}` : ""}` : emptyLabel;

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  useEffect(() => {
    const term = q.trim();
    if (!term) { setRows(options); return; }
    const t = setTimeout(() => {
      fetch(`/api/records/options?kind=${kind}&q=${encodeURIComponent(term)}`)
        .then((r) => r.json())
        .then((j: { rows?: Opt[] }) => { if (j.rows) setRows(j.rows); })
        .catch(() => undefined);
    }, 200);
    return () => clearTimeout(t);
  }, [q, kind, options]);

  return (
    <div ref={box} className="relative">
      <input type="hidden" name={name} value={value} />
      <button type="button" id={id} aria-haspopup="listbox" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((v) => !v)} className={`${inputCls} text-left`}>
        {label}
      </button>
      {open && (
        <div className="absolute z-20 mt-1 w-full rounded-brand border border-line bg-white shadow-sm">
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or phone" aria-label={`Search ${kind}s`} className={`${inputCls} rounded-none border-0 border-b`} />
          <ul id={listId} role="listbox" className="max-h-56 overflow-y-auto py-1">
            <li>
              <button type="button" role="option" aria-selected={!value} onClick={() => { setValue(""); setOpen(false); setQ(""); }} className="block w-full px-3 py-2 text-left text-sm hover:bg-bg">{emptyLabel}</button>
            </li>
            {rows.map((r) => (
              <li key={r.id}>
                <button type="button" role="option" aria-selected={String(r.id) === value} onClick={() => { setValue(String(r.id)); setOpen(false); setQ(""); }} className={`block w-full px-3 py-2 text-left text-sm hover:bg-bg ${String(r.id) === value ? "bg-accent/5" : ""}`}>
                  {r.name}{r.phone ? ` · ${r.phone}` : ""}
                </button>
              </li>
            ))}
            {rows.length === 0 && <li className="px-3 py-2 text-sm text-muted">No matches.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
