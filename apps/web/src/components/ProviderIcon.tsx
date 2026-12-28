import { useMantineContext } from "@mantine/core";
import antigravityIconUrl from "../assets/icons/provider-antigravity.svg";
import claudeIconUrl from "../assets/icons/provider-claude.png";
import customIconUrl from "../assets/icons/provider-custom.png";
import geminiIconUrl from "../assets/icons/provider-gemini.png";
import kimiIconUrl from "../assets/icons/provider-kimi.png";
import llamaCppIconUrl from "../assets/icons/provider-llamacpp.png";
import lmStudioIconUrl from "../assets/icons/provider-lmstudio.png";
import mlxIconUrl from "../assets/icons/provider-mlx.png";
import ollamaIconUrl from "../assets/icons/provider-ollama.png";
import openAiDarkIconUrl from "../assets/icons/provider-openai-dark.svg";
import openAiLightIconUrl from "../assets/icons/provider-openai-light.svg";
import openCodeIconUrl from "../assets/icons/provider-opencode.png";
import qwenIconUrl from "../assets/icons/provider-qwen.png";
import uyaMarkUrl from "../assets/uya-mark.svg";

const PROVIDER_ICONS: ReadonlyMap<string, string> = new Map([
  ["antigravity", antigravityIconUrl],
  ["claude", claudeIconUrl],
  ["codex", openAiLightIconUrl],
  ["custom", customIconUrl],
  ["gemini", geminiIconUrl],
  ["gemini-api", geminiIconUrl],
  ["kimi", kimiIconUrl],
  ["kimi-code", kimiIconUrl],
  ["llamacpp", llamaCppIconUrl],
  ["lmstudio", lmStudioIconUrl],
  ["mlx", mlxIconUrl],
  ["ollama", ollamaIconUrl],
  ["opencode", openCodeIconUrl],
  ["qwen", qwenIconUrl],
]);

const PROVIDER_ICON_STYLES = `
  .provider-icon {
    display: inline-block;
    flex: none;
    object-fit: contain;
    vertical-align: middle;
  }

  .provider-icon--framed {
    box-sizing: content-box;
    min-width: var(--provider-emblem-size, 0px);
    min-height: var(--provider-emblem-size, 0px);
    padding: var(--provider-emblem-padding, 3px);
    border: 1px solid var(--uya-border-default);
    border-radius: 25%;
    background: var(--uya-bg-control);
  }

  .provider-icon--kimi-light,
  :root[data-mantine-color-scheme="light"] .provider-icon[data-provider="kimi"],
  :root[data-mantine-color-scheme="light"] .provider-icon[data-provider="kimi-code"] {
    filter: brightness(0.58) contrast(1.42) saturate(1.55);
  }

  .provider-icon--framed[data-provider="kimi"],
  .provider-icon--framed[data-provider="kimi-code"] {
    border-color: color-mix(in oklab, var(--uya-info) 32%, var(--uya-border-default));
  }

  .empty-emblem:has(> .provider-icon--framed) {
    /* Size the RunPane emblem in layout instead of scaling its raster image. */
    transform: none;
    --provider-emblem-size: 36px;
    --provider-emblem-padding: 5px;
  }
`;

export function ProviderIcon({
  providerId,
  size = 14,
  framed = true,
}: {
  providerId?: string;
  size?: number;
  framed?: boolean;
}) {
  const { colorScheme } = useMantineContext();
  const normalizedId = providerId?.trim().toLowerCase() || "custom";
  const isKimi = normalizedId === "kimi" || normalizedId === "kimi-code";
  const src = normalizedId === "codex" && colorScheme === "dark"
    ? openAiDarkIconUrl
    : PROVIDER_ICONS.get(normalizedId) ?? customIconUrl;
  const className = [
    "provider-icon",
    framed ? "provider-icon--framed" : "",
    isKimi && colorScheme !== "dark" ? "provider-icon--kimi-light" : "",
  ].filter(Boolean).join(" ");

  return (
    <>
      <style href="uya-provider-icon" precedence="default">{PROVIDER_ICON_STYLES}</style>
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        data-provider={normalizedId}
        className={className}
        draggable={false}
        aria-hidden="true"
      />
    </>
  );
}

export function UyaBrandMark({ size = 28 }: { size?: number }) {
  return (
    <img
      src={uyaMarkUrl}
      alt=""
      width={size}
      height={size}
      className="brand-image"
      style={{ inlineSize: size, blockSize: size }}
      draggable={false}
    />
  );
}
