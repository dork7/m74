// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import { demoKnowledge, scriptedProvider } from "../src/demo";
import { mountPortal } from "../src/portal";
import { createSupportService } from "../src/support";

describe("portal scaffold", () => {
  let unmount: () => void;

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
    unmount = mountPortal(document, createSupportService(demoKnowledge, scriptedProvider));
  });

  afterEach(() => unmount());

  it("opens customer chat and labels the demo as fictional and non-official", () => {
    expect(document.querySelector("#chat")?.hasAttribute("hidden")).toBe(false);
    expect(document.querySelector("#workspace")?.hasAttribute("hidden")).toBe(true);
    expect(document.querySelector(".demo-notice")?.textContent).toContain("Fictional and non-official");
    expect(document.querySelector("[aria-current=page]")?.textContent).toBe("Customer chat");
  });

  it("fills a sample question, submits it, and adds a scripted reply", async () => {
    const input = document.querySelector<HTMLInputElement>("#chat-message")!;
    const log = document.querySelector("[role=log]")!;
    document.querySelector<HTMLButtonElement>("#sample-questions button")!.click();
    expect(input.value).toBe("How do I check my application status?");
    expect(document.activeElement).toBe(input);

    document.querySelector<HTMLButtonElement>("button[type=submit]")!.click();

    await vi.waitFor(() => expect(log.textContent).toContain("look for its latest status"));
    expect(log.textContent).toContain("How do I check my application status?");
    expect(input.value).toBe("");
  });

  it("rejects a blank message and displays typed markup as literal text", async () => {
    const input = document.querySelector<HTMLInputElement>("#chat-message")!;
    const send = document.querySelector<HTMLButtonElement>("button[type=submit]")!;
    const log = document.querySelector("[role=log]")!;
    input.value = "   ";
    send.click();
    expect(document.querySelector("#chat-feedback")?.textContent).toContain("Enter a sample question");
    expect(log.querySelectorAll(".message")).toHaveLength(1);

    input.value = "<b>Fictional example</b>";
    send.click();
    await vi.waitFor(() => expect(log.textContent).toContain("Try one of the sample questions"));
    expect(log.querySelector(".sent")?.textContent).toContain("<b>Fictional example</b>");
    expect(log.querySelector("b")).toBeNull();
  });

  it("opens the agent workspace and updates the visible diagnostics when a case is selected", () => {
    window.history.replaceState(null, "", "#workspace");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(document.querySelector("#chat")?.hasAttribute("hidden")).toBe(true);
    expect(document.querySelector("#workspace")?.hasAttribute("hidden")).toBe(false);
    expect(document.querySelector("[aria-current=page]")?.textContent).toBe("Agent workspace");
    expect(document.querySelector("#case-id")?.textContent).toBe("DEMO-01");

    const secondCase = document.querySelector<HTMLButtonElement>("[data-case-id=DEMO-02]")!;
    secondCase.click();
    expect(document.querySelector("#case-id")?.textContent).toBe("DEMO-02");
    expect(document.querySelector("#case-observations")?.textContent).toContain("scanned images");
    expect(document.querySelector("#case-next-check")?.textContent).toContain("Open the HTML copy");
    expect(document.querySelector("[aria-pressed=true]")).toBe(secondCase);
  });
});
