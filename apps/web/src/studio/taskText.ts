import type { TaskDraft } from "@ide/protocol";

type TaskText = Pick<TaskDraft, "title" | "description">;

export function taskTextFields(text: string): TaskText {
  const body = text.trim();
  const first = body.split(/\r?\n/, 1)[0].trim()
    .replace(/^(?:#{1,6}|[-*+]\s+\[[ xX]\]|[-*+]|\d+[.)])\s+/, "")
    .replace(/^\*\*(.+)\*\*$/, "$1");
  let title = first.match(/^.{8,96}?[.!?](?=\s)/u)?.[0] ?? first;
  if (title.length > 96) {
    const part = title.slice(0, 95).replace(/[\uD800-\uDBFF]$/, "");
    const boundary = part.lastIndexOf(" ");
    title = (boundary >= 48 ? part.slice(0, boundary) : part).trimEnd() + "…";
  }
  return { title, description: body === title ? "" : body };
}

// Keep headings and long source text intact on a round trip through the board.
export function taskChatText({ title, description }: TaskText) {
  if (!description.trim()) return title;
  if (taskTextFields(description).title === title) return description;
  return [title, description].join("\n\n");
}
