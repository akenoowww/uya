import { useEffect, useRef } from "react";
import { Code, Group, Paper, ScrollArea, Stack, Text, UnstyledButton } from "@mantine/core";
import type { SlashCommand } from "../slashCommands";

interface Props {
  commands: SlashCommand[];
  selectedIndex: number;
  onSelect: (command: SlashCommand) => void;
  listboxId?: string;
}

export function SlashMenu({ commands, selectedIndex, onSelect, listboxId = "slash-menu-listbox" }: Props) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!commands.length) return;
    listRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex, commands.length]);

  if (!commands.length) return null;
  return (
    <Paper ref={listRef} id={listboxId} className="slash-menu" role="listbox" aria-label="Команды чата" shadow="lg" radius="md" withBorder p={4}>
      <ScrollArea.Autosize mah={220} type="auto">
        <Stack gap={1}>
          {commands.map((command, index) => (
            <UnstyledButton
              key={command.name}
              id={`${listboxId}-option-${index}`}
              role="option"
              aria-selected={index === selectedIndex}
              className={`slash-item${index === selectedIndex ? " selected" : ""}`}
              onMouseDown={(event) => {
                event.preventDefault();
                onSelect(command);
              }}
            >
              <Group justify="space-between" gap="xs" wrap="nowrap" w="100%">
                <Code fz="xs">{command.usage}</Code>
                <Text size="xs" c="dimmed" truncate="end">{command.description}</Text>
              </Group>
            </UnstyledButton>
          ))}
        </Stack>
      </ScrollArea.Autosize>
    </Paper>
  );
}
