import { Button, Kbd, Menu, Text } from "@mantine/core";
import { CaretDown, ChatCircle, Check, FolderOpen } from "@phosphor-icons/react";
import { useShallow } from "zustand/react/shallow";
import { formatShortcut } from "../shortcuts";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { workspaceLabel } from "../workbenchStore";

export function ProjectSwitcherMenu({ variant = "agent" }: { variant?: "classic" | "agent" }) {
  const { pickProject, closeProject } = useWorkbench();
  const { workspace, recentWorkspaces, blocked } = useWorkbenchState(useShallow((state) => ({
    workspace: state.workspace,
    recentWorkspaces: state.recentWorkspaces,
    blocked: !state.bridge || state.choosingProject || state.submitting,
  })));

  const otherRecents = recentWorkspaces.filter((path) => path !== workspace?.path);
  const isClassic = variant === "classic";

  return (
    <Menu position="bottom-start" width={isClassic ? 290 : 280}>
      <Menu.Target>
        {isClassic ? (
          <Button
            variant="subtle"
            color="gray"
            size="compact-xs"
            className="project-button"
            leftSection={<FolderOpen size={14} weight="duotone" />}
            rightSection={<CaretDown size={10} weight="bold" />}
            disabled={blocked}
            title={workspace?.path ?? "Выбрать проект"}
          >
            <span className="project-button-text">{workspace?.name ?? "Без проекта"}</span>
          </Button>
        ) : (
          <Button
            className="agent-project-trigger"
            variant="subtle"
            color="gray"
            size="compact-sm"
            disabled={blocked}
            title={workspace?.path ?? "Выбрать проект"}
          >
            <Text component="span" size="sm" truncate="end">
              {workspace?.name ?? "Без проекта"}
            </Text>
          </Button>
        )}
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item
          leftSection={<ChatCircle size={13} />}
          rightSection={!workspace ? <Check size={12} color="var(--uya-accent-text)" /> : undefined}
          onClick={() => void closeProject()}
        >
          Без проекта
        </Menu.Item>
        <Menu.Item
          leftSection={<FolderOpen size={13} weight="duotone" />}
          rightSection={<Kbd>{formatShortcut("open-project")}</Kbd>}
          onClick={() => void pickProject()}
        >
          Открыть папку…
        </Menu.Item>
        {otherRecents.length > 0 && (
          <>
            <Menu.Divider />
            <Menu.Label>Недавние проекты</Menu.Label>
            {otherRecents.map((path) => (
              <Menu.Item
                key={path}
                leftSection={<FolderOpen size={12} />}
                onClick={() => void pickProject(false, path)}
                title={path}
              >
                <Text size="xs" truncate="end">{workspaceLabel(path)}</Text>
              </Menu.Item>
            ))}
          </>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}
