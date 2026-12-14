import { describe, expect, it } from "vitest";
import { fileNameFrom } from "../src/utils/filename.js";

describe("fileNameFrom", () => {
  it("prefiere la cabecera y limpia rutas", () => {
    expect(
      fileNameFrom("https://x.test/a", 'attachment; filename="../../b.zip"'),
    ).toBe("b.zip");
  });
  it("usa la URL si no hay cabecera", () => {
    expect(fileNameFrom("https://x.test/d/mi%20file.iso?t=1")).toBe(
      "mi file.iso",
    );
    expect(fileNameFrom("https://x.test/")).toBeUndefined();
  });
});
