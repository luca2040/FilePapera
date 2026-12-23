import { beforeAll, describe, expect, it } from "vitest";
import { getGlobal, loadScript } from "./helpers/load.js";

beforeAll(() => {
  loadScript("index/utils/constants.js");
});

describe("MD_LANGUAGES", () => {
  it("contains python with .py extension", () => {
    const MD_LANGUAGES = getGlobal("MD_LANGUAGES");
    const py = MD_LANGUAGES.find((l) => l.lang === "python");
    expect(py.ext).toContain("py");
  });

  it("contains dockerfile matched by filename", () => {
    const MD_LANGUAGES = getGlobal("MD_LANGUAGES");
    const docker = MD_LANGUAGES.find((l) => l.lang === "dockerfile");
    expect(docker.name).toContain("Dockerfile");
  });

  it("covers common languages", () => {
    const MD_LANGUAGES = getGlobal("MD_LANGUAGES");
    const langs = MD_LANGUAGES.map((l) => l.lang);
    for (const expected of ["python", "javascript", "typescript", "markdown", "json", "yaml"]) {
      expect(langs).toContain(expected);
    }
  });
});
