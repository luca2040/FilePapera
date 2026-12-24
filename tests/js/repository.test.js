import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path) => readFileSync(path, "utf8");
const readTranslations = (lang) => JSON.parse(read(`server/flask/app/lang/${lang}.json`));

describe("files that have to be kept the same", () => {
  it.each(["server/config/nginx.conf", "server/config/.env.example"])(
    "the README contains %s",
    (path) => {
      expect(read("README.md")).toContain(read(path).trim());
    }
  );

  it("every language has the same texts", () => {
    const [en, it] = ["en", "it"].map(readTranslations);
    expect(Object.keys(it).sort()).toEqual(Object.keys(en).sort());
    expect(Object.values({ ...en, ...it }).every((text) => text.trim())).toBe(true);
  });
});
