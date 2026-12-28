import { expect, test } from "bun:test";
import { deliverExport } from "./export-delivery";
import { useGlobals } from "@/tests/helpers/globals";

const writes: Array<[string, string | Uint8Array]> = [];

useGlobals(() => ({
  requireNativeModule: () => ({
    writeFileSync(path: string, data: string | Uint8Array) {
      writes.push([path, data]);
    },
  }),
}));

const base = { label: "export_model", overwrite: false };

test("without a path or a content request, it says nothing was saved", () => {
  expect(deliverExport({ ...base, data: "狐" })).toEqual({
    byte_length: 3, wrote_to_path: null, hint: expect.stringContaining("nothing was saved"),
  });
});

test("a saved file is reported by path, without its content", () => {
  writes.length = 0;
  expect(deliverExport({ ...base, data: "{}", path: "/tmp/fox.json" })).toEqual({ byte_length: 2, wrote_to_path: "/tmp/fox.json" });
  expect(writes).toEqual([["/tmp/fox.json", "{}"]]);
});

test("an empty export still counts as saved", () => {
  expect(deliverExport({ ...base, data: "", path: "/tmp/empty.json" })).toEqual({ byte_length: 0, wrote_to_path: "/tmp/empty.json" });
});

test("requested content is limited, and truncation is reported", () => {
  expect(deliverExport({ ...base, data: "0123456789", max_content_length: 10 })).toMatchObject({ content: "0123456789", truncated: false, encoding: "utf-8" });
  expect(deliverExport({ ...base, data: "0123456789", max_content_length: 4 })).toMatchObject({ content: "0123", truncated: true });
});

test("binary content is returned as base64 of exactly the given bytes", () => {
  const data = new Uint8Array([9, 0, 1, 2, 9]).subarray(1, 4);
  const result = deliverExport({ ...base, data, max_content_length: 100 });
  expect(result).toMatchObject({ byte_length: 3, encoding: "base64", truncated: false });
  expect([...Buffer.from(result.content ?? "", "base64")]).toEqual([0, 1, 2]);
});
