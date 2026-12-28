import type { Provider } from "@ide/protocol";

export interface ModelOption {
  provider: Provider;
  /** An absent ID selects the CLI's own default. */
  model?: string;
  custom?: boolean;
}

function cliModelId(value: string) {
  return value.length > 0 && value.length <= 256 && !value.startsWith("-") && !/[\s\x00-\x1f\x7f]/.test(value);
}

export function modelOptions(providers: readonly Provider[], preview: Provider, leadId: string | undefined,
  selectedModel: string | undefined, query: string): ModelOption[] {
  const input = query.trim();
  const filter = input.toLowerCase();
  const words = filter.split(/\s+/);
  const auto = ["авто", "auto", "default"].includes(filter);
  const options: ModelOption[] = [];
  for (const provider of filter ? providers : [preview]) {
    const ids = new Set(provider.models);
    if (provider.id === leadId && selectedModel) ids.add(selectedModel);
    const providerText = (provider.name + " " + provider.id).toLowerCase();
    if (provider.kind === "cli" && (!filter || auto || words.every((word) => providerText.includes(word)))) {
      options.push({ provider });
    }
    for (const model of ids) {
      const text = providerText + " " + model.toLowerCase();
      if (!filter || words.every((word) => text.includes(word))) options.push({ provider, model });
    }
  }
  if (!filter) return options;

  // A full ID must win over partial matches when the user presses Enter.
  const rank = ({ model, provider }: ModelOption) => {
    const priority = model?.toLowerCase() === filter ? 0 : !model ? 2 : 4;
    return priority + Number(provider.id !== preview.id);
  };
  options.sort((a, b) => rank(a) - rank(b));
  // A provider may accept an alias that is also a prefix of another model's ID.
  if (preview.kind === "cli" && cliModelId(input) && !auto &&
    !options.some(({ model }) => !model || model.toLowerCase() === filter)) {
    options.push({ provider: preview, model: input, custom: true });
  }
  return options;
}
