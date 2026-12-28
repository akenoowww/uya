import { Kbd, Menu, UnstyledButton } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { useState } from "react";
import {
  CaretDown, Check, Eye, FileText, FolderOpen, ListChecks, Lock, PencilSimple, Sparkle, WarningDiamond,
} from "@phosphor-icons/react";
import type { ExecutionMode } from "@ide/protocol";
import { useShallow } from "zustand/react/shallow";
import {
  availableChatModes, chatAccess, chatProviders, currentChatMode, selectedApproval, type ChatMode,
} from "../sessionControls";
import { formatShortcut } from "../shortcuts";
import { resolveAccessMode } from "../workbenchStore";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { HintTooltip } from "./Tooltip";

export const AGENT_ACCESS_META: Readonly<Record<ExecutionMode, { label: string; short: string; desc: string }>> = {
  isolated: { label: "Изолированно", short: "Изолир.", desc: "Без рабочей папки проекта. Можно приложить контекст." },
  "read-only": { label: "Только чтение", short: "Чтение", desc: "Читать и искать файлы проекта без правок." },
  agent: { label: "Агент", short: "Агент", desc: "Разрешить поддерживаемые моделью правки и инструменты." },
};

export const CHAT_MODE_META = {
  isolated: { icon: Lock, label: "Изолированно", short: "Чат", hint: "Только чат и прикреплённые материалы" },
  plan: { icon: ListChecks, label: "Планирование", short: "План", hint: "Составить план без изменений в файлах" },
  "read-only": { icon: Eye, label: "Только чтение", short: "Чтение", hint: "Искать и анализировать файлы без правок" },
  agent: { icon: PencilSimple, label: "Агент", short: "Агент", hint: "Правки с подтверждением по запросу CLI" },
  "accept-edits": { icon: FileText, label: "Автоправки", short: "Автоправки", hint: "Обычные правки файлов без подтверждения" },
  auto: { icon: Sparkle, label: "Решает агент", short: "Решает агент", hint: "Агент спросит вас, если не уверен" },
  "allow-all": { icon: WarningDiamond, label: "Разрешить всё", short: "Разрешить всё", hint: "Одобрять разовые запросы без вопросов" },
} satisfies Record<ChatMode, { icon: typeof Lock; label: string; short: string; hint: string }>;

export function useChatModes(paneId?: string) {
  const current = useWorkbenchState((state) => currentChatMode(state, paneId));
  const choices = useWorkbenchState(useShallow((state) => availableChatModes(state, paneId)));
  return { current, choices };
}

export function PermissionMenu({ paneId }: { paneId?: string }) {
  const { setChatMode, pickProject } = useWorkbench();
  const { current, choices } = useChatModes(paneId);
  const shortWindow = useMediaQuery("(max-height: 680px)", undefined, { getInitialValueInEffect: false });
  const [preview, setPreview] = useState<ChatMode>();
  const { hasWorkspace, blocked, policy, summary } = useWorkbenchState(useShallow((state) => {
    const providers = chatProviders(state, paneId);
    const requested = chatAccess(state, paneId);
    const effective = providers.map((p) => resolveAccessMode(p, requested, !!state.workspace));
    return {
      hasWorkspace: !!state.workspace,
      blocked: !state.bridge || state.choosingProject || state.submitting || state.submittingPanes.length > 0,
      policy: selectedApproval(state, paneId),
      summary: new Set(effective).size > 1
        ? providers.map((p, i) => p.name + " · " + CHAT_MODE_META[effective[i]].label).join(", ") : "",
    };
  }));
  const { icon: Icon, label, short, hint } = CHAT_MODE_META[current];
  const openFolder = !hasWorkspace && choices.includes("agent");
  const compact = shortWindow && !openFolder;
  return (
    <Menu
      position={paneId ? "bottom-start" : "top-end"}
      width={334}
      withinPortal
      offset={7}
      onClose={() => setPreview(undefined)}
      checkIcon={<Check size={15} weight="bold" color="var(--uya-accent-text)" aria-hidden />}
    >
      <Menu.Target>
        <HintTooltip side={paneId ? "bottom" : "top"} label={summary || hint} shortcut="/mode">
          <UnstyledButton
            type="button"
            data-agent-perm-trigger={!paneId || undefined}
            data-mode-trigger={paneId}
            className="composer-select-trigger permission-trigger"
            data-policy={policy}
            aria-label={`Режим чата · ${label}`}
          >
            <Icon size={15} aria-hidden />
            <span className="composer-trigger-label">{paneId || current === "plan" ? short : label}</span>
            <CaretDown size={11} aria-hidden className="composer-trigger-caret" />
          </UnstyledButton>
        </HintTooltip>
      </Menu.Target>
      <Menu.Dropdown
        className="permission-dropdown"
        aria-label="Режим чата"
        onMouseLeave={() => setPreview(undefined)}
      >
        <Menu.Label>Режим чата</Menu.Label>
        {choices.map((id) => {
          const { icon: ModeIcon, label: name, hint: description } = CHAT_MODE_META[id];
          return (
            <Menu.RadioItem
              key={id}
              value={id}
              checked={id === current}
              data-chat-mode={id}
              onMouseEnter={compact ? () => setPreview(id) : undefined}
              onFocus={compact ? () => setPreview(id) : undefined}
              aria-description={compact ? description : undefined}
              closeMenuOnClick
              onChange={() => setChatMode(id, paneId)}
            >
              <ModeIcon size={17} color={id === "allow-all" ? "var(--uya-warning)" : undefined} aria-hidden />
              <span>{name}</span>
              {!compact && <small>{description}</small>}
            </Menu.RadioItem>
          );
        })}
        {openFolder ? (
          <>
            <Menu.Divider />
            <Menu.Item
              leftSection={<FolderOpen size={17} aria-hidden />}
              disabled={blocked}
              rightSection={<Kbd>{formatShortcut("open-project")}</Kbd>}
              onClick={() => void pickProject()}
            >
              Открыть папку проекта
              <small>Для автоматических разрешений</small>
            </Menu.Item>
          </>
        ) : (
          <div className="permission-footnote">
            {compact && preview
              ? CHAT_MODE_META[preview].hint
              : summary || (compact ? hint : "Режим действует со следующего сообщения.")}
          </div>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}
