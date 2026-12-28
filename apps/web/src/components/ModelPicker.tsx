import type { Provider } from "@ide/protocol";
import { resolveModel } from "../workbenchStore";
import { ComposerModelPicker } from "./ComposerModelPicker";

interface Props {
  paneId: string;
  provider: Provider | undefined;
  configuredModel: string | undefined;
  onChange: (model: string | undefined) => void;
  onRefresh?: () => Promise<void> | void;
}

export function ModelPicker({ paneId, provider, configuredModel, onChange, onRefresh }: Props) {
  if (!provider || (provider.kind === "runtime" && !provider.models?.length)) return null;
  const model = resolveModel(provider, configuredModel);
  return (
    <ComposerModelPicker paneId={paneId} providers={[provider]} lead={provider} selectedModel={model}
      displayModel={model ?? provider.defaultModel}
      onSelect={(_, next) => onChange(next)} onRefresh={onRefresh} />
  );
}
