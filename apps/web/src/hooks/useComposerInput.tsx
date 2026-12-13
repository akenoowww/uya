import { useState, type ComponentProps, type RefObject } from "react";
import { MentionMenu } from "../components/MentionMenu";
import { SlashMenu } from "../components/SlashMenu";
import { useMentionInput } from "./useMentionInput";
import { useSlashInput } from "./useSlashInput";

type Options = Omit<Parameters<typeof useSlashInput>[0], "onFocusInput">
  & Omit<Parameters<typeof useMentionInput>[0], "onFocusInput" | "cursor">
  & { id: string; inputRef: RefObject<HTMLTextAreaElement | null>; plainEnter?: boolean };

/** Share the same focus, keyboard and accessibility behavior across chat, splits and broadcast. */
export function useComposerInput({ id, inputRef, plainEnter, ...options }: Options) {
  const [editing, setEditing] = useState(false);
  const [cursor, setCursor] = useState(0);
  function focus(position?: number) {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    if (position !== undefined) input.setSelectionRange(position, position);
    setCursor(input.selectionStart);
  }

  const slash = useSlashInput({ ...options, onFocusInput: () => focus() });
  const mention = useMentionInput({
    ...options, cursor, value: editing ? options.value : "", onFocusInput: focus,
  });
  const hasSlash = editing && slash.slashMatches.length > 0;
  const hasMention = editing && !hasSlash && (mention.mentionItems.length > 0 || mention.loading);
  const list = hasSlash ? id + "-slash-listbox" : hasMention ? id + "-mention-listbox" : undefined;
  const active = hasSlash ? slash.activeSlashIndex : mention.mentionItems.length ? mention.activeMentionIndex : undefined;
  const suggestions = hasSlash ? (
    <SlashMenu listboxId={list} commands={slash.slashMatches} selectedIndex={slash.activeSlashIndex}
      onSelect={slash.applySlashCommand} />
  ) : hasMention ? (
    <MentionMenu listboxId={list} items={mention.mentionItems} loading={mention.loading}
      selectedIndex={mention.activeMentionIndex} onSelect={mention.applyMention} />
  ) : null;

  const bindings = {
    ref: inputRef,
    value: options.value,
    "aria-controls": list,
    "aria-activedescendant": list && active !== undefined ? list + "-option-" + active : undefined,
    onFocus(event) { setEditing(true); setCursor(event.currentTarget.selectionStart); },
    onBlur() { setEditing(false); },
    onChange(event) {
      setCursor(event.currentTarget.selectionStart);
      slash.handleChange(event.currentTarget.value);
    },
    onSelect(event) { setCursor(event.currentTarget.selectionStart); },
    onKeyDown(event) {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (plainEnter && event.key === "Enter" && !event.ctrlKey && !event.metaKey && !list) return;
      if (hasMention && mention.handleMentionKeyDown(event)) return;
      slash.handleKeyDown(event);
    },
  } satisfies ComponentProps<"textarea">;

  function insertMention() {
    const input = inputRef.current;
    const start = input?.selectionStart ?? options.value.length;
    const end = input?.selectionEnd ?? start;
    const before = options.value.slice(0, start);
    const prefix = before && !/\s$/.test(before) ? before + " @" : before + "@";
    options.onChange(prefix + options.value.slice(end));
    setCursor(prefix.length);
    requestAnimationFrame(() => focus(prefix.length));
  }

  return { bindings, suggestions, editing, insertMention, resetHistory: slash.resetHistory };
}
