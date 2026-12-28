import { HintTooltip } from "../components/Tooltip";
import { useEffect, useRef, useState } from "react";
import { ActionIcon, Button, Popover, Text } from "@mantine/core";
import { Microphone, Stop } from "@phosphor-icons/react";
import { isMac } from "../shortcuts";
import { useWorkbench, useWorkbenchState } from "../workbenchContext";
import { getPreferences, languages } from "./runtime";

interface Recognition {
  lang: string;
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
  start(): void;
  stop(): void;
  abort(): void;
}
type Recognizer = new () => Recognition;
export function speechRecognition() {
  const host = globalThis as typeof globalThis & { SpeechRecognition?: Recognizer; webkitSpeechRecognition?: Recognizer };
  return host.SpeechRecognition ?? host.webkitSpeechRecognition;
}

export function VoiceInput() {
  const { store } = useWorkbench();
  const thread = useWorkbenchState((state) => state.activeConversationId);
  const workspace = useWorkbenchState((state) => state.workspace?.path);
  const [opened, setOpened] = useState(false);
  const [active, setActive] = useState(false);
  const [error, setError] = useState("");
  const listening = useRef<Recognition | null>(null);
  const Engine = speechRecognition();
  const language = getPreferences().language;
  useEffect(() => {
    setActive(false);
    setOpened(false);
    return () => {
      const current = listening.current;
      listening.current = null;
      current?.abort();
    };
  }, [thread, workspace]);
  const focus = () => requestAnimationFrame(() => document.getElementById("prompt-input")?.focus());

  function start() {
    if (!Engine || listening.current) return;
    setError("");
    try {
      const engine = new Engine();
      listening.current = engine;
      engine.lang = language;
      engine.onresult = (event) => {
        if (listening.current !== engine || store.getState().activeConversationId !== thread
          || store.getState().workspace?.path !== workspace) return;
        const text = Array.from(event.results, (result) => result[0]?.transcript ?? "").join(" ").trim();
        if (!text) return;
        store.setState(({ composer }) => ({ composer: composer + (composer && !/\s$/.test(composer) ? " " : "") + text }));
        focus();
      };
      engine.onerror = ({ error }) => {
        if (listening.current !== engine) return;
        setError(error === "not-allowed" ? "Нет доступа к микрофону." : "Не удалось распознать речь.");
        setOpened(true);
      };
      engine.onend = () => {
        if (listening.current === engine) { listening.current = null; setActive(false); }
      };
      engine.start();
      setActive(true);
      setOpened(false);
    } catch {
      listening.current = null;
      setError("Не удалось запустить микрофон.");
    }
  }

  return <Popover opened={opened} onChange={setOpened} position="top" shadow="md" width={280} withinPortal>
    <Popover.Target>
      <HintTooltip side="top" label={active ? "Остановить диктовку" : "Диктовка"}>
        <ActionIcon
          type="button"
          size={28}
          className="quiet-icon-btn"
          variant={active ? "light" : "subtle"}
          color={active ? "red" : "gray"}
          aria-label={active ? "Остановить диктовку" : "Диктовка"}
          onClick={() => active ? listening.current?.stop() : setOpened(!opened)}
        >
          {active ? <Stop size={15} weight="fill" /> : <Microphone size={17} />}
        </ActionIcon>
      </HintTooltip>
    </Popover.Target>
    <Popover.Dropdown>
      {error && <Text size="xs" c="red" role="alert" mb="xs">{error}</Text>}
      {Engine && <>
        <Text size="xs" mb="xs">Текст попадёт в черновик. Система может передавать звук в облако для распознавания.</Text>
        <Button size="xs" color="ink" fullWidth onClick={start}>Начать диктовку · {languages[language]}</Button>
      </>}
      <Text size="xs" c="dimmed" mt={Engine ? "xs" : 0}>{isMac ? "Для системной диктовки нажмите клавишу микрофона в поле ввода." :
        "Для системной диктовки в Windows нажмите Win + H в поле ввода."}</Text>
      <Button variant="subtle" color="gray" size="compact-xs" mt={5} onClick={() => { setOpened(false); focus(); }}>Перейти к вводу</Button>
    </Popover.Dropdown>
  </Popover>;
}
