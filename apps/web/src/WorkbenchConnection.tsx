import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { useWorkbench, useWorkbenchState } from "./workbenchContext";
import { browserOnly } from "./bridge";

export function WorkbenchConnection() {
  const { core } = useWorkbench();
  const bridge = useWorkbenchState((state) => state.bridge);
  const attempt = useWorkbenchState((state) => state.connectionAttempt);
  const root = useWorkbenchState((state) => state.workspace?.path ?? null);
  const conversationIds = useWorkbenchState(useShallow((state) => {
    const ids = new Set<string>();
    if (state.activeConversationId) ids.add(state.activeConversationId);
    for (const { config } of state.dock.chatPanes) {
      if (config.conversationId) ids.add(config.conversationId);
    }
    return [...ids].sort();
  }));

  useEffect(() => browserOnly ? undefined : core.start(), [core, attempt]);
  useEffect(() => {
    if (bridge) return core.hydrate(bridge, root, conversationIds);
  }, [core, bridge, root, conversationIds]);
  return null;
}
