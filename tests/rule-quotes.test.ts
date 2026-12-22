import { expect, it } from "vitest";
import { hasUnclearQuotes, hideLongQuotes, ownWords, quotedPassages } from "../src/server/rule-quotes";

const long = "Please review your PoD card details carefully. ".repeat(24).trim();

it("reads each quoted passage whole, including quotes and apostrophes inside it", () => {
  for (const [text, passages] of [
    ['If no card is found, say "Sorry. Apply." Otherwise say “Wait.”', ["Sorry. Apply.", "Wait."]],
    ["Reply “Select “Renew”, then wait.”", ["Select “Renew”, then wait."]],
    ['Reply “Select "Renew", then wait.”', ['Select "Renew", then wait.']],
    ['Say "Select "Renew" to continue."', ['Select "Renew" to continue.']],
    ["Say 'We couldn't find a card.'", ["We couldn't find a card."]],
    ["Say ‘We couldn’t find a card.’", ["We couldn’t find a card."]],
    ["Say «Renew it.»", ["Renew it."]],
    ["If the customer's card isn't found, tell them where the customers' centre is.", []],
  ] as const) {
    expect(quotedPassages(text), text).toEqual(passages);
    expect(hasUnclearQuotes(text), text).toBe(false);
  }
});

it("reports quotation marks that don't show where a reply ends", () => {
  for (const text of [
    'Say "Renew it.', "Reply “Press ” to continue.”", "Say 'Check your customers' cards today.'", "Reply “Use the “Renew button.”", 'Say "The 5" card is ready."',
  ]) expect(hasUnclearQuotes(text), text).toBe(true);
});

it("gives the passage's own words for a copy of the whole passage only", () => {
  expect(ownWords("we couldn't  find a card.", ["We couldn’t find a card."])).toBe("We couldn’t find a card.");
  expect(ownWords(long.slice(47), [long])).toBeNull();
  expect(ownWords("Apply.", ["Sorry. Apply."])).toBeNull();
  expect(ownWords("", [long])).toBeNull();
});

it("lets only a named placeholder become a catalogue field", () => {
  const passage = "Expired on [expiry date]. Call [PHONE].";
  expect(ownWords("Expired on {pod.expiryDate}. Call [PHONE].", [passage])).toBe("Expired on {pod.expiryDate}. Call [PHONE].");
  expect(ownWords(passage, [passage])).toBe(passage);
  for (const changed of [
    "Expired on. Call [PHONE].", "Expired on {pod.expiryDate}. Call {pod.expiryDate}.", "Expired on {pod.expiryDate}. Call [EMAIL].",
    "Expired on {pod.expiryDate}. Call.", "Expired on [another date]. Call [PHONE].",
  ]) expect(ownWords(changed, [passage]), changed).toBeNull();
  expect(ownWords("Expired on {permit.expiryDate}.", ["Expired on {pod.expiryDate}."])).toBeNull();
});

it("hides long quoted text from the model, keeps placeholders visible, and puts the exact words back", () => {
  const text = `If no card is found, say "No card." If it expired, say “${long} It expired on [expiry date]. ${long}”`;
  const hidden = hideLongQuotes(text);
  expect(hidden.text).toBe('If no card is found, say "No card." If it expired, say “[QUOTED TEXT 1] [expiry date][QUOTED TEXT 2]”');
  expect(hidden.restore(hidden.text)).toBe(text);
  expect(hidden.restore("[QUOTED TEXT 9]")).toBe("[QUOTED TEXT 9]");
  const short = 'Say "No card."';
  expect(hideLongQuotes(short)).toMatchObject({ text: short, isHidden: false });
});
