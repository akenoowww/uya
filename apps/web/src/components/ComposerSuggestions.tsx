import { Popover } from "@mantine/core";
import { useLayoutEffect, useRef, type ReactNode } from "react";

interface Props {
  id: string;
  label: string;
  selectedIndex: number;
  loading?: boolean;
  children: ReactNode;
}

/** An anchored listbox shared by slash commands and @mentions. Focus stays in the textarea. */
export function ComposerSuggestions({ id, label, selectedIndex, loading, children }: Props) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const option = list.current?.querySelector('[aria-selected="true"]');
    option?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex, loading]);

  return (
    <Popover opened position="top" width="target" offset={6} withinPortal withRoles={false}
      trapFocus={false} closeOnClickOutside={false} closeOnEscape={false} transitionProps={{ duration: 0 }}
      preventPositionChangeWhenVisible={false} middlewares={{
        flip: { padding: 10 },
        shift: { padding: 10 },
        size: { padding: 10, apply({ availableHeight, elements }) {
          elements.floating.style.setProperty("--suggestion-height", `${Math.max(0, availableHeight)}px`);
        } },
      }}>
      <Popover.Target><span className="composer-suggestions-anchor" aria-hidden="true" /></Popover.Target>
      <Popover.Dropdown ref={list} id={id} p={4} className="slash-menu" role="listbox" aria-label={label}
        aria-busy={loading} onMouseDown={(event) => event.preventDefault()}>
        {children}
        {loading && <div role="status" className="suggestion-loading">Поиск файлов…</div>}
      </Popover.Dropdown>
    </Popover>
  );
}
