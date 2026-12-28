import { useEffect, useId, useRef, useState } from "react";
import { Group, Loader, Modal, ScrollArea, Stack, Text, TextInput, UnstyledButton } from "@mantine/core";
import { FileCode, MagnifyingGlass } from "@phosphor-icons/react";
import type { RpcCall } from "@ide/protocol";
import { isImeComposing } from "../workbenchStore";

interface PickerProps {
  root: string | null;
  rpc: RpcCall | undefined;
  onOpenFile: (path: string) => void;
  activePath?: string;
  placeholder?: string;
}

export function ProjectFilePicker({ root, rpc, onOpenFile, activePath, placeholder = "Открыть файл по имени…" }: PickerProps) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<{ root: string; query: string; files: string[]; failed?: boolean }>();
  const [selected, setSelected] = useState(0);
  const selection = useRef<HTMLButtonElement>(null);
  const search = query.trim();
  const list = useId();
  // A slow reply for a previous project or query must never be selectable with Enter.
  const result = page && page.root === root && page.query === search && rpc ? page : undefined;
  const waiting = !!root && !!rpc && !result;
  const files = result?.files ?? [];
  const paths = activePath && !search && result ? [activePath, ...files.filter((path) => path !== activePath)] : files;

  useEffect(() => {
    if (!root || !rpc) return;
    let active = true;
    const timer = setTimeout(() => {
      void rpc("workspace.files", { query: search || undefined, limit: 40, workspacePath: root })
        .then((files) => {
          if (active) setPage({ root, query: search, files });
        })
        .catch(() => {
          if (active) setPage({ root, query: search, files: [], failed: true });
        });
    }, 65);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [search, root, rpc]);

  useEffect(() => {
    selection.current?.scrollIntoView({ block: "nearest" });
  }, [selected, result]);

  return (
    <>
      <TextInput
        autoFocus data-autofocus autoComplete="off" aria-label={placeholder}
        size="sm" value={query}
        role="combobox" aria-autocomplete="list" aria-expanded={paths.length > 0} aria-controls={list}
        aria-activedescendant={paths[selected] ? list + "-" + selected : undefined}
        onChange={(event) => { setQuery(event.currentTarget.value); setSelected(0); }}
        placeholder={root ? placeholder : "Сначала откройте папку проекта"}
        leftSection={waiting ? <Loader size={14} aria-hidden="true" /> : <MagnifyingGlass size={15} aria-hidden="true" />}
        spellCheck={false}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return;
          if (event.key === "Enter") {
            event.preventDefault();
            if (paths[selected]) onOpenFile(paths[selected]);
          } else if (paths.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            const direction = event.key === "ArrowDown" ? 1 : -1;
            setSelected((current) => (current + direction + paths.length) % paths.length);
          }
        }}
      />
      <ScrollArea.Autosize mah="min(320px, var(--file-list-height, 42dvh))" mt="xs" type="auto">
        <Stack id={list} gap={2} role="listbox" aria-label="Файлы проекта" aria-busy={waiting}>
          {paths.map((path, index) => {
            const name = path.split("/").at(-1) ?? path;
            const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
            return (
              <UnstyledButton
                key={path} id={list + "-" + index} tabIndex={-1} title={path}
                ref={index === selected ? selection : undefined}
                role="option" aria-selected={index === selected}
                className={`slash-item${index === selected ? " selected" : ""}`}
                onClick={() => onOpenFile(path)}
              >
                <Group gap={8} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
                  <FileCode size={14} weight="duotone" color="var(--uya-info)" style={{ flexShrink: 0 }} aria-hidden="true" />
                  <Text size="xs" fw={560} truncate="end">{name}</Text>
                  {dir && <Text fz="var(--uya-text-2xs)" c="dimmed" truncate="start">{dir}</Text>}
                  {activePath === path && <Text fz="var(--uya-text-2xs)" c="dimmed" ml="auto">Открыт</Text>}
                </Group>
              </UnstyledButton>
            );
          })}
        </Stack>
        {!paths.length && <Text role="status" size="xs" c="dimmed" ta="center" py="sm">
          {!root ? "Откройте папку проекта для поиска файлов." : !rpc ? "Нет соединения с ядром." :
            waiting ? "Поиск файлов…" : result?.failed ? "Не удалось загрузить список файлов." : "Подходящие файлы не найдены."}
        </Text>}
      </ScrollArea.Autosize>
    </>
  );
}

interface Props extends PickerProps {
  opened: boolean;
  onClose: () => void;
}

export function QuickOpenModal({ opened, onClose, root, rpc, onOpenFile }: Props) {
  return (
    <Modal opened={opened} onClose={onClose} withCloseButton={false} padding="xs" size={520} yOffset="14vh"
      aria-label="Быстро открыть файл" centered={false}>
      {opened && <ProjectFilePicker key={root} root={root} rpc={rpc} onOpenFile={(path) => {
        onOpenFile(path);
        onClose();
      }} />}
    </Modal>
  );
}
