import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";

describe("WeaponMetaDashboard component code quality", () => {
  it("does not contain any text emoji characters and uses SVG icons", () => {
    const code = readFileSync("components/meta/WeaponMetaDashboard.tsx", "utf8");
    const emojiRegex = /[\u{1F300}-\u{1F9FF}]|[\u{2600}-\u{26FF}]/gu;
    expect(code.match(emojiRegex)).toBeNull();
    expect(code).toContain("lucide-react");
  });

  it("does not create a nested page scroller and keeps mobile meta gestures scrollable", () => {
    const weaponsPage = readFileSync("app/weapons/WeaponsClient.tsx", "utf8");
    const code = readFileSync("components/meta/WeaponMetaDashboard.tsx", "utf8");
    const globals = readFileSync("app/globals.css", "utf8");

    expect(weaponsPage).not.toContain("overflow-y-auto w-full safe-top safe-bottom");
    expect(code).toContain('touchAction: "pan-y"');
    expect(globals).toContain(".weapon-meta-chart *");
  });
});
