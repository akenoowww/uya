import { useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import type { RefObject } from "react";
import { Button, Group, Stack, Text } from "@mantine/core";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Play, Stop, TerminalWindow } from "@phosphor-icons/react";
import { errorMessage } from "./bridge";
import type { Bridge } from "./bridge";
import { clearTerminalSession, recordTerminalOutput } from "./terminalBuffer";
import { paletteForScheme, resolveColorScheme, subscribeColorScheme, themeTokens } from "./theme";
import type { ResolvedColorScheme } from "./theme";
import "@xterm/xterm/css/xterm.css";

function xtermTheme(scheme: ResolvedColorScheme) {
  const p = paletteForScheme(scheme);
  return {
    background: p.terminalBackground,
    foreground: p.text,
    cursor: p.accent,
    cursorAccent: p.terminalBackground,
    selectionBackground: p.terminalSelection,
    black: p.terminalBlack,
    red: p.terminalRed,
    green: p.terminalGreen,
    yellow: p.terminalYellow,
    blue: p.terminalBlue,
    magenta: p.terminalMagenta,
    cyan: p.terminalCyan,
    white: p.terminalWhite,
  };
}

export interface TerminalControls {
  start: () => void;
  stop: () => void;
  sendCommand: (command: string) => void;
}

export interface TerminalStateSnapshot {
  running: boolean;
  hasStarted: boolean;
  status: string;
}

interface Props {
  bridge: Bridge | null;
  cwd: string | null;
  program?: string;
  args?: string[];
  title: string;
  embedded?: boolean;
  visible?: boolean;
  canRestart?: boolean;
  autoStart?: boolean;
  pendingCommand?: { command: string; nonce: number } | null;
  onConsumedCommand?: (nonce: number) => void;
  controlsRef?: RefObject<TerminalControls | null>;
  onStateChange?: (state: TerminalStateSnapshot) => void;
}

interface Session {
  bridge: Bridge;
  cwd?: string;
  program?: string;
  args?: string[];
}

export function TerminalPanel({
  bridge, cwd, program, args, title, embedded = false, visible = true, canRestart = true, autoStart = true,
  pendingCommand, onConsumedCommand, controlsRef, onStateChange,
}: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const xterm = useRef<Terminal | null>(null);
  const fitVisibleViewport = useRef<(() => void) | null>(null);
  const bufferKey = useId();
  const directoryHint = useId();
  const [session, setSession] = useState<Session | null>(null);
  const [hasStarted, setHasStarted] = useState(false);
  const [status, setStatus] = useState("");
  const autoStartedRef = useRef(false);
  const activeSessionIdRef = useRef<string | null>(null);
  const activeBridgeRef = useRef<Bridge | null>(null);
  const queuedCommandRef = useRef<string | null>(null);

  const running = Boolean(session && !status);

  function dispatchCommand(command: string) {
    const payload = `${command.replace(/\r?\n$/u, "")}\n`;
    if (activeSessionIdRef.current && activeBridgeRef.current && !status) {
      void activeBridgeRef.current.typeTerminal(activeSessionIdRef.current, payload).catch(() => {});
    } else {
      queuedCommandRef.current = payload;
      if ((!session || status) && bridge) startSession();
    }
  }

  function startSession() {
    if (!bridge || !canRestart) return;
    setStatus("");
    setHasStarted(true);
    setSession({ bridge, cwd: cwd ?? undefined, program, args: args && [...args] });
  }

  function stopSession() {
    setSession(null);
    setStatus("Сессия остановлена");
  }

  useImperativeHandle(controlsRef, () => ({
    start: startSession,
    stop: stopSession,
    sendCommand: dispatchCommand,
  }));

  useEffect(() => {
    if (!pendingCommand) return;
    dispatchCommand(pendingCommand.command);
    onConsumedCommand?.(pendingCommand.nonce);
  }, [pendingCommand, onConsumedCommand]);

  useEffect(() => {
    onStateChange?.({ running, hasStarted, status });
  }, [hasStarted, onStateChange, running, status]);

  useEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => {
      fitVisibleViewport.current?.();
      xterm.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [visible]);

  useEffect(() => {
    if (!autoStart || !bridge || autoStartedRef.current) return;
    autoStartedRef.current = true;
    setStatus("");
    setHasStarted(true);
    setSession({ bridge, cwd: cwd ?? undefined, program, args: args && [...args] });
  }, [args, autoStart, bridge, cwd, program]);

  useEffect(() => {
    if (!session || !viewport.current) return;
    const { bridge: activeBridge, ...options } = session;
    const element = viewport.current;
    const theme = themeTokens();
    const terminal = new Terminal({
      cursorBlink: true,
      fontFamily: theme("mono"),
      fontSize: 12,
      lineHeight: 1.3,
      scrollback: 2500,
      theme: xtermTheme(resolveColorScheme()),
    });
    const unsubscribeTheme = subscribeColorScheme(({ resolved }) => {
      terminal.options.theme = xtermTheme(resolved);
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    xterm.current = terminal;
    terminal.open(element);
    const fitViewport = () => {
      if (element.clientWidth && element.clientHeight) fit.fit();
    };
    fitVisibleViewport.current = fitViewport;
    fitViewport();

    let id: string | undefined;
    let disposed = false;
    let finished = false;
    let writes = Promise.resolve();
    const textDecoder = new TextDecoder();
    const observer = new ResizeObserver(fitViewport);
    observer.observe(element);
    const resize = terminal.onResize(({ cols, rows }) => {
      if (id) void activeBridge.resizeTerminal(id, cols, rows).catch(() => {});
    });
    const input = terminal.onData((data) => {
      if (!id) return;
      const sessionId = id;
      writes = writes.then(() => activeBridge.typeTerminal(sessionId, data)).catch((error) => {
        if (!disposed && !finished) setStatus(errorMessage(error));
      });
    });

    void activeBridge.openTerminal({
      ...options, cols: terminal.cols, rows: terminal.rows,
    }, (event) => {
      if (disposed) return;
      if (event.type === "data") {
        const bytes = Uint8Array.from(atob(event.data), (character) => character.charCodeAt(0));
        terminal.write(bytes);
        recordTerminalOutput(bufferKey, title, textDecoder.decode(bytes, { stream: true }), options.cwd ?? null);
      } else {
        finished = true;
        if (activeSessionIdRef.current === id) {
          activeSessionIdRef.current = null;
          activeBridgeRef.current = null;
        }
        id = undefined;
        setStatus(event.code === null ? "Сессия завершена" : `Процесс завершён с кодом ${event.code}`);
      }
    }).then((sessionId) => {
      if (disposed) {
        void activeBridge.closeTerminal(sessionId).catch(() => {});
      } else if (!finished) {
        id = sessionId;
        activeSessionIdRef.current = sessionId;
        activeBridgeRef.current = activeBridge;
        void activeBridge.resizeTerminal(id, terminal.cols, terminal.rows).catch(() => {});
        if (queuedCommandRef.current) {
          const pending = queuedCommandRef.current;
          queuedCommandRef.current = null;
          setTimeout(() => {
            if (!disposed && activeSessionIdRef.current === sessionId) {
              void activeBridge.typeTerminal(sessionId, pending).catch(() => {});
            }
          }, 150);
        }
        if (element.clientWidth && element.clientHeight) terminal.focus();
      }
    }).catch((error) => {
      if (!disposed) setStatus(errorMessage(error));
    });

    return () => {
      disposed = true;
      if (activeSessionIdRef.current === id) {
        activeSessionIdRef.current = null;
        activeBridgeRef.current = null;
      }
      if (id) void activeBridge.closeTerminal(id).catch(() => {});
      clearTerminalSession(bufferKey);
      unsubscribeTheme();
      observer.disconnect();
      resize.dispose();
      input.dispose();
      xterm.current = null;
      fitVisibleViewport.current = null;
      terminal.dispose();
    };
  }, [bufferKey, session, title]);

  return (
    <div className="terminal-panel">
      {!embedded && (
        <div className="panel-toolbar">
          <TerminalWindow size={15} weight="duotone" aria-hidden="true" />
          <strong>{title}</strong>
          <span className="terminal-status" role="status">{status}</span>
          {running && (
            <Button
              size="compact-xs"
              variant="default"
              leftSection={<Stop size={12} weight="fill" aria-hidden="true" />}
              onClick={stopSession}
            >
              Остановить
            </Button>
          )}
          {!running && (
            <Button
              size="compact-xs"
              variant="default"
              disabled={!bridge}
              aria-describedby={session ? undefined : directoryHint}
              leftSection={<Play size={13} weight="fill" aria-hidden="true" />}
              onClick={startSession}
            >
              {hasStarted ? "Перезапустить" : "Запустить"}
            </Button>
          )}
        </div>
      )}
      {embedded && status && session && (
        <Group className="panel-toolbar" gap="xs">
          <Text size="xs" c="dimmed" role="status">{status}</Text>
          {canRestart ? (
            <Button size="compact-xs" variant="default" disabled={!bridge} onClick={startSession}>Перезапустить</Button>
          ) : <Text size="xs" c="dimmed">Для перезапуска вернитесь в исходную рабочую область.</Text>}
        </Group>
      )}
      {session ? <div className="terminal-viewport" ref={viewport} /> : (
        <Stack align="center" justify="center" gap="xs" flex={1} p="lg" ta="center">
          <TerminalWindow size={24} weight="duotone" color="var(--uya-text-muted)" aria-hidden="true" />
          <Text size="sm" fw={600}>Запустите интерактивную сессию</Text>
          <Text id={directoryHint} size="xs" c="dimmed">
            {cwd ? "Запускается в папке проекта с правом записи." : "Запускается в домашней папке."}
          </Text>
          <Button
            size="compact-xs"
            color="ink"
            variant="filled"
            disabled={!bridge}
            leftSection={<Play size={12} weight="fill" aria-hidden="true" />}
            onClick={startSession}
          >
            {hasStarted ? "Перезапустить" : "Запустить"}
          </Button>
        </Stack>
      )}
    </div>
  );
}
