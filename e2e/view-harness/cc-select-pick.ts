import { expect, type Locator } from "@playwright/test";

/** Picks the option whose `value` is `value` the way a user does: open the list (a popover, or the bottom sheet at phone width), click the row. A cc-select has no `selectOption`. */
export async function pickCc(select: Locator, value: string): Promise<void> {
  const label = await select.evaluate((el, v) => {
    const o = Array.from(el.querySelectorAll("option")).find((x) => x.value === v);
    return (o?.label || o?.textContent || "").trim();
  }, value);
  expect(label, `option ${value} exists`).not.toBe("");
  await select.locator(".ccs-trigger").click();
  await select.page().locator(".ccs-pop.is-open .ccs-row, .ccs-sheet .ccs-row").getByText(label, { exact: true }).click();
}

/** A cc-select's current value, for `expect.poll` (Playwright's toHaveValue accepts only native fields). */
export const ccValue = (select: Locator): Promise<string> => select.evaluate((el) => (el as unknown as { value: string }).value);
