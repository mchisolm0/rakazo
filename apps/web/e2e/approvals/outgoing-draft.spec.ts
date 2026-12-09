import { expect, test } from "@playwright/test";
import { captureScreenshot } from "../helpers/helpers";

test("an outgoing email can be reviewed and edited before sending", async ({ page }, testInfo) => {
  await page.goto("/e2e/fixtures/gallery.html?embed&scenario=approvals&theme=dark");
  const draft = page.getByTestId("outgoing-draft-card");
  await expect(draft.getByText("alex@example.test")).toBeVisible();
  await expect(draft.getByRole("textbox", { name: "To" })).toHaveValue("sam@example.test");
  await expect(draft.getByRole("textbox", { name: "Subject" })).toHaveValue("Friday handoff");
  await expect(draft.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await expect(draft.getByRole("button", { name: "Save draft", exact: true })).toHaveCount(0);
  await draft.scrollIntoViewIfNeeded();
  const screenshot = testInfo.outputPath("outgoing-email-draft.png");
  await draft.screenshot({ path: screenshot, animations: "disabled", caret: "hide" });
  await testInfo.attach("outgoing-email-draft", { contentType: "image/png", path: screenshot });

  await draft.getByRole("button", { name: "Cc", exact: true }).click();
  await expect(draft.getByRole("textbox", { name: "Cc" })).toBeVisible();
  await draft.getByRole("textbox", { name: "Cc" }).fill("bad-cc");
  await expect(draft.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await expect(draft.getByRole("button", { name: "Save draft", exact: true })).toBeDisabled();
  await draft.getByRole("textbox", { name: "Cc" }).fill("pat@example.test, lee@example.test");
  await expect(draft.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await expect(draft.getByRole("button", { name: "Save draft", exact: true })).toBeEnabled();
  const editedScreenshot = testInfo.outputPath("outgoing-email-draft-edited.png");
  await draft.screenshot({ path: editedScreenshot, animations: "disabled", caret: "hide" });
  await testInfo.attach("outgoing-email-draft-edited", {
    contentType: "image/png",
    path: editedScreenshot,
  });

  await draft.getByRole("textbox", { name: "To" }).fill("invalid");
  await expect(draft.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await draft.getByRole("textbox", { name: "To" }).fill("taylor@example.test");
  await draft.getByRole("textbox", { name: "Subject" }).fill("");
  await draft.getByRole("textbox", { name: "Message" }).fill("");
  await expect(draft.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await draft.getByRole("textbox", { name: "Message" }).fill("Could you review this on Thursday?");
  await expect(draft.getByRole("textbox", { name: "To" })).toHaveValue("taylor@example.test");
  await expect(draft.getByRole("textbox", { name: "Message" })).toHaveValue(
    "Could you review this on Thursday?",
  );
  await expect(draft.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
});

test("a batched app action approval shows its details and controls", async ({ page }, testInfo) => {
  await page.goto("/e2e/fixtures/gallery.html?embed&scenario=batched-app-action&theme=light");
  const detail = page.getByTestId("ask-detail");
  const card = detail.locator("..");

  await expect(detail).toBeVisible();
  await expect(card.getByRole("button", { name: "Allow once", exact: true })).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  await captureScreenshot(page, testInfo, "01-batched-app-action-approval-card");
});
