import { Badge, Group, Text, UnstyledButton } from "@mantine/core";
import { ComposerSuggestions } from "./ComposerSuggestions";
import { FileCode, GitDiff, TerminalWindow } from "@phosphor-icons/react";

export type MentionItem =
  | { kind: "git-diff"; id: string; label: string; description: string; staged: boolean }
  | { kind: "terminal"; id: string; label: string; description: string }
  | { kind: "file"; id: string; label: string; path: string };

export function extractMentionQuery(value: string, cursor: number): { start: number; query: string } | null {
  const before = value.slice(0, cursor);
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const query = match[1] ?? "";
  const start = before.length - query.length - 1;
  return { start, query };
}

export function MentionMenu({
  items,
  loading,
  selectedIndex,
  onSelect,
  listboxId = "mention-menu-listbox",
}: {
  items: readonly MentionItem[];
  loading?: boolean;
  selectedIndex: number;
  onSelect: (item: MentionItem) => void;
  listboxId?: string;
}) {
  if (!items.length && !loading) return null;
  return (
    <ComposerSuggestions id={listboxId} label="Контекст и файлы" selectedIndex={selectedIndex} loading={loading}>
      {items.map((item, index) => (
        <UnstyledButton
          key={item.id}
          id={`${listboxId}-option-${index}`}
          role="option"
          aria-selected={index === selectedIndex}
          className={`slash-item${index === selectedIndex ? " selected" : ""}`}
          tabIndex={-1}
          onClick={() => onSelect(item)}
        >
          <Group justify="space-between" gap="xs" wrap="nowrap" w="100%">
            <Group gap={7} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
              {item.kind === "git-diff" && <GitDiff size={13} weight="duotone" color="var(--uya-accent-text)" aria-hidden="true" />}
              {item.kind === "terminal" && <TerminalWindow size={13} weight="duotone" color="var(--uya-positive)" aria-hidden="true" />}
              {item.kind === "file" && <FileCode size={13} weight="duotone" color="var(--uya-info)" aria-hidden="true" />}
              <Text size="xs" ff="monospace" fw={560} truncate="end">
                {item.label}
              </Text>
            </Group>
            {item.kind === "file" ? (
              <Text fz="var(--uya-text-2xs)" c="dimmed" truncate="end" style={{ maxWidth: "46%" }}>
                {item.path}
              </Text>
            ) : (
              <Badge size="xs" variant="light" color={item.kind === "terminal" ? "teal" : "brand"} radius="sm">
                {item.description}
              </Badge>
            )}
          </Group>
        </UnstyledButton>
      ))}
    </ComposerSuggestions>
  );
}
