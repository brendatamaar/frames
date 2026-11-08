import { expect, test } from "bun:test";
import { parseCommand } from "./variant-boundary";

test("variant commands parse quotes/escapes as argv without evaluating shell syntax", () => {
  expect(parseCommand("bun run dev -- --port {port}")).toEqual([
    "bun",
    "run",
    "dev",
    "--",
    "--port",
    "{port}",
  ]);
  expect(parseCommand('agent -p "quoted instructions"')).toEqual([
    "agent",
    "-p",
    "quoted instructions",
  ]);
  expect(parseCommand("bun -e 'console.log(\"literal $TOKEN\")' ")).toEqual([
    "bun",
    "-e",
    'console.log("literal $TOKEN")',
  ]);
  expect(parseCommand("agent one\\ two")).toEqual(["agent", "one two"]);
  for (const text of [
    "",
    'agent "unterminated',
    "agent && other",
    "agent | other",
    "agent bad\0arg",
  ])
    expect(() => parseCommand(text)).toThrow();
});
