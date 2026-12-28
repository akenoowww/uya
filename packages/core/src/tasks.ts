import { randomUUID } from "node:crypto";
import type { BoardTask, TaskBoardSnapshot, TaskRpc } from "@ide/protocol";
import { runAutopilot, type TaskServices } from "./tasks-autopilot";
import { RpcError } from "./validation";

type Handlers = { [K in keyof TaskRpc]: (params: TaskRpc[K][0]) => TaskRpc[K][1] };
interface Dependencies extends TaskServices {
  history: {
    readSetting<T>(key: string): T | undefined;
    writeSetting(key: string, value: unknown): void;
  };
  onShutdown?: (callback: () => Promise<void>) => void;
  onWorkspaceChange?: (callback: () => void) => void;
  registerActivity?: (busy: () => boolean) => void;
}

function find(board: TaskBoardSnapshot, id: string, revision?: number) {
  const task = board.tasks.find((t) => t.id === id);
  if (!task) throw new RpcError(-32004, "Задача не найдена.");
  if (revision !== undefined && task.revision !== revision) throw new RpcError(-32009, "Задача изменилась. Откройте её заново.");
  return task;
}

function editable(board: TaskBoardSnapshot, ref: { id: string; revision: number }) {
  const task = find(board, ref.id, ref.revision);
  if (task.outcome === "running") throw new RpcError(-32009, "Сначала остановите автопилот.");
  return task;
}

function checkDependencies(board: TaskBoardSnapshot, task: BoardTask) {
  const pending = [...task.dependsOn];
  const visited = new Set<string>();
  for (const id of pending) {
    if (id === task.id) throw new RpcError(-32602, "Эта связь создаёт цикл зависимостей.");
    if (visited.has(id)) continue;
    visited.add(id);
    const dependency = find(board, id);
    if (task.column !== "todo" && dependency.column !== "done") {
      throw new RpcError(-32009, "Сначала завершите задачу «" + dependency.title + "».");
    }
    pending.push(...dependency.dependsOn);
  }
  if (task.column !== "done" && board.tasks.some((t) => t.dependsOn.includes(task.id) && t.column !== "todo")) {
    throw new RpcError(-32009, "Сначала верните зависимые задачи в очередь.");
  }
}

function touch(task: BoardTask) {
  task.updatedAt = Date.now();
  task.revision++;
}

export function createTaskHandlers(services: Dependencies): Handlers {
  const { history, requireRoot } = services;
  const active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  services.registerActivity?.(() => active.size > 0);
  const key = (root: string) => "task-board:v1:" + root;
  let closing = false;

  function write(root: string, board: TaskBoardSnapshot) {
    board.revision++;
    history.writeSetting(key(root), board);
  }

  function read(root: string) {
    const board = history.readSetting<TaskBoardSnapshot>(key(root)) ?? { revision: 0, tasks: [], templates: [] };
    let interrupted = false;
    for (const task of board.tasks) {
      if (task.outcome !== "running" || active.has(task.id)) continue;
      task.outcome = "cancelled";
      task.column = "review";
      task.message = "Сеанс прерван. Проверьте изменения перед повторным запуском.";
      const step = task.steps.at(-1);
      if (step?.status === "running") Object.assign(step, { status: "cancelled", finishedAt: Date.now() });
      touch(task);
      interrupted = true;
    }
    if (interrupted) write(root, board);
    return board;
  }

  function stopAll(reason: string) {
    for (const job of active.values()) job.controller.abort(new Error(reason));
  }
  services.onWorkspaceChange?.(() => stopAll("Проект сменился. Автопилот остановлен."));
  services.onShutdown?.(async () => {
    closing = true;
    stopAll("Сеанс завершён.");
    await Promise.allSettled([...active.values()].map((job) => job.done));
  });

  return {
    "tasks.list": ({ workspacePath }) => read(requireRoot(workspacePath)),
    "tasks.save": ({ workspacePath, task: draft, previous }) => {
      const root = requireRoot(workspacePath);
      const board = read(root);
      const old = previous && editable(board, previous);
      if (!old && board.tasks.length >= 100) throw new RpcError(-32005, "На доске уже 100 задач.");
      const task: BoardTask = { ...draft, id: old?.id ?? randomUUID(), column: old?.column ?? "todo",
        revision: (old?.revision ?? 0) + 1, updatedAt: Date.now(), steps: old?.steps ?? [],
        message: old?.steps.length ? "Задача изменена после запуска. Проверьте актуальность отчёта." : undefined };
      checkDependencies(board, task);
      if (old) board.tasks[board.tasks.indexOf(old)] = task;
      else board.tasks.unshift(task);
      write(root, board);
      return task;
    },
    "tasks.move": (params) => {
      const root = requireRoot(params.workspacePath);
      const board = read(root);
      const task = editable(board, params);
      task.column = params.column;
      checkDependencies(board, task);
      touch(task);
      write(root, board);
      return task;
    },
    "tasks.delete": (params) => {
      const root = requireRoot(params.workspacePath);
      const board = read(root);
      const task = editable(board, params);
      if (board.tasks.some((t) => t.dependsOn.includes(task.id))) throw new RpcError(-32009, "У задачи есть зависимости. Сначала удалите связи.");
      board.tasks.splice(board.tasks.indexOf(task), 1);
      write(root, board);
      return null;
    },
    "tasks.start": (params) => {
      const root = requireRoot(params.workspacePath);
      const board = read(root);
      const task = editable(board, params);
      if (closing || params.approved !== true || task.column === "done") throw new RpcError(-32009, "Запуск недоступен.");
      if (!task.workflow.providerId) throw new RpcError(-32602, "Выберите исполнителя.");
      if (board.tasks.some((t) => t.outcome === "running" && t.arena?.arenaId === task.arena?.arenaId
        && t.arena?.arenaSlotId === task.arena?.arenaSlotId)) {
        throw new RpcError(-32009, "В этой папке уже работает автопилот. Дождитесь окончания или выберите другую ветку арены.");
      }
      task.column = "doing";
      checkDependencies(board, task);
      task.outcome = "running";
      task.steps = [];
      task.message = undefined;
      touch(task);
      write(root, board);

      // Each update merges only this task. Other cards may change while a provider runs.
      const controller = new AbortController();
      const persist = () => {
        const current = read(root);
        const previous = find(current, task.id, task.revision);
        // The next write must always compare against the last committed revision.
        const next = { ...task };
        touch(next);
        current.tasks[current.tasks.indexOf(previous)] = next;
        write(root, current);
        task.revision = next.revision;
        task.updatedAt = next.updatedAt;
      };
      const done = Promise.resolve().then(() => runAutopilot(services, root, task, controller, persist))
        .catch((error) => {
          if (task.outcome === "running") throw error;
          // One final write retry, never a retry of an agent or a shell command.
          persist();
        })
        .catch((err) => console.error("Task could not be persisted", err))
        .finally(() => active.delete(task.id));
      active.set(task.id, { controller, done });
      return task;
    },
    "tasks.cancel": ({ id, workspacePath }) => {
      const task = find(read(requireRoot(workspacePath)), id);
      active.get(task.id)?.controller.abort(new Error("Остановлено пользователем."));
      return null;
    },
    "tasks.saveTemplate": ({ workspacePath, name, workflow }) => {
      const root = requireRoot(workspacePath);
      const board = read(root);
      if (board.templates.length >= 24) throw new RpcError(-32005, "Можно сохранить до 24 сценариев.");
      if (board.templates.some((w) => w.name.toLowerCase() === name.toLowerCase())) {
        throw new RpcError(-32602, "Сценарий с таким именем уже есть.");
      }
      const template = { id: randomUUID(), name, workflow };
      board.templates.push(template);
      write(root, board);
      return template;
    },
    "tasks.deleteTemplate": ({ workspacePath, id }) => {
      const root = requireRoot(workspacePath);
      const board = read(root);
      board.templates = board.templates.filter((t) => t.id !== id);
      write(root, board);
      return null;
    },
  };
}
