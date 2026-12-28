import { ActionIcon, Menu, UnstyledButton } from "@mantine/core";
import { CaretDown, CaretLeft, CaretRight, Check, GitDiff } from "@phosphor-icons/react";
import { useMemo } from "react";
import type { DiffTarget } from "../DiffEditorPanel";
import { reviewEntries } from "../editorTabs";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { HintTooltip } from "./Tooltip";

export function ReviewNavigation({ target }: { target: DiffTarget }) {
  const { openDiffInApp } = useWorkbench();
  const changes = useWorkbenchState((state) => state.gitChanges);
  const entries = useMemo(() => reviewEntries(target.review?.files ?? [], changes), [target.review, changes]);
  const index = entries.findIndex((entry) => entry.path === target.path && entry.staged === !!target.staged);
  if (!entries.length || (entries.length === 1 && index === 0)) return null;
  const visit = (next: number) => {
    const item = entries[next];
    if (item) openDiffInApp({ mode: "git", path: item.path, staged: item.staged, review: target.review });
  };
  return (
    <nav className="review-navigation" aria-label="Текущие изменения Git в файлах ответа">
      <Menu position="bottom-start" width="min(25rem, calc(100vw - 24px))" withinPortal>
        <Menu.Target>
          <UnstyledButton type="button" className="review-list-trigger" aria-label="Выбрать изменение в файлах ответа">
            <GitDiff size={15} /><span>Файлы ответа</span><CaretDown size={12} />
          </UnstyledButton>
        </Menu.Target>
        <Menu.Dropdown className="review-file-menu">
          <Menu.Label>Текущие изменения Git в файлах ответа</Menu.Label>
          {entries.map(({ path, staged }, i) => (
            <Menu.Item key={JSON.stringify([path, staged])} onClick={() => visit(i)}
              rightSection={i === index ? <Check size={14} color="var(--uya-accent-text)" /> : undefined}>
              <span>{path}</span>{staged && <small>В индексе</small>}
            </Menu.Item>
          ))}
        </Menu.Dropdown>
      </Menu>
      <span aria-live="polite">{index < 0 ? "Нет в Git" : `${index + 1} из ${entries.length}`}</span>
      <HintTooltip label="Предыдущее изменение">
        <ActionIcon aria-label="Предыдущее изменение" size={26} disabled={index < 1}
          onClick={() => visit(index - 1)}><CaretLeft size={14} /></ActionIcon>
      </HintTooltip>
      <HintTooltip label="Следующее изменение">
        <ActionIcon aria-label="Следующее изменение" size={26} disabled={index >= entries.length - 1}
          onClick={() => visit(index + 1)}><CaretRight size={14} /></ActionIcon>
      </HintTooltip>
    </nav>
  );
}
