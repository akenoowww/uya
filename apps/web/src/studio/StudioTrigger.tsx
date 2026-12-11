import { Tooltip } from "@mantine/core";
import { useWorkbench } from "../workbenchContext";
import { formatShortcut } from "../shortcuts";
import { StudioIcon } from "./navigation";

export function StudioTrigger() {
  const { openStudio } = useWorkbench();
  return (
    <Tooltip label={`Студия · ${formatShortcut("studio")}`}>
      <button type="button" className="uya-studio-trigger" aria-label="Открыть студию" onClick={() => openStudio()}>
        <StudioIcon size={17} weight="duotone" /><span>Студия</span>
      </button>
    </Tooltip>
  );
}
