import { Schema } from "effect";
import { describe, expect, test } from "vitest";
import { configSchema, field, SecretAnnotationId } from "../src/index.ts";

const decode = (schema: Schema.Codec<any, any>, value: unknown) => Schema.decodeUnknownSync(schema)(value);

describe("field", () => {
  test("a config mixes fields and plain defaults: a default fills in, an optional one stays out, and a required one must be given", () => {
    const schema = configSchema({
      limit: 3,
      dir: field.text({ default: "notes", title: "Folder" }),
      token: field.text({ optional: true, secret: true }),
      ask: field.list(field.text(), { default: ["bash"] }),
    });
    const first = decode(schema, {});
    expect(first).toEqual({ limit: 3, dir: "notes", ask: ["bash"] });
    expect(Object.hasOwn(first, "token")).toBe(false);
    // Each decode gets its own copy of a default.
    first.ask.push("changed");
    expect(decode(schema, {}).ask).toEqual(["bash"]);
    expect(decode(schema, { token: "t", dir: "elsewhere" })).toMatchObject({ token: "t", dir: "elsewhere" });

    expect(() => decode(configSchema({ gateway: field.text() }), {})).toThrow();
  });

  test("a nested object holding a field decodes from nothing, each field to its own default", () => {
    const schema = configSchema({ server: { port: field.number({ default: 80, integer: true }), host: "localhost" } });
    expect(decode(schema, {})).toEqual({ server: { port: 80, host: "localhost" } });
    expect(decode(schema, { server: { port: 8080 } })).toEqual({ server: { port: 8080, host: "localhost" } });
  });

  test("checks what a field says: whole numbers in bounds, one of the choices, a list's items", () => {
    const schema = field.object({
      count: field.number({ integer: true, min: 1, max: 10 }),
      mode: field.choice(["ask", "allow"]),
      tags: field.list(field.text(), { optional: true }),
    });
    expect(decode(schema, { count: 3, mode: "ask" })).toEqual({ count: 3, mode: "ask" });
    expect(() => decode(schema, { count: 2.5, mode: "ask" })).toThrow();
    expect(() => decode(schema, { count: 0, mode: "ask" })).toThrow();
    expect(() => decode(schema, { count: 11, mode: "ask" })).toThrow();
    expect(() => decode(schema, { count: 3, mode: "deny" })).toThrow();
    expect(() => decode(schema, { count: 3, mode: "ask", tags: [1] })).toThrow();
    expect(() => decode(schema, { count: Number.NaN, mode: "ask" })).toThrow();
  });

  test("refuses a default its own field does not allow, when the plugin loads rather than when it reads its config", () => {
    expect(() => field.number({ default: 0, min: 1 })).toThrow(/default, 0, is not a value the field allows/);
    expect(() => field.number({ default: 1.5, integer: true })).toThrow(TypeError);
    expect(() => field.choice(["ask", "allow"], { default: "deny" as "ask" })).toThrow(TypeError);
    expect(() => field.list(field.number(), { default: [Number.POSITIVE_INFINITY] })).toThrow(TypeError);
    expect(decode(field.number({ default: 1, min: 1 }), undefined)).toBe(1);
  });

  test("says its title, description, and secrecy where the settings form and the model read them", () => {
    const token = field.text({ optional: true, secret: true, title: "Token", description: "The gateway's token" });
    const annotations = { ...token.ast.annotations, ...token.ast.context?.annotations } as Record<PropertyKey, unknown>;
    expect(annotations).toMatchObject({ title: "Token", description: "The gateway's token" });
    expect(annotations[SecretAnnotationId]).toBe(true);

    const input = field.object({
      action: field.choice(["add", "done"], { description: "What to do" }),
      id: field.number({ optional: true, integer: true, description: "The item's id" }),
    });
    const document = Schema.toJsonSchemaDocument(input).schema as {
      readonly properties: Record<string, { readonly description?: string }>;
      readonly required?: readonly string[];
    };
    expect(document.required).toEqual(["action"]);
    expect(document.properties["action"]?.description).toBe("What to do");
    expect(document.properties["id"]?.description).toBe("The item's id");
  });

  test("json takes any value, with or without a JSON Schema to show (the tool registry's tests show it)", () => {
    expect(decode(field.json(), { anything: [1, "two"] })).toEqual({ anything: [1, "two"] });
    expect(decode(field.json({ schema: { type: "object" } }), "not checked")).toBe("not checked");
  });
});
