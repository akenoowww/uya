import { useEffect, useId, useRef, useState } from "react";
import { Group, Loader, Modal, ScrollArea, Stack, Text, TextInput, UnstyledButton } from "@mantine/core";
import { FileCode, MagnifyingGlass } from "@phosphor-icons/react";
import type { RpcCall } from "@ide/protocol";
import { isImeComposing } from "../workbenchStore";

interface Props {
  opened: boolean;
  onClose: () => void;
  root: string | null;
  rpc: RpcCall | undefined;
  onOpenFile: (path: string) => void;
}

export function QuickOpenModal({ opened, onClose, root, rpc, onOpenFile }: Props) {
  const [query, setQuery] = useState("");
  const [files, setFiles] = useState<string[]>([]);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  useEffect(() => {
    if (!opened) {
      setQuery("");
      setSelected(0);
      setLoading(false);
      return;
    }
    if (!root || !rpc) {
      setFiles([]);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    const timer = setTimeout(() => {
      void rpc("workspace.files", { query: query.trim() || undefined, limit: 40, workspacePath: root })
        .then((result) => {
          if (active) {
            setFiles(result);
            setSelected(0);
          }
        })
        .catch(() => {
          if (active) setFiles([]);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 50);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [opened, query, root, rpc]);

  useEffect(() => {
    if (!opened || !files.length) return;
    listRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [opened, selected, files.length]);

  function openSelected(path: string | undefined) {
    if (!path) return;
    onOpenFile(path);
    onClose();
  }

  const activeDescendantId = files.length > 0 ? `${listboxId}-option-${selected}` : undefined;

  return (
    <Modal.Root opened={opened} onClose={onClose} padding="xs" size={520} yOffset="14vh" centered={false}>
      <Modal.Overlay />
      <Modal.Content aria-label="Быстрое открытие файла">
        <Modal.Body>
          <TextInput
            autoFocus
            size="sm"
            role="combobox"
            aria-label="Поиск файла по имени"
            aria-autocomplete="list"
            aria-expanded={files.length > 0}
            aria-controls={listboxId}
            aria-activedescendant={activeDescendantId}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            placeholder={root ? "Открыть файл по имени…" : "Сначала откройте папку проекта"}
            leftSection={<MagnifyingGlass size={15} aria-hidden="true" />}
            spellCheck={false}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if (event.key === "ArrowDown" && files.length) {
                event.preventDefault();
                setSelected((current) => (current + 1) % files.length);
              } else if (event.key === "ArrowUp" && files.length) {
                event.preventDefault();
                setSelected((current) => (current - 1 + files.length) % files.length);
              } else if (event.key === "Enter") {
                event.preventDefault();
                openSelected(files[selected]);
              }
            }}
          />
          <ScrollArea.Autosize mah={320} mt="xs" type="auto">
            {files.length ? (
              <Stack ref={listRef} id={listboxId} gap={2} role="listbox" aria-label="Файлы проекта">
                {files.map((path, index) => {
                  const name = path.split("/").at(-1) ?? path;
                  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
                  return (
                    <UnstyledButton
                      key={path}
                      id={`${listboxId}-option-${index}`}
                      role="option"
                      aria-selected={index === selected}
                      className={`slash-item${index === selected ? " selected" : ""}`}
                      onClick={() => openSelected(path)}
                    >
                      <Group gap={8} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
                        <FileCode size={14} weight="duotone" color="var(--uya-info)" aria-hidden="true" />
                        <Text size="xs" fw={560} truncate="end" style={{ flexShrink: 0 }}>{name}</Text>
                        {dir && <Text size="xs" c="dimmed" truncate="end">{dir}</Text>}
                      </Group>
                    </UnstyledButton>
                  );
                })}
              </Stack>
            ) : loading ? (
              <Group justify="center" gap={6} py="md" role="status">
                <Loader size={12} aria-hidden="true" />
                <Text size="xs" c="dimmed">Поиск файлов…</Text>
              </Group>
            ) : (
              <Text size="xs" c="dimmed" ta="center" py="md">
                {root ? "Подходящие файлы не найдены." : "Откройте папку проекта для поиска файлов."}
              </Text>
            )}
          </ScrollArea.Autosize>
        </Modal.Body>
      </Modal.Content>
    </Modal.Root>
  );
}
