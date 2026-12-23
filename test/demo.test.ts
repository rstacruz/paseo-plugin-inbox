// Run: npm test
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fixture, NOW, orderedSections, renderCataloguePage, renderDemoPage } from "../demo/render";
import { applyOp } from "../shared/inbox";

async function main() {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const sidebar = await readFile(path.join(root, "client/sidebar.tsx"), "utf8");
  const shared = await readFile(path.join(root, "shared/inbox.ts"), "utf8");
  const renderer = await readFile(path.join(root, "demo/render.ts"), "utf8");
  const demo = renderDemoPage();
  const catalogue = renderCataloguePage();
  const archivedCount = orderedSections(fixture).settled.length;

  for (const label of ["Pinned", "Inbox", "Running", "Snoozed", "Archived"]) {
    assert.ok(sidebar.includes(label), `sidebar source is missing section label: ${label}`);
    assert.ok(demo.includes(label), `demo page is missing section label: ${label}`);
  }
  for (const label of ["Needs you", "Failed", "Woke", "Done"]) {
    assert.ok(shared.includes(label), `shared inbox logic is missing status label: ${label}`);
    assert.ok(demo.includes(label), `demo page is missing status label: ${label}`);
  }
  // A running agent archived during its turn keeps its timer and shows an archive mark next to the spinner.
  const archivingDemo = renderDemoPage(
    { ...fixture, state: { ...fixture.state, "postgres-17": applyOp({}, "settle", NOW) } },
    NOW,
  );
  assert.ok(archivingDemo.includes("status-ic tone-done"), "queued archive shows the archive mark next to the running spinner");
  assert.ok(archivingDemo.includes("M10 12h4"), "demo renderer is missing the archive icon");
  // State-dependent labels live in the renderer even when the default demo page doesn't show them.
  for (const label of ["Show more (", "Inbox zero", "Mark all done (archive)", "Archive all "]) {
    assert.ok(renderer.includes(label), `renderer is missing label: ${label}`);
  }

  assert.ok(demo.includes("Inbox Panel"), "demo uses the Inbox Panel name");
  assert.ok(catalogue.includes("Inbox Panel"), "catalogue uses the Inbox Panel name");
  assert.ok(demo.includes("Add rate limiting to the upload endpoint"), "demo shows the active inbox row");
  assert.ok(demo.includes("42s"), "demo shows the running elapsed label");
  assert.ok(demo.includes("42"), "demo shows a pull request number");
  assert.ok(catalogue.includes("Inbox zero"), "archive frame shows the empty inbox state");
  assert.ok(
    catalogue.includes(`Show more (${archivedCount - 6} left)`),
    "archive frame collapses past the first six archived rows",
  );
  assert.ok(!demo.toLowerCase().includes("blood"), "demo fixture stays generic");
  assert.ok(!catalogue.toLowerCase().includes("blood"), "catalogue fixture stays generic");

  console.log("demo tests passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
