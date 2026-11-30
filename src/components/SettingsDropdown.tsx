import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

interface Option<T extends string | number> {
  value: T;
  label: string;
}

export function SettingsDropdown<T extends string | number>({ id, labelId, value, options, onChange }: {
  id: string;
  labelId: string;
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const [position, setPosition] = useState({ right: 0, top: 0, above: false, maxHeight: 0 });
  const selected = Math.max(0, options.findIndex((option) => option.value === value));
  const open = active !== null;
  const menuId = `${id}-options`;

  useLayoutEffect(() => {
    if (!open || !trigger.current || !list.current) return;
    const place = () => {
      if (!trigger.current || !list.current) return;
      const rect = trigger.current.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom - 14;
      const above = rect.top - 14;
      const flip = below < list.current.scrollHeight && above > below;
      setPosition({
        right: Math.max(8, window.innerWidth - rect.right),
        top: flip ? rect.top - 6 : rect.bottom + 6,
        above: flip,
        maxHeight: Math.max(0, flip ? above : below),
      });
    };
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !trigger.current?.contains(event.target) && !list.current?.contains(event.target)) {
        setActive(null);
      }
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", dismiss);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", dismiss);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (active !== null) list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const pick = (index: number) => {
    onChange(options[index].value);
    setActive(null);
    trigger.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive(active === null ? selected : Math.max(0, Math.min(options.length - 1, active + step)));
        break;
      }
      case "Home":
      case "End":
        event.preventDefault();
        setActive(event.key === "Home" ? 0 : options.length - 1);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        if (active === null) setActive(selected);
        else pick(active);
        break;
      case "Escape":
        if (open) {
          event.preventDefault();
          event.stopPropagation();
          setActive(null);
        }
        break;
      case "Tab":
        setActive(null);
        break;
    }
  };

  return <>
    <button ref={trigger} id={id} className="settings-dropdown-trigger" type="button" role="combobox"
      aria-labelledby={`${labelId} ${id}-value`} aria-expanded={open} aria-controls={open ? menuId : undefined}
      aria-activedescendant={active === null ? undefined : `${menuId}-${active}`}
      onClick={() => setActive(open ? null : selected)} onKeyDown={onKeyDown} onBlur={() => setActive(null)}>
      <span id={`${id}-value`}>{options[selected].label}</span>
      <ChevronDown size={14} aria-hidden="true" />
    </button>
    {open && createPortal(
      <ul ref={list} className="settings-dropdown-menu" id={menuId} role="listbox" aria-labelledby={labelId}
        style={{ right: position.right, top: position.top, maxHeight: position.maxHeight, translate: position.above ? "0 -100%" : undefined }}>
        {options.map((option, index) => (
          <li id={`${menuId}-${index}`} key={option.value} role="option" aria-selected={index === selected}
            className={index === active ? "settings-dropdown-option is-active" : "settings-dropdown-option"}
            onMouseMove={() => setActive(index)} onPointerDown={(event) => event.preventDefault()} onClick={() => pick(index)}>
            <span>{option.label}</span>
            {index === selected && <Check size={14} aria-hidden="true" />}
          </li>
        ))}
      </ul>, document.body)}
  </>;
}
