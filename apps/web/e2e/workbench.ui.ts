import { expect, test as base, type Locator } from "@playwright/test";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";

const dist = resolve(import.meta.dirname, "../dist");
const origin = "http://127.0.0.1:1420";
const test = base.extend<{ app: { button: (name: string) => Locator; project: string } }>({
  app: async ({ page, browserName }, use) => {
    const token = randomUUID().replaceAll("-", "");
    const child = spawn("bun", ["--no-env-file", resolve(import.meta.dirname, "../../../packages/core/ui-fixture.ts")], {
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NO_PROXY: "127.0.0.1",
        TEMP: tmpdir(), TMP: tmpdir(), TMPDIR: tmpdir(),
      },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const done = once(child, "exit");
    const ready = once(createInterface({ input: child.stdout }), "line");
    child.stdin.write(token + "\n");
    try {
      const [line] = await Promise.race([ready, done]);
      if (typeof line !== "string") throw new Error("The UI fixture did not start.");
      const { port, project } = JSON.parse(line);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      if (browserName === "chromium") {
        await page.context().grantPermissions(["local-network-access"], { origin });
      }
      // Serve only built files, without starting or using a developer's Vite server.
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin === "http://127.0.0.1:" + port) return route.continue();
        if (url.origin !== origin) return route.abort();
        const file = resolve(dist, "." + (url.pathname === "/" ? "/index.html" : url.pathname));
        if (!file.startsWith(dist + sep) || !existsSync(file)) return route.fulfill({ status: 404, body: "" });
        return route.fulfill({ path: file });
      });
      await page.addInitScript(({ token, port, project }) => {
        let next = 0;
        const callbacks = new Map();
        Object.assign(window, {
          isTauri: true,
          __TAURI_INTERNALS__: {
            metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
            transformCallback(callback: unknown) { callbacks.set(++next, callback); return next; },
            unregisterCallback(id: number) { callbacks.delete(id); },
            async invoke(command: string, args: { event?: string; handler?: number; request?: { method: string; params: unknown } }) {
              switch (command) {
                case "get_core_connection": return { token, port };
                case "get_app_update_info": return { version: "test", enabled: false };
                case "select_workspace": case "prepare_recent_workspace": return project;
                case "list_recent_workspaces": return [project];
                case "run_control": {
                  const res = await fetch("http://127.0.0.1:" + port + "/rpc", {
                    method: "POST",
                    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
                    body: JSON.stringify({ jsonrpc: "2.0", id: ++next, method: args.request?.method, params: args.request?.params }),
                  });
                  return res.json();
                }
                case "plugin:event|listen":
                  if (args.event === "tauri://close-requested" && args.handler !== undefined) {
                    window.addEventListener("test-close", () => callbacks.get(args.handler)({ event: args.event, id: 1 }));
                  }
                  return ++next;
                case "plugin:window|destroy": document.body.dataset.closed = "yes"; return;
                case "plugin:event|unlisten": case "plugin:window|set_theme":
                case "activate_workspace": case "deactivate_workspace": return;
                default: throw new Error("Unexpected IPC " + command);
              }
            },
          },
          __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
        });
      }, { token, port, project });
      await page.goto(origin);
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      await expect(button("Без проекта")).toBeEnabled();
      await button("Без проекта").click();
      await page.getByRole("menuitem", { name: /Открыть папку/ }).click();
      await expect(page.getByRole("banner").getByRole("button", { name: "sample", exact: true })).toBeEnabled();
      await use({ button, project });
      expect(errors).toEqual([]);
    } finally {
      child.stdin.end();
      await done;
    }
  },
});

test("autopilot shows its full reply and returns to the task without replacing the draft", async ({ page, app }) => {
  const { button } = app;
  const composer = page.getByLabel("Задача для моделей");
  await composer.fill("unsent draft");
  await button("Открыть студию").click();
  await button("Новая задача").click();
  await page.getByPlaceholder("Что нужно сделать?").fill("Check project");
  await button("Сохранить").click();
  await button("Запустить").click();
  await button("Разрешить и запустить").click();
  await expect(page.getByText("Проверьте результат и завершите задачу.")).toBeVisible({ timeout: 12_000 });
  await button("Открыть историю").last().click();
  await expect(page.getByRole("dialog", { name: "История запуска" }).getByRole("paragraph").filter({ hasText: /^Fixture response.*END-OF-RESPONSE/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button("К доске")).toBeVisible();
  await button("Завершить").click();
  await expect(page.getByLabel("Статус", { exact: true })).toHaveValue("done");
  await button("К доске").click();
  await expect(page.getByText("Готово 1 из 1")).toBeVisible();
  await button("Закрыть студию").click();
  await expect(composer).toHaveValue("unsent draft");
  await button("Новый чат").click();
  await expect(composer).toHaveValue("");
  await page.getByRole("complementary", { name: "Проекты и задачи" }).getByRole("button", { name: /unsent draft/ }).click();
  await expect(composer).toHaveValue("unsent draft");
});

test("Studio protects project notes, inspects HTML and restores the folder at minimum size", async ({ page, app }) => {
  const { button } = app;
  await page.setViewportSize({ width: 820, height: 560 });
  await button("Открыть студию").click();
  await button("Память проекта").click();
  const notes = page.getByPlaceholder(/Где лежат/);
  await notes.fill("Keep note");
  await button("Предпросмотр").click();
  await button("Вернуться").click();
  await expect(notes).toHaveValue("Keep note");
  await button("Сохранить").click();
  await expect(page.getByText(/Сохранено/)).toBeVisible();
  await button("Карта проекта").click();
  await expect(page.getByText("main.ts", { exact: true }).first()).toBeVisible();
  await button("Предпросмотр").click();
  const inspect = page.getByRole("group", { name: "Выбор элемента страницы" });
  await inspect.press("ArrowDown");
  await inspect.press("Enter");
  await expect(page.getByText(/Fixture site/).first()).toBeVisible();
  await button("Настройки студии").click();
  const restore = page.getByLabel("Восстанавливать сессию");
  await restore.click({ force: true });
  await expect(restore).toBeChecked();
  await page.reload();
  await expect(page.getByRole("banner").getByRole("button", { name: "sample", exact: true })).toBeEnabled();
  await button("Открыть студию").click();
  await button("Память проекта").click();
  await expect(notes).toHaveValue("Keep note");
});

test("a close request can be cancelled and a clean window can close", async ({ page, app }) => {
  const composer = page.getByLabel("Задача для моделей");
  await composer.fill("draft to keep");
  await expect(app.button("Отправить")).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event("test-close")));
  await app.button("Остаться").click();
  await expect(composer).toHaveValue("draft to keep");
  await expect(page.locator("body")).not.toHaveAttribute("data-closed", "yes");
  await composer.fill("");
  await page.evaluate(() => window.dispatchEvent(new Event("test-close")));
  await expect(page.locator("body")).toHaveAttribute("data-closed", "yes");
});

test("classic splits display an existing Studio task and its saved run", async ({ page, app }) => {
  const { button } = app;
  await button("Открыть студию").click();
  await button("Новая задача").click();
  await page.getByPlaceholder("Что нужно сделать?").fill("Shared board");
  await button("Сохранить").click();
  await button("Закрыть студию").click();
  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByPlaceholder(/Введите команду/);
  await search.fill("classic");
  await page.getByText(/Переключить вид/).click();
  await button("Открыть студию").click();
  await page.getByText("Shared board").click();
  await button("Запустить").click();
  await button("Разрешить и запустить").click();
  await expect(page.getByText("Проверьте результат и завершите задачу.")).toBeVisible({ timeout: 12_000 });
  await button("Открыть историю").last().click();
  await expect(page.getByText("Сохранённый запуск", { exact: true })).toBeVisible();
  await expect(page.getByRole("paragraph").filter({ hasText: /^Fixture response.*END-OF-RESPONSE/ })).toBeVisible();
});

test("Monaco applies only the selected files from an agent patch", async ({ page, app }) => {
  await page.getByLabel("Задача для моделей").fill("PatchJob");
  await app.button("Отправить").click();
  await app.button("Просмотреть изменения перед применением").click();
  await app.button("note.txt").click();
  await page.getByRole("checkbox", { name: /стр\./ }).uncheck();
  await app.button("Скрыть инспектор проекта").click();
  await app.button("Инспектор проекта").click();
  await expect(page.getByRole("checkbox", { name: /стр\./ })).not.toBeChecked();
  await app.button("Применить выбранное").click();
  await expect.poll(() => readFileSync(join(app.project, "lib.ts"), "utf8")).toBe("export const lib = 2;\n");
  expect(existsSync(join(app.project, "note.txt"))).toBe(false);
});

test("an edited proposal can be reopened from the palette and applied as reviewed", async ({ page, app }) => {
  await page.getByLabel("Задача для моделей").fill("PatchJob");
  await app.button("Отправить").click();
  await app.button("Просмотреть изменения перед применением").click();
  const editor = page.locator(".monaco-diff-editor .modified").getByRole("textbox");
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("export const lib = 7;");
  await expect(page.getByText(/Ручные правки/)).toBeVisible();
  await app.button("Скрыть инспектор проекта").click();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByPlaceholder(/Введите команду/).fill("патчу");
  await page.getByText(/Вернуться к патчу/).click();
  await expect(page.getByText(/Ручные правки/)).toBeVisible();
  await app.button("Применить к файлу").click();
  await expect.poll(() => readFileSync(join(app.project, "lib.ts"), "utf8").trim()).toBe("export const lib = 7;");
  expect(existsSync(join(app.project, "note.txt"))).toBe(false);
});

test("a changed source blocks batch writes and keeps the previous draft available for recovery", async ({ page, app }) => {
  await page.getByLabel("Задача для моделей").fill("PatchJob");
  await app.button("Отправить").click();
  await app.button("Просмотреть изменения перед применением").click();
  await page.locator(".monaco-diff-editor .modified").getByRole("textbox").focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("export const lib = 42;");
  await expect(page.getByText(/Ручные правки/)).toBeVisible();
  await app.button("note.txt").click();
  await expect(app.button("Создать файл")).toBeEnabled();
  const file = join(app.project, "lib.ts");
  writeFileSync(file, "export const lib = 3;\n");
  await app.button("Применить выбранное").click();
  await expect(page.getByRole("alert").filter({ hasText: /lib.ts изменился/ })).toBeVisible();
  expect(existsSync(join(app.project, "note.txt"))).toBe(false);
  expect(readFileSync(file, "utf8")).toBe("export const lib = 3;\n");
  await app.button("lib.ts").click();
  await expect(page.getByLabel("Несохранённая версия патча")).toHaveValue(/lib = 42/);
  await app.button("Обновить diff").click();
  await app.button("Отмена").click();
  await expect(page.getByLabel("Несохранённая версия патча")).toHaveValue(/lib = 42/);
});

test("inline diff review comments can be composed and sent to the agent composer", async ({ page, app }) => {
  const composer = page.getByLabel("Задача для моделей");
  await composer.fill("PatchJob");
  await app.button("Отправить").click();
  await app.button("Просмотреть изменения перед применением").click();
  const commentBtn = page.getByRole("button", { name: /^Комментарий к / });
  await expect(commentBtn).toBeEnabled();
  await commentBtn.click();
  const commentInput = page.getByLabel("Текст замечания к diff");
  await expect(commentInput).toBeVisible();
  await commentInput.fill("Проверь имя экспортируемой константы");
  await app.button("Добавить замечание").click();
  await expect(page.getByText("Замечания к diff: 1")).toBeVisible();
  await expect(page.getByText("Проверь имя экспортируемой константы")).toBeVisible();
  await app.button("Отправить 1 замечание агенту").click();
  await expect(page.getByText("Замечания добавлены в чат")).toBeVisible();
  await expect(composer).toHaveValue("Проработай замечание к diff из вложения @review-comments и внеси исправления.");
  await expect(page.getByText("@review-comments", { exact: true })).toBeVisible();
});

test("sidebar pins and filters conversations and /handoff opens a fresh chat with the generated brief", async ({ page, app }) => {
  const composer = page.getByLabel("Задача для моделей");
  await composer.fill("Alpha handoff task");
  await app.button("Отправить").click();
  await expect(page.getByRole("paragraph").filter({ hasText: /^Fixture response.*END-OF-RESPONSE/ })).toBeVisible();

  const sidebar = page.getByRole("complementary", { name: "Проекты и задачи" });
  const threadButton = sidebar.getByRole("button", { name: /Alpha handoff task/ }).first();
  await expect(threadButton).toBeVisible();
  await threadButton.hover();
  await sidebar.getByRole("button", { name: /Действия для чата Alpha handoff task/ }).click();
  await page.getByRole("menuitem", { name: "Закрепить", exact: true }).click();

  await sidebar.getByRole("button", { name: "Важные", exact: true }).click();
  await expect(threadButton).toBeVisible();

  const filterInput = sidebar.getByRole("searchbox", { name: "Фильтр чатов" });
  await filterInput.fill("unrelated-query-xyz");
  await expect(sidebar.getByText("Ничего не найдено")).toBeVisible();
  await sidebar.getByRole("button", { name: "Очистить фильтр чатов", exact: true }).click();
  await expect(threadButton).toBeVisible();
  await sidebar.getByRole("button", { name: "Все", exact: true }).click();

  await composer.fill("/handoff");
  await app.button("Отправить").click();

  const handoffDialog = page.getByRole("dialog", { name: /Передать контекст в новый чат/ });
  await expect(handoffDialog).toBeVisible();
  const briefInput = handoffDialog.getByLabel("Сводка контекста для нового чата");
  await expect(briefInput).toHaveValue(/Alpha handoff task/);
  await expect(briefInput).toHaveValue(/END-OF-RESPONSE/);

  await handoffDialog.getByRole("button", { name: "Вставить в поле ввода", exact: true }).click();
  await expect(handoffDialog).toBeHidden();
  await expect(page.getByRole("banner").getByText("Новый чат", { exact: true })).toBeVisible();
  await expect(composer).toHaveValue(/Продолжаем работу в новом чистом контексте \(Handoff\)/);
  await expect(composer).toHaveValue(/Alpha handoff task/);
});
