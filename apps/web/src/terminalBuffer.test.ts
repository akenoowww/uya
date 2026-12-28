import { expect, test } from "bun:test";
import { terminalInput } from "./terminalBuffer";

test("ConPTY's early cursor report reaches the correct session before keyboard input", async () => {
  const packets: string[] = [];
  const drain = Promise.withResolvers<void>();
  const input = terminalInput(async (id, text) => {
    packets.push(id + ":" + text);
    if (packets.length === 1) await drain.promise;
  }, (error) => { throw error; });
  input.write("\x1b[1;1R");
  expect(packets).toEqual([]);
  input.start("0");
  input.start("1");
  input.write("a");
  await Bun.sleep(0);
  expect(packets).toEqual(["0:\x1b[1;1R"]);
  drain.resolve();
  await Bun.sleep(0);
  expect(packets).toEqual(["0:\x1b[1;1R", "0:a"]);
  input.write("discard");
  input.end();
  await Bun.sleep(0);
  expect(packets).toHaveLength(2);
});

test("cancelled or failed terminal startup discards queued input and late responses", async () => {
  const packets: string[] = [];
  const input = terminalInput(async (_, text) => { packets.push(text); }, (error) => { throw error; });
  input.write("before");
  input.end();
  input.start("late");
  input.write("after");
  await Bun.sleep(0);
  expect(packets).toEqual([]);
});
