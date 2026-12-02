import { describe, expect, it } from "vitest";
import { fromHash, toHash, type Selection } from "./bookmark";

describe("bookmarks", () => {
  it.each<Selection>([
    { kind: "station", id: "940GZZLUKSX" },
    { kind: "train", id: "northern/070" },
    { kind: "train", id: "hammersmith-city/2 14" },
    { kind: "train", id: "circle/50%#?" },
  ])("come back as they went in: %j", (selection) => {
    expect(fromHash(toHash(selection))).toEqual(selection);
  });

  it("are written plainly", () => {
    expect(toHash({ kind: "train", id: "northern/070" })).toBe(
      "#train/northern/070",
    );
    expect(toHash(undefined)).toBe("");
  });

  it.each(["", "#", "#train", "#train/", "#bus/12", "#station/%E0%A4%A"])(
    "make nothing of %j",
    (hash) => {
      expect(fromHash(hash)).toBeUndefined();
    },
  );
});
