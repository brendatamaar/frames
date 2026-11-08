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

export const QueueRequestId = Schema.String.check(
  Schema.isPattern(/^q_[0-9]{1,16}_[0-9]{1,16}$/),
).pipe(Schema.brand("QueueRequestId"));
export const AnnotationComment = Schema.String.check(
  Schema.isPattern(/\S/),
  Schema.isMaxLength(10000),
).pipe(Schema.brand("AnnotationComment"));
const QueueEnvelope = { requestId: QueueRequestId };
export const QueueRequest = Schema.Union([
  Schema.Struct({
    ...QueueEnvelope,
    tag: Schema.Literal("annotation/resolve"),
    id: CreateAnnotation.fields.id,
  }),
  Schema.Struct({ ...QueueEnvelope, tag: Schema.Literal("queue/list") }),
  Schema.Struct({
    ...QueueEnvelope,
    tag: Schema.Literal("annotation/edit"),
    id: CreateAnnotation.fields.id,
    comment: AnnotationComment,
  }),
  Schema.Struct({
    ...QueueEnvelope,
    tag: Schema.Literal("annotation/delete"),
    id: CreateAnnotation.fields.id,
  }),
  Schema.Struct({
    ...QueueEnvelope,
    tag: Schema.Literal("queue/reorder"),
    ids: Schema.Array(CreateAnnotation.fields.id),
  }),
]);
export const PendingAnnotation = Schema.Struct({
  ...Annotation.fields,
  id: CreateAnnotation.fields.id,
  status: Schema.Literal("pending"),
});
export const QueueResponse = Schema.Union([
  Schema.Struct({
    tag: Schema.Literal("queue/snapshot"),
    requestId: QueueRequestId,
    annotations: Schema.Array(PendingAnnotation),
    history: Schema.optional(
      Schema.Array(
        Schema.Struct({ ...Annotation.fields, id: CreateAnnotation.fields.id }),
      ),
    ),
  }),
  Schema.Struct({
    tag: Schema.Literal("queue/error"),
    requestId: Schema.optional(QueueRequestId),
    message: Schema.String,
  }),
  Schema.Struct({ tag: Schema.Literal("queue/changed") }),
]);
export const QueueOrder = Schema.Struct({
  version: Schema.Literal(1),
  ids: Schema.Array(CreateAnnotation.fields.id),
});
export const decodeQueueResponse = Schema.decodeUnknownSync(QueueResponse, {
  onExcessProperty: "error",
});

export const McpListInput = Schema.Struct({
  status: Schema.optional(
    Schema.Literals(["pending", "sent", "applied", "resolved", "all"]),
  ),
});
export const McpGetInput = Schema.Struct({ id: CreateAnnotation.fields.id });
export const McpApplyInput = Schema.Struct({ id: CreateAnnotation.fields.id });
export const McpReplyInput = Schema.Struct({
  id: CreateAnnotation.fields.id,
  comment: AnnotationComment,
});
export const McpListResult = Schema.Struct({
  annotations: Schema.Array(Annotation),
});
export const McpAnnotationResult = Schema.Struct({ annotation: Annotation });

export const SentBatch = Schema.Struct({
  ids: Schema.Array(CreateAnnotation.fields.id).check(Schema.isMaxLength(500)),
});

const VariantId = Schema.String.check(Schema.isPattern(/^v_[a-f0-9]{16}$/));
const VariantArg = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096),
  Schema.isPattern(/^[^\0]*$/),
);
const VariantArgv = Schema.Array(VariantArg).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
);
export const VariantRequest = Schema.Union([
  Schema.Struct({
    tag: Schema.Literal("variant/create"),
    label: Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(80)),
    dev: VariantArgv,
    agent: VariantArgv,
  }),
  Schema.Struct({
    tag: Schema.Literals(["variant/pick", "variant/discard"]),
    id: VariantId,
  }),
]);
const VariantBase = { id: VariantId, label: Schema.String };
export const VariantView = Schema.Union([
  Schema.Struct({ ...VariantBase, tag: Schema.Literal("starting") }),
  Schema.Struct({
    ...VariantBase,
    tag: Schema.Literals(["running", "ready"]),
    origin: Schema.String,
  }),
  Schema.Struct({
    ...VariantBase,
    tag: Schema.Literal("failed"),
    reason: Schema.String,
  }),
]);
export const VariantResponse = Schema.Union([
  Schema.Struct({
    tag: Schema.Literal("variants/snapshot"),
    variants: Schema.Array(VariantView),
  }),
  Schema.Struct({
    tag: Schema.Literal("variants/error"),
    message: Schema.String,
  }),
]);
export const decodeVariantResponse = Schema.decodeUnknownSync(VariantResponse, {
  onExcessProperty: "error",
});
