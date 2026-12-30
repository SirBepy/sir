// Filters the picker by name and clicks the sole match, so a bare first-row
// click can never land real claude turns in whatever sorts first (todo 865).
export async function selectProjectRow(name) {
  const search = await $("#project-picker-search");
  await search.waitForExist({ timeout: 10000 });
  await search.setValue(name);

  // Spread first: wdio v9's element array has its own chainable `map`, which
  // returns a thenable Promise.all cannot iterate. Same pattern as
  // multi-account.e2e.js:149.
  const rows = [...(await $$(".project-picker-row"))];
  const names = await Promise.all(
    rows.map((row) => row.$(".project-picker-name").then((el) => el.getText()))
  );
  const idx = names.indexOf(name);
  if (idx === -1) {
    throw new Error(
      `selectProjectRow: no project-picker row named "${name}" after filtering; saw: ${JSON.stringify(names)}`
    );
  }
  await rows[idx].click();
}

// A project's draft goes to Jarvis (draft-subchats.ts: every chat in a project is a Jarvis sub), so the
// specs that need a plain chat with a text reply start it in the "No project" folder instead, whose
// draft opens plain and never routes. The row is told by its path line, since its name is the folder's.
export async function selectNoProjectRow() {
  const search = await $("#project-picker-search");
  await search.waitForExist({ timeout: 10000 });
  await browser.waitUntil(async () => (await $$(".project-picker-row")).length > 0, {
    timeout: 10000,
    timeoutMsg: "the project picker listed no rows",
  });
  const rows = [...(await $$(".project-picker-row"))];
  const paths = await Promise.all(rows.map((row) => row.$(".project-picker-path").then((el) => el.getText())));
  const idx = paths.indexOf("Not tied to any project");
  if (idx === -1) {
    throw new Error(`selectNoProjectRow: no "No project" row in the picker; path lines: ${JSON.stringify(paths)}`);
  }
  await rows[idx].click();
}
