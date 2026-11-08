import { expect, test } from "bun:test";
import { run, step } from "../core/connection-policy";
import {
  credentialMatches,
  parseConnectionConfig,
  readCredential,
  sanitizeCredentials,
} from "./connection-boundary";

test("unauthorizedNeverForwards and originIsChecked across all policy combinations", () => {
  for (const access of ["local", "token"] as const)
    for (const matches of [false, true])
      for (const allowed of [false, true]) {
        const input = {
          tag: "Request",
          access,
          credentialMatches: matches,
          originAllowed: allowed,
          hostAllowed: true,
        } as const;
        const state = { tag: "ready" } as const;
        const expected =
          access === "local" || (matches && allowed)
            ? "Forward"
            : "RejectUnauthorized";
        expect(step(state, input)).toEqual([state, [{ tag: expected }]]);
        expect(
          run(state, Array(50).fill(input))[1].every(
            (command) => command.tag === expected,
          ),
        ).toBe(true);
      }
});
test("loopbackDefault, remoteRequiresToken and boundary round trips", () => {
  expect(String(parseConnectionConfig().host)).toBe("127.0.0.1");
  for (const host of [
    "127.0.0.1",
    "127.1.2.3",
    "::1",
    "0.0.0.0",
    "::",
    "192.0.2.1",
  ]) {
    const value = parseConnectionConfig(host, 5173, "a".repeat(32));
    expect(
      parseConnectionConfig(
        value.host,
        value.port,
        value.access.tag === "token" ? value.access.secret : undefined,
      ),
    ).toEqual(value);
  }
  for (const host of ["0.0.0.0", "::", "192.0.2.1", "::ffff:127.0.0.1"])
    expect(() => parseConnectionConfig(host)).toThrow("requires FRAMES_TOKEN");
  for (const host of ["localhost", "", "127.0.0.1.evil", "not-ip"])
    expect(() => parseConnectionConfig(host)).toThrow();
  for (const port of [-1, 65536, 1.5, "80", NaN])
    expect(() => parseConnectionConfig(undefined, port)).toThrow();
  for (const token of ["", "short", "a".repeat(257), " ".repeat(32), 123])
    expect(() => parseConnectionConfig(undefined, undefined, token)).toThrow();
});
test("credentialsStayLocal, constant-time comparison and ambiguous cookie rejection", () => {
  const config = parseConnectionConfig(undefined, undefined, "a".repeat(32));
  if (config.access.tag !== "token") throw new Error("Expected token mode");
  expect(credentialMatches(config.access.secret, config.access.secret)).toBe(
    true,
  );
  for (const candidate of [null, "", "a", "b".repeat(32), "a".repeat(257)])
    expect(credentialMatches(candidate, config.access.secret)).toBe(false);
  const headers = new Headers({
    "x-frames-token": config.access.secret,
    cookie: `app=1; frames_access=${config.access.secret}; other=2`,
    authorization: "Bearer upstream",
  });
  expect(readCredential(headers)).toBe(config.access.secret);
  const clean = sanitizeCredentials(headers);
  expect(clean.get("x-frames-token")).toBeNull();
  expect(clean.get("cookie")).toBe("app=1; other=2");
  expect(clean.get("authorization")).toBe("Bearer upstream");
  expect(
    readCredential(new Headers({ cookie: "frames_access=a; frames_access=b" })),
  ).toBeNull();
});

test("generated authorization sequences preserve unauthorizedNeverForwards with shrinking", () => {
  type RequestInput = Parameters<typeof step>[1];
  const check = (inputs: readonly RequestInput[]) => {
    const [state, commands] = run({ tag: "ready" }, inputs);
    expect(state.tag).toBe("ready");
    for (let i = 0; i < inputs.length; i++) {
      const input = inputs[i];
      if (
        !input.hostAllowed ||
        (input.access === "token" &&
          (!input.credentialMatches || !input.originAllowed))
      )
        expect(commands[i].tag).toBe("RejectUnauthorized");
      else expect(commands[i].tag).toBe("Forward");
    }
  };
  let seed = 314;
  for (let round = 0; round < 200; round++) {
    let inputs = Array.from({ length: 50 }, (): RequestInput => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return {
        tag: "Request",
        access: seed & 1 ? "local" : "token",
        credentialMatches: !!(seed & 2),
        originAllowed: !!(seed & 4),
        hostAllowed: !!(seed & 8),
      };
    });
    try {
      check(inputs);
    } catch {
      for (let i = inputs.length - 1; i >= 0; i--) {
        const smaller = inputs.filter((_, index) => index !== i);
        try {
          check(smaller);
        } catch {
          inputs = smaller;
        }
      }
      check(inputs);
    }
  }
});
