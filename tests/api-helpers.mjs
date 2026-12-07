import { expect } from "vitest";

/** Reads a successful API response, checking the { success: true, data } envelope, and returns data. */
export async function readData(response) {
  const body = await response.json();
  expect(body, `HTTP ${response.status}: ${JSON.stringify(body).slice(0, 200)}`).toMatchObject({ success: true });
  return body.data;
}

/** Reads a failed API response, checking the { success: false, error } envelope, and returns it. */
export async function readError(response) {
  const body = await response.json();
  expect(body).toMatchObject({ success: false, error: expect.any(String) });
  return body;
}
