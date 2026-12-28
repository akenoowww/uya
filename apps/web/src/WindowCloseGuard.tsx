import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Group, Modal, Stack, Text } from "@mantine/core";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { reviewExit, type ExitReview } from "./exitReview";
import { useTopModal, useWorkbench } from "./workbenchContext";

export function WindowCloseGuard({ installing }: { installing: { current: boolean } }) {
  const { store, core } = useWorkbench();
  const [review, setReview] = useState<ExitReview>();
  const checking = useRef(false);
  useTopModal(Boolean(review));
  const requestClose = useCallback(async (accepted?: ExitReview) => {
    if (checking.current || installing.current) return;
    checking.current = true;
    try {
      const next = await reviewExit(store);
      if (installing.current) return;
      if (next.writing || (Object.keys(next) as (keyof ExitReview)[]).some((key) => next[key] && !accepted?.[key])) {
        setReview(next);
        return;
      }
      await getCurrentWindow().destroy();
    } catch {
      setReview(undefined);
      core.reportError("Не удалось закрыть окно Uya.");
    } finally {
      checking.current = false;
    }
  }, [core, store, installing]);

  useEffect(() => {
    if (!isTauri()) return;
    const registration = getCurrentWindow().onCloseRequested((event) => {
      event.preventDefault();
      void requestClose();
    });
    void registration.catch(() => core.reportError("Не удалось включить проверку изменений при закрытии окна."));
    return () => { void registration.then((unlisten) => unlisten()).catch(() => {}); };
  }, [core, requestClose]);

  if (!review) return null;
  return <Modal opened onClose={() => setReview(undefined)} title="Закрыть Uya?" size="sm" centered zIndex={500}
    closeButtonProps={{ "aria-label": "Вернуться к работе" }}>
    <Stack gap="sm">
      {review.writing ? <Text size="sm">Дождитесь завершения текущей операции, затем закройте окно ещё раз.</Text> : <>
        {review.drafts && <Text size="sm">Несохранённые правки и черновики будут потеряны.</Text>}
        {review.running && <Text size="sm">Работа агентов, автопилота и проверок будет прервана.</Text>}
        {review.terminals && <Text size="sm">Открытые терминальные сеансы завершатся.</Text>}
        {review.unknown && <Text size="sm">Не удалось проверить, есть ли активные задачи. Закрытие остановит их.</Text>}
      </>}
      <Group justify="flex-end" gap="xs">
        <Button variant="default" autoFocus onClick={() => setReview(undefined)}>Остаться</Button>
        {!review.writing && <Button color="red" onClick={() => void requestClose(review)}>Закрыть Uya</Button>}
      </Group>
    </Stack>
  </Modal>;
}
