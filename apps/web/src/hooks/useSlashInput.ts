import { useMemo, useState } from "react";
import type { KeyboardEvent } from "react";
import type { NativeCommand } from "@ide/protocol";
import { isEnterSubmit } from "../shortcuts";
import { matchSlashSuggestions } from "../slashCommands";
import type { SlashCommand } from "../slashCommands";
import { isImeComposing } from "../workbenchStore";

interface UseSlashInputOptions {
  value: string;
  onChange: (next: string) => void;
  onRunCommand: (commandText: string) => void;
  onFocusInput: () => void;
  history?: readonly string[];
  nativeCommands?: readonly NativeCommand[];
  agentLayout?: boolean;
}

export function useSlashInput({
  value,
  onChange,
  onRunCommand,
  onFocusInput,
  history = [],
  nativeCommands,
  agentLayout = false,
}: UseSlashInputOptions) {
  const [slashIndex, setSlashIndex] = useState(0);
  const [historyCursor, setHistoryCursor] = useState<number | null>(null);

  const [dismissed, setDismissed] = useState<string>();
  const slashMatches = useMemo(() => value === dismissed ? [] : matchSlashSuggestions(value, nativeCommands, agentLayout),
    [value, dismissed, nativeCommands, agentLayout]);
  const activeSlashIndex = slashMatches.length ? Math.min(slashIndex, slashMatches.length - 1) : 0;

  function applySlashCommand(command: SlashCommand) {
    if (command.takesArg) {
      onChange(`/${command.name} `);
      setSlashIndex(0);
      requestAnimationFrame(onFocusInput);
    } else {
      onChange("");
      onRunCommand(`/${command.name}`);
      setSlashIndex(0);
    }
  }

  function handleChange(next: string) {
    setDismissed(undefined);
    setHistoryCursor(null);
    setSlashIndex(0);
    onChange(next);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (isImeComposing(event)) return;
    if (slashMatches.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSlashIndex((current) => (current + 1) % slashMatches.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSlashIndex((current) => (current - 1 + slashMatches.length) % slashMatches.length);
        return;
      }
      if (event.key === "Tab" && !event.shiftKey) {
        event.preventDefault();
        applySlashCommand(slashMatches[activeSlashIndex]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissed(value);
        setSlashIndex(0);
        return;
      }
    }

    const recalling = historyCursor !== null && value === history[historyCursor];
    if (event.key === "ArrowUp" && (!value.trim() || recalling) && history.length > 0 && !event.shiftKey) {
      event.preventDefault();
      const nextIndex = historyCursor === null ? history.length - 1 : Math.max(0, historyCursor - 1);
      setHistoryCursor(nextIndex);
      onChange(history[nextIndex]);
      return;
    }

    if (event.key === "ArrowDown" && historyCursor !== null && recalling && !event.shiftKey) {
      event.preventDefault();
      if (historyCursor + 1 >= history.length) {
        setHistoryCursor(null);
        onChange("");
      } else {
        const nextIndex = historyCursor + 1;
        setHistoryCursor(nextIndex);
        onChange(history[nextIndex]);
      }
      return;
    }

    if (isEnterSubmit(event)) {
      event.preventDefault();
      if (slashMatches.length > 0 && !value.includes(" ")) {
        const current = slashMatches[activeSlashIndex];
        if (!current.native && value.toLowerCase() === "/" + current.name && current.takesArg) {
          event.currentTarget.form?.requestSubmit();
          return;
        }
        applySlashCommand(current);
        return;
      }
      setHistoryCursor(null);
      event.currentTarget.form?.requestSubmit();
    }
  }

  function resetHistory() {
    setHistoryCursor(null);
  }

  return {
    slashMatches,
    activeSlashIndex,
    applySlashCommand,
    handleChange,
    handleKeyDown,
    resetHistory,
  };
}
