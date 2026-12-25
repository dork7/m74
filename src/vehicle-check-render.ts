import { copyButton } from "./copy-button";
import { elementFactory } from "./dom";
import type { VehicleRegistration } from "./permits";
import { hasData, lookupErrorMessage, plateCodes, serviceMessage } from "./workspace-permits-view";

/** A reply for the customer when AD Police has no vehicle with the plate details they entered. No identifiers, so it can be saved as a resolution. */
export const vehicleNotFoundReply =
  "We checked your vehicle details with Abu Dhabi Police and found no vehicle registered with the plate details provided. " +
  "Please check the plate number, plate source (emirate), plate colour and plate category against your vehicle registration card, " +
  "then add the vehicle again with these exact details.";

type VehicleOutcome = "found" | "not-found" | "failed";

function outcomeOf(registration: NonNullable<VehicleRegistration["registration"]>): VehicleOutcome {
  if (hasData(registration)) return "found";
  return "error" in registration && registration.error !== "not-found" ? "failed" : "not-found";
}

/** Saves the reply as the resolution for the searched issue and returns its ID. */
export type SaveReply = (resolution: string) => Promise<string>;

/**
 * What the live AD Police lookup says about the vehicles written in the issue, shown at the top of the finder
 * result: a suggested reply card (when a vehicle wasn't found), then the check itself. Registration data stays
 * in this view: it isn't saved and isn't sent to any model.
 */
export function vehicleCheckRenderers(page: Document, { save }: { save: SaveReply }) {
  const element = elementFactory(page);

  function button(label: string, onClick: (target: HTMLButtonElement) => void) {
    const target = element("button", label);
    target.type = "button";
    target.addEventListener("click", () => onClick(target));
    return target;
  }

  async function saveReply(target: HTMLButtonElement, status: HTMLElement) {
    target.disabled = true;
    status.textContent = "Saving…";
    try {
      const id = await save(vehicleNotFoundReply);
      target.textContent = "Saved";
      status.textContent = `Saved as ${id}. The next similar issue will find it.`;
    } catch (error) {
      target.disabled = false;
      status.textContent = error instanceof Error ? error.message : "The resolution could not be saved.";
    }
  }

  /** The reply for a vehicle AD Police has no record of, with Copy and Save this resolution. */
  function replyCard() {
    const card = element("section", undefined, "vehicle-reply");
    card.setAttribute("aria-label", "Suggested reply");
    const { button: copy, status } = copyButton(page, vehicleNotFoundReply);
    const actions = element("div", undefined, "rule-actions");
    actions.append(copy, button("Save this resolution", (target) => void saveReply(target, status)));
    card.append(
      element("h3", "Suggested reply", "finder-outcome suggested"),
      element("blockquote", vehicleNotFoundReply, "finder-resolution"),
      actions,
      status,
    );
    return card;
  }

  function foundBlock(vehicle: VehicleRegistration) {
    return [
      element("h3", "Vehicle found at AD Police", "finder-outcome suggested"),
      element("p", `AD Police has a vehicle registered with ${plateCodes(vehicle)}. The plate details are valid and AD Police answered, so the cause is elsewhere. Open the Vehicle button for the registration.`),
    ];
  }

  function notFoundBlock(vehicle: VehicleRegistration) {
    const registration = vehicle.registration!;
    const nodes: HTMLElement[] = [
      element("h3", "Vehicle not found at AD Police", "finder-outcome not-found"),
      element("p", `The portal checked ${plateCodes(vehicle)} with AD Police. AD Police answered, so the connection to AD Police is working, but it has no vehicle registered with this plate combination: the vehicle details the customer entered are most likely incorrect.`),
    ];
    const message = "data" in registration ? serviceMessage(registration.data) : undefined;
    // The service writes line breaks as markup ("Vehicle not found</br>This vehicle…"); shown as sentences instead.
    if (message) nodes.push(element("p", `AD Police: ${message.replace(/\s*<\/?br\s*\/?>\s*/gi, ". ").replace(/\.\.\s/g, ". ")}`, "hint"));
    return nodes;
  }

  function failedBlock(vehicle: VehicleRegistration) {
    const registration = vehicle.registration!;
    const reason = "error" in registration ? lookupErrorMessage(registration.error) : "";
    return [
      element("h3", "AD Police lookup failed", "finder-outcome conflicting"),
      element("p", `The portal couldn't check ${plateCodes(vehicle)} with AD Police. ${reason} The lookup failed for the portal too, so the connection problem the customer describes may be real. Try again later, and raise it with the integration team if it keeps failing.`),
    ];
  }

  const blocks: Record<VehicleOutcome, (vehicle: VehicleRegistration) => HTMLElement[]> = {
    found: foundBlock, "not-found": notFoundBlock, failed: failedBlock,
  };

  /** The reply card (if any vehicle wasn't found) and the check card, or null while the lookup runs or with no complete plate combination. */
  function vehicleCheckSection(vehicles: VehicleRegistration[] | null): HTMLElement | null {
    const checked = (vehicles ?? []).filter((vehicle) => vehicle.registration !== null);
    if (!checked.length) return null;
    const outcomes = checked.map((vehicle) => outcomeOf(vehicle.registration!));
    const check = element("section", undefined, "vehicle-check");
    check.setAttribute("aria-label", "Vehicle check with AD Police");
    checked.forEach((vehicle, index) => {
      const block = element("div", undefined, "vehicle-check-result");
      block.append(...blocks[outcomes[index]](vehicle));
      check.append(block);
    });
    check.append(element("p", "From the live AD Police lookup. The registration isn't saved and isn't sent to any model.", "hint"));
    const wrapper = element("div", undefined, "vehicle-findings");
    wrapper.id = "finder-vehicle-check";
    wrapper.append(...(outcomes.includes("not-found") ? [replyCard()] : []), check);
    return wrapper;
  }

  return { vehicleCheckSection };
}
