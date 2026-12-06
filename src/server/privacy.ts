const emiratesIdPattern = /(?<!\p{Decimal_Number})(?:784-[0-9]{4}-[0-9]{7}-[0-9]|784[0-9]{12})(?!\p{Decimal_Number})/gu;
const tokenPattern = /\[EMIRATES_ID:[a-p]{32}\]/g;

export function containsEmiratesId(text: string) {
  return text.search(emiratesIdPattern) !== -1;
}

export function createPrivacyBoundary() {
  const encoder = new TextEncoder();
  const key = crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign"]);

  return function forTurn(sessionId: string) {
    const displayValues = new Map<string, string>();

    async function mask(text: string, rememberForDisplay = false): Promise<string> {
      const matches = [...text.matchAll(emiratesIdPattern)];
      if (!matches.length) return text;

      const signingKey = await key;
      const replacements = await Promise.all(matches.map(async ([value]) => {
        const signature = await crypto.subtle.sign(
          "HMAC", signingKey, encoder.encode(JSON.stringify([sessionId, value])),
        );
        // A letters-only token cannot be mistaken for an ID when scanned again.
        const encoded = Array.from(new Uint8Array(signature, 0, 16), (byte) =>
          String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15)),
        ).join("");
        const token = `[EMIRATES_ID:${encoded}]`;
        if (rememberForDisplay) displayValues.set(token, value);
        return token;
      }));

      let index = 0;
      return text.replace(emiratesIdPattern, () => replacements[index++]);
    }

    return {
      maskSubmittedMessage: (text: string) => mask(text, true),
      mask,
      rehydrateForLocalDisplay: (text: string) =>
        text.replace(tokenPattern, (token) => displayValues.get(token) ?? token),
    };
  };
}
