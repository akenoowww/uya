import { UnstyledButton } from "@mantine/core";
import { ComposerSuggestions } from "./ComposerSuggestions";
import type { SlashCommand } from "../slashCommands";

interface Props {
  commands: SlashCommand[];
  selectedIndex: number;
  onSelect: (command: SlashCommand) => void;
  listboxId?: string;
}

export function SlashMenu({ commands, selectedIndex, onSelect, listboxId = "slash-menu-listbox" }: Props) {
  if (!commands.length) return null;
  return (
    <ComposerSuggestions id={listboxId} label="Команды чата" selectedIndex={selectedIndex}>
      {commands.map((command, index) => (
        <UnstyledButton
          key={command.name}
          id={`${listboxId}-option-${index}`}
          role="option"
          aria-selected={index === selectedIndex}
          className={`slash-item slash-command${index === selectedIndex ? " selected" : ""}`}
          tabIndex={-1}
          onClick={() => onSelect(command)}
        >
          <code>/{command.name}<span>{command.usage.slice(command.name.length + 1)}</span></code>
          <span>{command.description}</span>
          {command.native && <small>CLI</small>}
        </UnstyledButton>
      ))}
    </ComposerSuggestions>
  );
}
