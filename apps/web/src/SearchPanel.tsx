import { useEffect, useRef, useState } from "react";
import {
  ActionIcon, Alert, Badge, Button, Group, Loader, ScrollArea, Stack, Text, TextInput, UnstyledButton,
} from "@mantine/core";
import { CaretDown, CaretRight, MagnifyingGlass, Paperclip } from "@phosphor-icons/react";
import type { RpcCall, SearchResponse } from "@ide/protocol";
import "./editor.css";

function ruPlural(count: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.trunc(count));
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

interface Props {
  root: string | null;
  api: RpcCall;
  seedQuery?: { query: string; nonce: number } | null;
  onOpenMatch: (path: string, line: number) => void;
  onAttachFiles: (paths: string[]) => void;
  onChooseProject: () => void;
}

export function SearchPanel({ root, api, seedQuery, onOpenMatch, onAttachFiles, onChooseProject }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [glob, setGlob] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const searchIdRef = useRef(0);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (seedQuery?.query) {
      setQuery(seedQuery.query);
      inputRef.current?.focus();
    }
  }, [seedQuery]);

  useEffect(() => {
    if (!root || !query.trim()) {
      setResponse(null);
      setError("");
      setLoading(false);
      return;
    }
    const id = ++searchIdRef.current;
    const timer = setTimeout(() => {
      setLoading(true);
      setError("");
      void api("workspace.search", {
        query: query.trim(),
        caseSensitive,
        wholeWord,
        regex,
        glob: glob.trim() || undefined,
        maxResults: 200,
        workspacePath: root,
      }).then((result) => {
        if (searchIdRef.current === id) {
          setResponse(result);
          setCollapsed({});
        }
      }).catch((reason: unknown) => {
        if (searchIdRef.current === id) {
          setResponse(null);
          setError(reason instanceof Error ? reason.message : "Не удалось выполнить поиск.");
        }
      }).finally(() => {
        if (searchIdRef.current === id) setLoading(false);
      });
    }, 180);
    return () => clearTimeout(timer);
  }, [api, caseSensitive, glob, query, regex, root, wholeWord]);

  return (
    <section className="tool-pane" aria-label="Поиск по коду проекта">
      <header className="tool-heading">
        <h2>Поиск</h2>
        {response && (
          <Badge size="xs" variant="outline" color="gray" ff="monospace">
            {response.engine}
          </Badge>
        )}
      </header>

      {!root ? (
        <Stack align="center" justify="center" gap="xs" flex={1} p="md">
          <MagnifyingGlass size={22} weight="duotone" color="var(--uya-text-muted)" aria-hidden="true" />
          <Button variant="default" size="compact-xs" onClick={onChooseProject}>Открыть папку</Button>
        </Stack>
      ) : (
        <>
          <Stack gap={6} p={8} style={{ borderBottom: "1px solid var(--uya-border-subtle)" }}>
            <TextInput
              ref={inputRef}
              size="xs"
              aria-label="Поиск по коду проекта"
              placeholder="Поиск по проекту…"
              leftSection={<MagnifyingGlass size={13} />}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            <Group gap={4} wrap="nowrap">
              <TextInput
                size="xs"
                style={{ flex: 1, minWidth: 0 }}
                aria-label="Фильтр файлов по шаблону glob"
                placeholder="Фильтр файлов (glob)…"
                value={glob}
                onChange={(event) => setGlob(event.currentTarget.value)}
              />
              <ActionIcon
                size={30}
                variant={caseSensitive ? "light" : "subtle"}
                color={caseSensitive ? "brand" : "gray"}
                aria-label="С учётом регистра"
                aria-pressed={caseSensitive}
                title="С учётом регистра"
                onClick={() => setCaseSensitive((v) => !v)}
              >
                <Text size="xs" fw={700} ff="monospace">Aa</Text>
              </ActionIcon>
              <ActionIcon
                size={30}
                variant={wholeWord ? "light" : "subtle"}
                color={wholeWord ? "brand" : "gray"}
                aria-label="Целое слово"
                aria-pressed={wholeWord}
                title="Целое слово"
                onClick={() => setWholeWord((v) => !v)}
              >
                <Text size="xs" fw={700} ff="monospace">ab</Text>
              </ActionIcon>
              <ActionIcon
                size={30}
                variant={regex ? "light" : "subtle"}
                color={regex ? "brand" : "gray"}
                aria-label="Регулярное выражение"
                aria-pressed={regex}
                title="Регулярное выражение"
                onClick={() => setRegex((v) => !v)}
              >
                <Text size="xs" fw={700} ff="monospace">.*</Text>
              </ActionIcon>
            </Group>
            {response && (
              <Group justify="space-between" gap={6} wrap="nowrap" aria-live="polite">
                <Text size="xs" c="dimmed">
                  {response.totalMatches} {ruPlural(response.totalMatches, "совпадение", "совпадения", "совпадений")} в {response.files.length} {ruPlural(response.files.length, "файле", "файлах", "файлах")}
                  {response.truncated ? " (ограничено)" : ""}
                </Text>
                {response.files.length > 0 && (
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    color="brand"
                    leftSection={<Paperclip size={11} />}
                    onClick={() => onAttachFiles(response.files.slice(0, 10).map((file) => file.path))}
                  >
                    В контекст
                  </Button>
                )}
              </Group>
            )}
          </Stack>

          {error && <Alert color="red" variant="light" m="xs">{error}</Alert>}

          <ScrollArea className="tool-scroll" type="auto">
            <Stack gap={4} p={6}>
              {loading && (
                <Group gap={6} p="xs" role="status">
                  <Loader size={12} />
                  <Text size="xs" c="dimmed">Поиск…</Text>
                </Group>
              )}
              {!loading && response && response.files.length === 0 && (
                <Text size="xs" c="dimmed" ta="center" py="md">Совпадений не найдено.</Text>
              )}
              {response?.files.map((file) => {
                const isClosed = Boolean(collapsed[file.path]);
                return (
                  <div key={file.path} className="search-file-group">
                    <UnstyledButton
                      className="file-row"
                      aria-expanded={!isClosed}
                      onClick={() => setCollapsed((prev) => ({ ...prev, [file.path]: !isClosed }))}
                    >
                      <Group gap={5} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
                        {isClosed ? <CaretRight size={11} weight="bold" /> : <CaretDown size={11} weight="bold" />}
                        <Text size="xs" fw={600} truncate="end" title={file.path}>{file.path}</Text>
                      </Group>
                      <Badge size="xs" variant="light" color="gray" px={5}>{file.matches.length}</Badge>
                    </UnstyledButton>
                    {!isClosed && (
                      <Stack gap={1} pl={12} pt={2}>
                        {file.matches.map((match, idx) => {
                          const before = match.text.slice(0, match.matchStart);
                          const hit = match.text.slice(match.matchStart, match.matchEnd);
                          const after = match.text.slice(match.matchEnd);
                          return (
                            <UnstyledButton
                              key={`${match.line}:${match.column}:${idx}`}
                              className="search-match-row"
                              onClick={() => onOpenMatch(file.path, match.line)}
                              aria-label={`Открыть ${file.path}, строка ${match.line}`}
                            >
                              <Text size="xs" c="dimmed" ff="monospace" w={32} ta="right" style={{ flexShrink: 0 }}>
                                {match.line}
                              </Text>
                              <Text size="xs" ff="monospace" truncate="end" style={{ flex: 1, minWidth: 0 }}>
                                {before}
                                <mark className="search-highlight">{hit}</mark>
                                {after}
                              </Text>
                            </UnstyledButton>
                          );
                        })}
                      </Stack>
                    )}
                  </div>
                );
              })}
            </Stack>
          </ScrollArea>
        </>
      )}
    </section>
  );
}
