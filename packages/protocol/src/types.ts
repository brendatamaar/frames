import type { Annotation as AnnotationSchema } from "./schema";
/** Retained v1 spike contract. This module emits no runtime imports. */
export type Annotation = typeof AnnotationSchema.Type;
export type CreateAnnotationInput =
  typeof import("./schema").CreateAnnotation.Type;
export type QueueRequest = typeof import("./schema").QueueRequest.Type;
export type QueueResponse = typeof import("./schema").QueueResponse.Type;
export type AnnotationComment =
  typeof import("./schema").AnnotationComment.Type;
export type PendingAnnotation =
  typeof import("./schema").PendingAnnotation.Type;
export type McpListInput = typeof import("./schema").McpListInput.Type;

export type VariantRequest = typeof import("./schema").VariantRequest.Type;
export type VariantResponse = typeof import("./schema").VariantResponse.Type;
export type VariantView = typeof import("./schema").VariantView.Type;
