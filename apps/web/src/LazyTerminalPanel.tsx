import { lazy, Suspense, type ComponentProps } from "react";
import { Center, Loader } from "@mantine/core";

const Terminal = lazy(() => import("./TerminalPanel").then(({ TerminalPanel }) => ({ default: TerminalPanel })));

export function TerminalPanel(props: ComponentProps<typeof Terminal>) {
  return <Suspense fallback={<Center h="100%" role="status" aria-label="Загрузка терминала"><Loader size="sm" /></Center>}>
    <Terminal {...props} />
  </Suspense>;
}
