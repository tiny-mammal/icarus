import { expect, test } from '@playwright/test';
import { dateKey } from '../src/lib/date';
import { openDay, startPlainDiary } from './helpers';

test('the reader shows the entry length under the title', async ({ page }) => {
  await startPlainDiary(page);
  await page.getByRole('button', { name: 'New entry', exact: true }).click();
  await page.locator('.ProseMirror').click();
  await page.keyboard.type('Dear **diary**');
  await page.getByRole('button', { name: 'Save entry' }).click();
  await openDay(page, dateKey(new Date()));
  await expect(page.getByTestId('entry-length')).toHaveText('2 words · 10 chars');
});

test('Save draft puts the entry away among the drafts, without the strip', async ({ page }) => {
  await startPlainDiary(page);
  await page.getByRole('button', { name: 'New entry', exact: true }).click();
  const saveDraft = page.getByRole('button', { name: 'Save draft' });
  // Nothing to put away yet.
  await expect(saveDraft).toBeDisabled();

  await page.getByPlaceholder('Title', { exact: true }).fill('For later');
  await saveDraft.click();
  await expect(page.locator('.ProseMirror')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Continue writing/ })).toHaveCount(0);

  // The toast says where it went and reopens it.
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByPlaceholder('Title', { exact: true })).toHaveValue('For later');

  // Minimizing it now parks it in the strip again.
  await page.getByRole('button', { name: 'Minimize' }).click();
  await expect(page.getByRole('button', { name: /^Continue writing/ })).toContainText('For later');
});

test('undo and redo buttons appear once writing starts and step through the body history', async ({ page }) => {
  await startPlainDiary(page);
  await page.getByRole('button', { name: 'New entry', exact: true }).click();
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  const redo = page.getByRole('button', { name: 'Redo', exact: true });
  const body = page.locator('.ProseMirror');
  await expect(undo).toBeHidden();
  await expect(redo).toBeHidden();

  await body.click();
  await page.keyboard.type('Dear diary');
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();

  await undo.click();
  await expect(body).not.toContainText('Dear diary');
  await expect(body).toBeFocused();
  await expect(undo).toBeDisabled();
  await expect(redo).toBeEnabled();

  await redo.click();
  await expect(body).toContainText('Dear diary');
  await expect(redo).toBeDisabled();
});

test('a select at the bottom of Settings opens upwards and Escape closes only its list', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 520 });
  await startPlainDiary(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const format = settings.getByRole('button', { name: /^Date format/ });
  await format.scrollIntoViewIfNeeded();
  await format.focus();
  await page.keyboard.press('ArrowDown');
  const list = settings.getByRole('listbox', { name: 'Date format' });
  await expect(list).toBeInViewport({ ratio: 1 });

  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await expect(settings).toBeVisible();
  await expect(format).toBeFocused();
});

test('selecting text opens a format menu for bold and heading levels', async ({ page }) => {
  await startPlainDiary(page);
  await page.getByRole('button', { name: 'New entry', exact: true }).click();
  const body = page.locator('.ProseMirror');
  const toolbar = page.getByRole('toolbar', { name: 'Text format' });
  await body.click();
  await page.keyboard.type('Dear diary');
  // A caret alone doesn't call for it.
  await expect(toolbar).toBeHidden();

  await body.getByText('Dear diary').dblclick();
  await expect(toolbar).toBeVisible();
  const bold = toolbar.getByRole('button', { name: 'Bold' });
  await expect(bold).toHaveAttribute('aria-pressed', 'false');
  await bold.click();
  await expect(body.locator('strong')).toHaveText('diary');
  await expect(bold).toHaveAttribute('aria-pressed', 'true');
  await expect(body).toBeFocused();

  // Headings pick a level from a menu that opens above the button.
  const heading = toolbar.getByRole('button', { name: 'Heading' });
  const levels = page.getByRole('menu', { name: 'Heading' });
  await heading.click();
  await expect(levels.getByRole('menuitemradio', { name: 'Normal text' })).toHaveAttribute('aria-checked', 'true');
  const menuBox = (await levels.boundingBox())!;
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual((await heading.boundingBox())!.y);
  await levels.getByRole('menuitemradio', { name: 'Heading 2' }).click();
  await expect(levels).toBeHidden();
  await expect(body.locator('h2')).toHaveText('Dear diary');
  await expect(body).toBeFocused();

  // Escape closes only the menu, not the editor.
  await heading.click();
  await expect(levels.getByRole('menuitemradio', { name: 'Heading 2' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(levels).toBeHidden();
  await expect(body).toBeVisible();

  await heading.click();
  await levels.getByRole('menuitemradio', { name: 'Normal text' }).click();
  await expect(body.locator('h2')).toHaveCount(0);

  // Collapsing the selection puts it away.
  await page.keyboard.press('End');
  await expect(toolbar).toBeHidden();
});
