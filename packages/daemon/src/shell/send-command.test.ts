import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { annotationForDraft } from "../core/annotation-policy";
import type { ImagePath } from "../core/delivery";
import { AgentGateway, GatewayError } from "./agent-gateway";
import { AgentProcess, AgentProcessError } from "./agent-process";
import { parsePng } from "./annotation-boundary";
import { pngData, sampleDraft } from "./annotation-fixture";
import { CliRuntime } from "./cli-runtime";
import { ArtifactError, DeliveryArtifacts } from "./delivery-artifacts";
import { parseOrigin } from "./proxy-boundary";
import { runSendCommand } from "./send-command";

test("send interpreter Layer contracts release capabilities on success, empty and each boundary failure", async () => {
  const annotation = annotationForDraft(sampleDraft());
  for (const outcome of [
    "preview",
    "agent",
    "empty",
    "connect",
    "list",
    "get",
    "artifact",
    "spawn",
    "exit",
    "sent",
  ] as const) {
    const output: string[] = [],
      errors: string[] = [],
      released: string[] = [];
    let spawns = 0,
      images = 0;
    const fail = () =>
      Effect.fail(new GatewayError({ reason: "gateway unavailable" }));
    const gateway = Layer.succeed(AgentGateway, {
      connect: () =>
        outcome === "connect"
          ? fail()
          : Effect.acquireRelease(
              Effect.succeed({
                call: async () => ({ content: [] }),
                sent: () => (outcome === "sent" ? fail() : Effect.void),
                list:
                  outcome === "list"
                    ? fail()
                    : Effect.succeed(outcome === "empty" ? [] : [annotation]),
                get: () =>
                  outcome === "get"
                    ? fail()
                    : Effect.succeed({ annotation, png: parsePng(pngData) }),
              }),
              () =>
                Effect.sync(() => {
                  released.push("gateway");
                }),
            ),
    });
    const agent = Layer.succeed(AgentProcess, {
      start: () => {
        spawns++;
        return outcome === "spawn"
          ? Effect.fail(new AgentProcessError({ reason: "spawn failed" }))
          : Effect.acquireRelease(
              Effect.succeed({
                exited: Effect.succeed(outcome === "exit" ? 7 : 0),
              }),
              () =>
                Effect.sync(() => {
                  released.push("agent");
                }),
            );
      },
    });
    const artifacts = Layer.succeed(DeliveryArtifacts, {
      save: (context) => {
        images++;
        return outcome === "artifact"
          ? Effect.fail(new ArtifactError({ reason: "artifact failed" }))
          : Effect.succeed({
              annotation: context.annotation,
              imagePath: "/project/image.png" as ImagePath,
            });
      },
    });
    const runtime = Layer.succeed(CliRuntime, {
      out: (message) =>
        Effect.sync(() => {
          output.push(message);
        }),
      error: (message) =>
        Effect.sync(() => {
          errors.push(message);
        }),
      watchStop: Effect.acquireRelease(
        Effect.succeed({ stopped: Effect.never }),
        () =>
          Effect.sync(() => {
            released.push("signals");
          }),
      ),
    });
    const code = await Effect.runPromise(
      runSendCommand(
        parseOrigin("http://localhost:1234"),
        outcome === "preview"
          ? { tag: "preview" }
          : { tag: "agent", argv: ["test-agent"] },
      ).pipe(
        Effect.provide(Layer.mergeAll(gateway, agent, artifacts, runtime)),
      ),
    );
    expect(code).toBe(["preview", "agent", "empty"].includes(outcome) ? 0 : 1);
    expect(errors).toHaveLength(code);
    expect(released).toContain("signals");
    if (outcome !== "connect") expect(released).toContain("gateway");
    if (["agent", "exit", "sent"].includes(outcome))
      expect(released).toContain("agent");
    expect(spawns).toBe(
      ["agent", "spawn", "exit", "sent"].includes(outcome) ? 1 : 0,
    );
    if (outcome === "empty") {
      expect(images).toBe(0);
      expect(output).toEqual(["No pending annotations."]);
    }
    if (outcome === "preview") expect(output[0]).toContain(annotation.comment);
  }
});
