import { parse } from "svelte/compiler";
import type { ElementSite } from "../core/stamping";
import {
  type SourceParser,
  StampTransformError,
  validateSites,
} from "./parsers";

export const parseSvelte: SourceParser = (module) => {
  const sites: ElementSite[] = [];
  try {
    const ast = parse(module.code, { modern: true, filename: module.file });
    // Traverse only the template fragment. Script/style ASTs cannot introduce sites.
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(visit);
        return;
      }
      if (node === null || typeof node !== "object") return;
      if (
        "type" in node &&
        node.type === "RegularElement" &&
        "name" in node &&
        typeof node.name === "string" &&
        "start" in node &&
        typeof node.start === "number" &&
        "attributes" in node &&
        Array.isArray(node.attributes)
      ) {
        sites.push({
          start: node.start,
          insert: node.start + 1 + node.name.length,
          native: !["script", "style"].includes(node.name),
          stamped: node.attributes.some(
            (attribute: unknown) =>
              attribute !== null &&
              typeof attribute === "object" &&
              "name" in attribute &&
              typeof attribute.name === "string" &&
              attribute.name.startsWith("data-frames-"),
          ),
        });
      }
      for (const value of Object.values(node)) visit(value);
    };
    visit(ast.fragment);
  } catch (error) {
    throw new StampTransformError(
      module.file,
      error instanceof Error ? error.message : String(error),
    );
  }
  return { sites: validateSites(module, sites) };
};
