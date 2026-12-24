// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import markup from "../index.html?raw";

/**
 * E2E case A15: `.account { display: flex }` beat the user-agent `[hidden] { display: none }`, so a dead
 * Sign out button showed to every signed-out visitor. jsdom does not apply author `display` rules to
 * computed style, so these tests read the real stylesheet through the CSSOM instead.
 */
// Vitest stubs CSS imports (even ?raw), so the stylesheet is read from disk (tests run from the repo root).
const styles = readFileSync("src/style.css", "utf8");

describe("hidden attribute in the stylesheet", () => {
  let rules;

  beforeEach(() => {
    document.head.innerHTML = `<style>${styles}</style>`;
    document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
    rules = [...document.styleSheets[0].cssRules].filter((rule) => "selectorText" in rule);
  });

  it("has a global [hidden] rule that wins over any class's display", () => {
    const global = rules.find((rule) => rule.selectorText === "[hidden]");
    expect(global?.style.getPropertyValue("display")).toBe("none");
    expect(global?.style.getPropertyPriority("display")).toBe("important");
  });

  it("lets no other rule force display on an element marked hidden in the page", () => {
    const hidden = [...document.body.querySelectorAll("[hidden]")];
    expect(hidden.map((node) => node.id)).toContain("account");
    const forcing = rules.filter((rule) => rule.selectorText !== "[hidden]"
      && rule.style.getPropertyPriority("display") === "important"
      && hidden.some((node) => node.matches(rule.selectorText)));
    expect(forcing.map((rule) => rule.selectorText)).toEqual([]);
  });

  it("styles the account area with display flex, which is why hidden needs the global rule", () => {
    const account = document.querySelector("#account");
    expect(account.hidden).toBe(true);
    const display = rules.filter((rule) => account.matches(rule.selectorText)).map((rule) => rule.style.getPropertyValue("display")).filter(Boolean);
    expect(display).toEqual(["none", "flex"]);
  });
});
