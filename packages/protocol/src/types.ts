import type { Annotation as AnnotationSchema } from "./schema";
/** Retained v1 spike contract. This module emits no runtime imports. */
export type Annotation = typeof AnnotationSchema.Type;
export type CreateAnnotationInput =
  typeof import("./schema").CreateAnnotation.Type;
