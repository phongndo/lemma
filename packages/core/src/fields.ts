import { Effect, Schema } from "effect";

/**
 * Marks a config field whose value clients never receive; they learn only whether it is set. `@lemma/contracts`
 * re-exports it, and the Plugins page reads it.
 */
export const SecretAnnotationId: unique symbol = Symbol.for("lemma/config/secret");

/** What any field may say of itself: a settings form shows it, and so does the JSON Schema made of it. */
export interface About {
  readonly title?: string;
  readonly description?: string;
  /** A config field whose value clients never receive, such as a token. */
  readonly secret?: boolean;
}

/** Whether a field may be left out: it then decodes to its `default`, or with `optional` to undefined. */
export type Presence<T> =
  | { readonly default: T; readonly optional?: undefined }
  | { readonly optional: true; readonly default?: undefined }
  | { readonly default?: undefined; readonly optional?: false };

/** The options of a field of type `T`. */
export type FieldOptions<T> = About & Presence<T>;

/** The Schema a field is: `S`, optional, or decoding to its default when left out. */
export type Field<S extends Schema.Top, O> = O extends { readonly optional: true }
  ? Schema.optional<S>
  : O extends { readonly default: unknown }
    ? Schema.withDecodingDefaultType<S>
    : S;

const make = <S extends Schema.Top, O extends FieldOptions<S["Type"]> | undefined>(schema: S, options: O): Field<S, O> => {
  const about = {
    ...(options?.title === undefined ? {} : { title: options.title }),
    ...(options?.description === undefined ? {} : { description: options.description }),
    ...(options?.secret === true ? { [SecretAnnotationId]: true } : {}),
  };
  if (options?.optional === true) return Schema.optional(schema).annotate(about) as unknown as Field<S, O>;
  if (options?.default !== undefined) {
    const value: unknown = options.default;
    // A default is not decoded, so one outside its field's own rules would reach the plugin unchecked: refuse it here.
    if (!Schema.is(schema)(value)) throw new TypeError(`A field's default, ${JSON.stringify(value)}, is not a value the field allows`);
    // A copy each time, so a plugin that changes its config cannot change the default.
    const defaulted = schema.pipe(Schema.withDecodingDefaultType(Effect.sync(() => structuredClone(value) as S["Type"])));
    return defaulted.annotate(about) as unknown as Field<S, O>;
  }
  return schema.annotate(about) as unknown as Field<S, O>;
};

/** A number's bounds, and whether it is whole. */
export interface NumberOptions {
  readonly min?: number;
  readonly max?: number;
  readonly integer?: boolean;
}

/**
 * Fields for a plugin's `config`, and for any input a contract takes as a Schema, written without Effect. Each is a
 * Schema: a config row is checked against it, a settings form draws it, and an input is shown as JSON Schema.
 * A field is required unless it has a `default` (a config's usual case) or is `optional`.
 *
 *   config: { dir: field.text({ default: "notes", title: "Folder" }), limit: 3 },
 *   input: field.object({ action: field.choice(["add", "done"]), id: field.number({ optional: true, integer: true }) }),
 */
export const field = {
  text: <const O extends FieldOptions<string> | undefined = undefined>(options?: O) => make(Schema.String, options as O),
  number: <const O extends (FieldOptions<number> & NumberOptions) | undefined = undefined>(options?: O) => {
    const checks = [
      ...(options?.integer === true ? [Schema.isInt()] : []),
      ...(options?.min === undefined ? [] : [Schema.isGreaterThanOrEqualTo(options.min)]),
      ...(options?.max === undefined ? [] : [Schema.isLessThanOrEqualTo(options.max)]),
    ];
    const [first, ...rest] = checks;
    return make(first === undefined ? Schema.Finite : Schema.Finite.check(first, ...rest), options as O);
  },
  boolean: <const O extends FieldOptions<boolean> | undefined = undefined>(options?: O) => make(Schema.Boolean, options as O),
  /** One of `choices`; the Plugins page draws a select. */
  choice: <const C extends readonly [string, ...string[]], const O extends FieldOptions<C[number]> | undefined = undefined>(choices: C, options?: O) =>
    make(Schema.Literals(choices), options as O),
  /** A list of `of`, a field of its own (`field.text()`); the Plugins page edits a list of text. */
  list: <S extends Schema.Top, const O extends FieldOptions<ReadonlyArray<S["Type"]>> | undefined = undefined>(of: S, options?: O) =>
    make(Schema.Array(of), options as O),
  /** An object of named fields: a whole input, or a nested part of a config. */
  object: <const F extends Schema.Struct.Fields, const O extends FieldOptions<Schema.Struct.Type<F>> | undefined = undefined>(fields: F, options?: O) =>
    make(Schema.Struct(fields), options as O),
  /** Any JSON value; `schema` is the JSON Schema shown for it, as one checked elsewhere comes with. */
  json: <const O extends (FieldOptions<unknown> & { readonly schema?: Readonly<Record<string, unknown>> }) | undefined = undefined>(options?: O) => {
    const shown = options?.schema;
    const schema = shown === undefined ? Schema.Unknown : Schema.Unknown.check(Schema.makeFilter(() => true, { toJsonSchema: () => ({ ...shown }) }));
    return make(schema, options as O);
  },
};
