import { Check, ChevronDown, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Modality, ReportTemplate } from "../../types/case";

interface TemplateSelectorProps {
  templates: ReportTemplate[];
  /** Modality of the open case; templates are filtered to it unless "all" is toggled. */
  modality: Modality;
  /** Optional marker for a template that is currently "selected"; the reporting toolbar inserts, so it passes none. */
  activeId?: string | null;
  disabled?: boolean;
  onSelect: (template: ReportTemplate) => void;
}

/** Searchable "Insert template" dropdown (combobox) – scales to dozens of templates. */
export function TemplateSelector({
  templates,
  modality,
  activeId = null,
  disabled = false,
  onSelect,
}: TemplateSelectorProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [highlight, setHighlight] = useState(0);

  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<(HTMLLIElement | null)[]>([]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return templates
      .filter((t) => (showAll || t.modality === modality) && t.title.toLowerCase().includes(q))
      .sort((a, b) => {
        // With "all modalities" on, keep the current modality on top.
        const am = a.modality === modality ? 0 : 1;
        const bm = b.modality === modality ? 0 : 1;
        return am - bm || a.title.localeCompare(b.title);
      });
  }, [templates, modality, showAll, query]);

  const active = templates.find((t) => t.id === activeId) ?? null;
  const modalityCount = templates.filter((t) => t.modality === modality).length;

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);

  useEffect(() => {
    itemRefs.current[highlight]?.scrollIntoView({ block: "nearest" });
  }, [highlight]);

  function toggle() {
    setOpen((o) => !o);
    setQuery("");
    setHighlight(0);
  }

  function choose(t: ReportTemplate) {
    onSelect(t);
    setOpen(false);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlight((h) => Math.min(h + 1, Math.max(matches.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const t = matches[highlight];
      if (t) choose(t);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    }
  }

  return (
    <div ref={rootRef} className="relative min-w-0 flex-1">
      <button
        type="button"
        disabled={disabled}
        onClick={toggle}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-start text-sm text-slate-300 hover:border-slate-500 focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 focus:outline-none disabled:opacity-40"
      >
        <span className={`truncate ${active ? "" : "text-slate-400"}`}>
          {active ? active.title : `Insert template (${modality})…`}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-slate-500">
          {modalityCount}
          <ChevronDown size={14} className={open ? "rotate-180" : ""} />
        </span>
      </button>

      {open && (
        <div className="absolute z-30 mt-1 w-full min-w-[260px] rounded-lg border border-slate-800 bg-slate-900 shadow-lg shadow-black/40">
          <div className="flex items-center gap-2 border-b border-slate-800 px-3 py-2">
            <Search size={14} className="shrink-0 text-slate-500" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setHighlight(0);
              }}
              onKeyDown={onKeyDown}
              placeholder="Search templates…"
              aria-label="Search templates"
              className="w-full bg-transparent text-sm text-slate-300 outline-none placeholder:text-slate-500"
            />
          </div>

          <ul role="listbox" className="max-h-64 overflow-y-auto py-1">
            {matches.length === 0 && (
              <li className="px-3 py-4 text-center text-sm text-slate-500">
                {templates.length === 0 ? "No templates yet." : "No templates match."}
              </li>
            )}
            {matches.map((t, i) => (
              <li
                key={t.id}
                ref={(el) => {
                  itemRefs.current[i] = el;
                }}
                role="option"
                aria-selected={t.id === activeId}
                onMouseEnter={() => setHighlight(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(t);
                }}
                className={`flex cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-sm ${
                  i === highlight ? "bg-slate-800 text-white" : "text-slate-300"
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {t.id === activeId ? (
                    <Check size={14} className="shrink-0 text-sky-400" />
                  ) : (
                    <span className="w-3.5 shrink-0" />
                  )}
                  <span className="truncate">{t.title}</span>
                </span>
                <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400">
                  {t.modality}
                </span>
              </li>
            ))}
          </ul>

          <label className="flex cursor-pointer items-center gap-2 border-t border-slate-800 px-3 py-2 text-xs text-slate-400 select-none">
            <input
              type="checkbox"
              checked={showAll}
              onChange={(e) => {
                setShowAll(e.target.checked);
                setHighlight(0);
              }}
              className="accent-sky-500"
            />
            Show all modalities
          </label>
        </div>
      )}
    </div>
  );
}
