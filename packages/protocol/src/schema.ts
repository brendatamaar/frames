import { Schema } from "effect";

const Point = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  w: Schema.Number,
  h: Schema.Number,
});
export const Annotation = Schema.Struct({
  version: Schema.Literal(1),
  id: Schema.String,
  status: Schema.Literals(["pending", "sent", "applied", "resolved"]),
  comment: Schema.String,
  route: Schema.String,
  viewport: Schema.Struct({ width: Schema.Number, height: Schema.Number }),
  target: Schema.Struct({
    selector: Schema.String,
    source: Schema.optional(
      Schema.Struct({
        file: Schema.String,
        line: Schema.Number,
        column: Schema.Number,
      }),
    ),
    html: Schema.String,
    styles: Schema.Record(Schema.String, Schema.String),
    box: Point,
  }),
  screenshot: Schema.optional(Schema.String),
  createdAt: Schema.String,
  replies: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      comment: Schema.String,
      createdAt: Schema.String,
    }),
  ),
});
export const annotationJsonSchema = Schema.toJsonSchemaDocument(Annotation);

/** Submission input; annotation v1 on disk remains unchanged. */
export const CreateAnnotation = Schema.Struct({
  version: Annotation.fields.version,
  id: Schema.String.check(Schema.isPattern(/^ann_[a-f0-9]{32}$/)).pipe(
    Schema.brand("AnnotationId"),
  ),
  comment: Annotation.fields.comment,
  route: Annotation.fields.route,
  viewport: Annotation.fields.viewport,
  target: Annotation.fields.target,
  createdAt: Annotation.fields.createdAt,
  screenshotData: Schema.optional(Schema.String),
});
