"use client";

// Themed dropdown — replaces native <select> for unified styling.
// `searchable` turns the field itself into a type-to-filter combobox
// (like Module 1 create-entity: type in the field, suggestions filter below).
import { Fragment, useState, useRef, useEffect, useMemo, type SyntheticEvent } from "react";
import { UUID_RE } from "../lib/validation";
import type { ContactResult } from "../lib/api";

/** An option is a plain string (value === label) or a { value, label } pair. */
export type SelectOption = string | { value: string; label: string };

type MintySelectProps = {
  value: string | null | undefined;
  onChange: (value: string) => void;
  options: SelectOption[] | null | undefined;
  placeholder?: string;
  disabled?: boolean;
  /** Turns the field into a type-to-filter combobox. */
  searchable?: boolean;
  /** When given, an unmatched typed name offers "+ Add" and this creates it. */
  onCreate?: ((name: string) => Promise<ContactResult>) | null;
  createNoun?: string;
  clearable?: boolean;
  /** Mandatory: announced here, since a label's red asterisk is aria-hidden. */
  required?: boolean;
  /** Draws the field as refused, and tells assistive tech the same. */
  invalid?: boolean;
  /** What the closed field shows for the chosen option, when that should be shorter than the
   *  menu row (the phone picker: "HK +852" closed, "Hong Kong +852" in the list). */
  valueLabel?: (opt: { value: string; label: string }) => string;
  /** The field's accessible name, for a select that has no visible label of its own. */
  ariaLabel?: string;
  /** The control's id, so a visible `<label htmlFor>` names it and a refused submit can focus it. */
  id?: string;
  /** The id of the message that explains the field (its refused-submit message). */
  ariaDescribedBy?: string;
  /** Draws a line under this option, on the whole list only (step 1's Country: the suggested
   *  countries above it, the A-Z tail below; the user, 2026-12-11). */
  dividerAfter?: string;
};

/**
 * Focus a field by id for a refused submit (owner, 2026-12-04): the cursor goes to the first
 * problem, and a searchable MintySelect stays CLOSED, so its list does not cover the error lines
 * under the fields below. Tabbing in or clicking still opens it.
 */
export function focusField(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  el.dataset.quietFocus = "1";
  el.focus();
  delete el.dataset.quietFocus;
}

export default function MintySelect({
  value,
  onChange,
  options,
  placeholder = "Select an option",
  disabled = false,
  searchable = false,
  onCreate = null,
  createNoun = "contact",
  clearable = false,
  required = false,
  invalid = false,
  valueLabel,
  ariaLabel,
  id,
  ariaDescribedBy,
  dividerAfter,
}: MintySelectProps) {
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  // null = not typing (show the selected value); a string = the live search text.
  const [query, setQuery] = useState<string | null>(null);
  // Inline "new contact" panel: null = closed; a string = the pre-filled name.
  const [creating, setCreating] = useState<string | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const createRef = useRef<HTMLInputElement>(null);

  // Options are either plain strings (value === label) or { value, label }
  // objects — e.g. registry rows where the uuid is submitted but the name is
  // shown. Normalize once so the rest of the component only sees objects.
  const items = useMemo(
    () =>
      (options || []).map((o): { value: string; label: string } =>
        typeof o === "string" ? { value: o, label: o } : o,
      ),
    [options],
  );

  const filtered = useMemo(() => {
    if (!searchable || query === null || query.trim() === "") return items;
    const q = query.trim().toLowerCase();
    return items.filter((o) => o.label.toLowerCase().includes(q));
  }, [searchable, query, items]);

  // The typed-but-not-yet-a-contact name. Show the "+ Add '<name>'" row whenever
  // a create handler exists, the user has typed something, and it isn't already
  // an exact (case-insensitive) match of an existing option.
  const typed = (query || "").trim();
  const exactMatch =
    typed !== "" && items.some((o) => o.label.toLowerCase() === typed.toLowerCase());
  const canCreate = !!onCreate && searchable && typed !== "" && !exactMatch;
  // Before anything is typed, say that typing is how a new one gets added -- the
  // "+ Add" row only appears once there is a name to add. Heads the list.
  const showCreateHint = !!onCreate && searchable && typed === "";

  const close = () => {
    setOpen(false);
    setQuery(null);
    setCreating(null);
    setCreateError("");
  };
  const choose = (opt: { value: string; label: string }) => {
    onChange(opt.value);
    close();
  };
  // Clear the current selection (persisted as an empty value on the next save).
  // Stops propagation so clicking the × doesn't also open/toggle the dropdown.
  const clear = (e: SyntheticEvent) => {
    e.stopPropagation();
    if (disabled) return;
    onChange("");
    setQuery(null);
    close();
  };

  // Open the inline new-contact panel with the typed name pre-filled.
  const startCreate = (name: string) => {
    setCreateError("");
    setCreating(name);
    requestAnimationFrame(() => createRef.current && createRef.current.focus());
  };
  const cancelCreate = () => {
    setCreating(null);
    setCreateError("");
    inputRef.current && inputRef.current.focus();
  };
  const submitCreate = async () => {
    const name = (creating || "").trim();
    // The panel only opens through startCreate, which canCreate gates on onCreate
    // existing -- so this never fires. It is here for the checker, not the user.
    if (!name || createBusy || !onCreate) return;
    setCreateError("");
    setCreateBusy(true);
    const result = await onCreate(name);
    setCreateBusy(false);
    if (!result?.ok) {
      setCreateError(
        result?.error || `That didn't quite work—let's try adding that ${createNoun} again.`,
      );
      return;
    }
    // Select the freshly created option (label) and close everything.
    onChange(result.option ? result.option.label : name);
    close();
  };

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: globalThis.MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      // While the inline new-contact panel is open, its own input owns the keys.
      if (creating !== null) return;
      if (e.key === "Escape") {
        close();
        return;
      }
      // The "+ Add '<name>'" row, when shown, is a virtual item at filtered.length.
      const maxIdx = filtered.length - 1 + (canCreate ? 1 : 0);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((i) => Math.min(maxIdx, i + 1));
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((i) => Math.max(0, i - 1));
      }
      if (e.key === "Enter") {
        e.preventDefault();
        if (canCreate && activeIdx === filtered.length) startCreate(typed);
        else if (activeIdx >= 0 && filtered[activeIdx] !== undefined) choose(filtered[activeIdx]);
      }
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, activeIdx, filtered, canCreate, creating, typed]); // eslint-disable-line react-hooks/exhaustive-deps

  // On the closed -> open transition, highlight the selected option. Tracked as "the
  // last open value this render saw" and adjusted during render, so the first open
  // frame already has the right row -- the effect version painted index -1 first.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open)
      setActiveIdx(
        Math.max(
          0,
          filtered.findIndex((o) => o.value === value),
        ),
      );
  }

  // Show the selected option's label (uuid values render as their name);
  // fall back to the raw value for free-text/legacy selections — but never
  // render a bare uuid: while the registry options are still loading there is
  // no label yet, so show the placeholder instead of flashing the id.
  const selectedLabel = useMemo(() => {
    const match = items.find((o) => o.value === value);
    if (match) return valueLabel ? valueLabel(match) : match.label;
    return UUID_RE.test(value || "") ? "" : value || "";
  }, [items, value, valueLabel]);
  const display = selectedLabel || placeholder;
  const hasValue = !!value;

  return (
    <div
      className={
        "mselect" +
        (open ? " open" : "") +
        (disabled ? " disabled" : "") +
        (invalid ? " is-invalid" : "")
      }
      ref={rootRef}
    >
      {searchable ? (
        <div
          className="mselect-trigger"
          onClick={() => {
            if (disabled) return;
            setOpen(true);
            inputRef.current && inputRef.current.focus();
          }}
        >
          <input
            ref={inputRef}
            id={id}
            type="text"
            aria-label={ariaLabel}
            aria-describedby={ariaDescribedBy}
            aria-required={required || undefined}
            aria-invalid={invalid || undefined}
            className={"mselect-input" + (selectedLabel || query !== null ? "" : " placeholder")}
            value={query === null ? selectedLabel || "" : query}
            placeholder={placeholder}
            disabled={disabled}
            autoComplete="off"
            aria-haspopup="listbox"
            aria-expanded={open}
            onFocus={(e) => !disabled && !e.currentTarget.dataset.quietFocus && setOpen(true)}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
              setActiveIdx(0);
            }}
          />
          {clearable && hasValue && !disabled && (
            <button
              type="button"
              className="mselect-clear"
              aria-label="Clear selection"
              onMouseDown={(e) => e.preventDefault()}
              onClick={clear}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          )}
          <span className="mselect-caret" aria-hidden>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </span>
        </div>
      ) : (
        <button
          type="button"
          id={id}
          className="mselect-trigger"
          aria-label={ariaLabel}
          aria-describedby={ariaDescribedBy}
          aria-required={required || undefined}
          aria-invalid={invalid || undefined}
          disabled={disabled}
          onClick={() => !disabled && setOpen((o) => !o)}
          aria-haspopup="listbox"
          aria-expanded={open}
        >
          <span className={"mselect-value" + (selectedLabel ? "" : " placeholder")}>{display}</span>
          {clearable && hasValue && !disabled && (
            <span
              role="button"
              tabIndex={0}
              className="mselect-clear"
              aria-label="Clear selection"
              onMouseDown={(e) => e.preventDefault()}
              onClick={clear}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  clear(e);
                }
              }}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </span>
          )}
          <span className="mselect-caret" aria-hidden>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </span>
        </button>
      )}
      {open && creating === null && (
        <div className="mselect-menu" role="listbox" ref={menuRef}>
          {showCreateHint && (
            <div className="mselect-create-hint">
              Type a {createNoun} name to add a new {createNoun}
            </div>
          )}
          {filtered.length === 0 && (
            <div className="mselect-empty">{onCreate ? "No Xero contact found" : "No matches"}</div>
          )}
          {filtered.map((opt, i) => {
            const selected = opt.value === value;
            const active = i === activeIdx;
            const divided =
              dividerAfter !== undefined &&
              opt.value === dividerAfter &&
              filtered === items &&
              i < filtered.length - 1;
            return (
              <Fragment key={`${opt.value}-${i}`}>
                <div
                  role="option"
                  aria-selected={selected}
                  className={
                    "mselect-opt" + (selected ? " selected" : "") + (active ? " active" : "")
                  }
                  onMouseEnter={() => setActiveIdx(i)}
                  onClick={() => choose(opt)}
                >
                  <span className="mselect-opt-label">{opt.label}</span>
                  {selected && (
                    <span className="mselect-opt-check" aria-hidden>
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M5 12l5 5L20 7" />
                      </svg>
                    </span>
                  )}
                </div>
                {divided && <div role="separator" className="mselect-divider" />}
              </Fragment>
            );
          })}
          {canCreate && (
            <div
              role="option"
              aria-selected={false}
              className={
                "mselect-opt mselect-create" + (activeIdx === filtered.length ? " active" : "")
              }
              onMouseEnter={() => setActiveIdx(filtered.length)}
              onClick={() => startCreate(typed)}
            >
              <span className="mselect-opt-label">
                + Add &lsquo;{typed}&rsquo; as a new {createNoun}
              </span>
            </div>
          )}
        </div>
      )}
      {open && creating !== null && (
        <div className="mselect-menu mselect-create-panel">
          <label className="mselect-create-label">New {createNoun}</label>
          <input
            ref={createRef}
            type="text"
            className="mselect-create-input"
            value={creating}
            disabled={createBusy}
            placeholder={`Enter a new ${createNoun}`}
            onChange={(e) => setCreating(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submitCreate();
              }
              if (e.key === "Escape") {
                e.preventDefault();
                cancelCreate();
              }
            }}
          />
          {createError && <div className="mselect-create-error">{createError}</div>}
          <div className="mselect-create-actions">
            <button
              type="button"
              className="mselect-create-btn ghost"
              onClick={cancelCreate}
              disabled={createBusy}
            >
              Cancel
            </button>
            <button
              type="button"
              className="mselect-create-btn primary"
              onClick={submitCreate}
              disabled={createBusy || !(creating || "").trim()}
            >
              {createBusy ? "Creating…" : "Create"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
