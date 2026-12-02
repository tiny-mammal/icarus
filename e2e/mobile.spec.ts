import { devices, expect, test, type Page } from '@playwright/test';
import { dateKey } from '../src/lib/date';
import {
  diaryIcs,
  importPlainIcs,
  openSearch,
  SAMPLE_ENTRY,
  SAMPLE_TRACKER,
  startPlainDiary,
  searchResult,
  touchDrag as drag,
} from './helpers';

/**
 * Phone layout: every entry in one feed with a calendar sheet to jump around,
 * swipes that page through months and days, and bottom sheets that close on
 * a pull-down. Touches go through CDP so they are real touch events.
 */

const { defaultBrowserType: _, ...pixel } = devices['Pixel 7'];
test.use(pixel);

const DIARY_ICS = diaryIcs([
  { date: '2026-06-08', title: 'Morning walk', location: 'Lisbon' },
  { date: '2026-06-20', title: 'Midsummer' },
]);

test('opens the calendar from an entry date and returns to the selected day', async ({ page, context }) => {
  await importPlainIcs(page, DIARY_ICS);
  const cdp = await context.newCDPSession(page);
  await page.getByRole('button', { name: /Morning walk$/ }).click();
  const pane = page.getByRole('complementary');
  const date = pane.getByRole('button', { name: /open calendar/ });
  await date.click();
  const sheet = page.getByRole('dialog', { name: 'Calendar' });
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('button[aria-haspopup="dialog"]')).toContainText('June 2026');
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const grid = (await sheet.locator('[data-daykey]').first().boundingBox())!;
  await drag(cdp, [340, grid.y + 60], [60, grid.y + 70]);
  await expect(sheet.locator('button[aria-haspopup="dialog"]')).toContainText('July 2026');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(pane.getByRole('article')).toContainText('Morning walk');
  await date.click();
  await sheet.getByRole('button', { name: /Midsummer$/ }).click();
  await expect(sheet).toBeHidden();
  await expect(pane.getByRole('article')).toContainText('Midsummer');
});

test('lists every entry, jumps through the calendar sheet and swipes days', async ({ page, context }) => {
  await importPlainIcs(page, DIARY_ICS);
  const cdp = await context.newCDPSession(page);

  // Every entry, newest first, under its month.
  const feed = page.getByRole('region', { name: 'Entries' });
  const entries = feed.getByRole('listitem').getByRole('button');
  await expect(entries).toHaveText([/Midsummer/, /Morning walk/]);
  await expect(entries.nth(1)).toContainText('Lisbon');

  // Opening an entry from the feed, then swiping to the next day with entries.
  await entries.nth(1).click();
  const pane = page.getByRole('complementary');
  await expect(pane.getByRole('article')).toContainText('Morning walk');
  // Let the pane finish sliding in before swiping across it.
  await pane.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await drag(cdp, [340, 500], [60, 510]);
  await expect(pane.getByRole('article')).toContainText('Midsummer');
  // Past the last entry the page resists and springs back.
  await page.waitForTimeout(450);
  await drag(cdp, [340, 500], [60, 510]);
  await page.waitForTimeout(450);
  await expect(pane.getByRole('article')).toContainText('Midsummer');
  await expect(pane.locator('.will-change-transform')).toHaveAttribute('style', /translateX\(-100%\)/);
  await pane.getByRole('button', { name: 'Close' }).click();

  // The pinned month opens the calendar on it; it pages with a swipe.
  await feed.getByRole('button', { name: 'June 2026, open calendar' }).click();
  const sheet = page.getByRole('dialog', { name: 'Calendar' });
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const month = sheet.locator('button[aria-haspopup="dialog"]');
  await expect(month).toContainText('June 2026');
  const grid = (await sheet.locator('[data-daykey]').first().boundingBox())!;
  await drag(cdp, [340, grid.y + 60], [60, grid.y + 70]);
  await expect(month).toContainText('July 2026');
  await drag(cdp, [60, grid.y + 60], [340, grid.y + 70]);
  await expect(month).toContainText('June 2026');

  // Picking a day closes the sheet and opens it. A tap right after a swipe
  // counts as the finger lifting, so wait for the page to settle first.
  await page.waitForTimeout(450);
  await sheet.getByRole('button', { name: /Midsummer$/ }).click();
  await expect(sheet).toBeHidden();
  await expect(pane.getByRole('article')).toContainText('Midsummer');
  await pane.getByRole('button', { name: 'Close' }).click();

  // Settings opens as a bottom sheet that closes when pulled down.
  await page.getByRole('button', { name: 'Settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings).toBeVisible();
  await settings.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const box = (await settings.boundingBox())!;
  await drag(cdp, [200, box.y + 16], [200, box.y + 260], 320);
  await expect(settings).toBeHidden();
});

test('statistics page between writing and tracking with a swipe', async ({ page, context }) => {
  await importPlainIcs(page, diaryIcs([SAMPLE_ENTRY], SAMPLE_TRACKER));
  const cdp = await context.newCDPSession(page);
  await page.getByRole('button', { name: 'Statistics' }).click();
  const dialog = page.getByRole('dialog', { name: 'Statistics' });
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const views = dialog.getByRole('group', { name: 'View' });
  const writing = views.getByRole('button', { name: 'Writing' });
  const tracking = views.getByRole('button', { name: 'Tracking' });
  await expect(writing).toHaveAttribute('aria-pressed', 'true');

  const box = (await dialog.locator('.will-change-transform').boundingBox())!;
  const y = box.y + 80;

  // The highlight follows the finger: halfway through the drag it sits
  // between the two options.
  const pill = views.locator('span[aria-hidden]');
  const left = async () => (await pill.boundingBox())!.x;
  const start = await left();
  const end = (await tracking.boundingBox())!.x;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 340, y }] });
  for (const x of [320, 300, 280, 260, 240, 220]) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
  }
  await page.waitForTimeout(100);
  const mid = await left();
  expect(mid).toBeGreaterThan(start + 2);
  expect(mid).toBeLessThan(end);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(tracking).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(450);
  await drag(cdp, [60, y], [340, y + 10]);
  await expect(writing).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(450);
  await drag(cdp, [340, y], [60, y + 10]);
  await expect(tracking).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(450);
  // Past the last view it springs back.
  await drag(cdp, [340, y], [60, y + 10]);
  await page.waitForTimeout(450);
  await expect(tracking).toHaveAttribute('aria-pressed', 'true');
  await drag(cdp, [60, y], [340, y + 10]);
  await expect(writing).toHaveAttribute('aria-pressed', 'true');
  // The switch slides it as well.
  await page.waitForTimeout(450);
  await tracking.click();
  await expect(tracking).toHaveAttribute('aria-pressed', 'true');
});

test('search unfolds from its icon over the whole top bar', async ({ page }) => {
  await importPlainIcs(page, DIARY_ICS);
  const bar = page.getByRole('banner');
  const icon = bar.getByRole('button', { name: 'Search', exact: true });
  await expect(page.getByRole('textbox', { name: 'Search entries' })).toHaveCount(0);

  const field = await openSearch(page, (target) => target.tap());
  await expect(icon).toHaveAttribute('aria-expanded', 'true');
  // Wider than any slot the actions would have left it.
  const width = page.viewportSize()!.width;
  expect((await field.boundingBox())!.width).toBeGreaterThan(width / 2);

  await field.fill('walk');
  await searchResult(page, 'Morning walk').tap();
  await expect(page.getByRole('article').getByText('Morning walk')).toBeVisible();
  await expect(field).toHaveCount(0);

  // An empty search folds back from its back arrow.
  await openSearch(page, (target) => target.tap());
  await bar.getByRole('button', { name: 'Close search' }).tap();
  await expect(field).toHaveCount(0);
  await expect(icon).toHaveAttribute('aria-expanded', 'false');
});

test('back folds the unfolded search instead of leaving the app', async ({ page }) => {
  await importPlainIcs(page, DIARY_ICS);
  const icon = page.getByRole('banner').getByRole('button', { name: 'Search', exact: true });
  const field = await openSearch(page, (target) => target.tap());
  await field.fill('walk');
  await expect(page.getByText('Morning walk').first()).toBeVisible();

  await page.goBack();
  await expect(field).toHaveCount(0);
  await expect(icon).toHaveAttribute('aria-expanded', 'false');
  await expect(page).not.toHaveURL('about:blank');
});

test('title and subtitle scroll away with a long body while writing', async ({ page }) => {
  await startPlainDiary(page);
  await page.getByRole('button', { name: /^New entry$/ }).click();
  const title = page.getByPlaceholder('Title', { exact: true });
  await title.fill('A long day');
  const body = page.locator('.ProseMirror');
  await body.click();
  for (let i = 0; i < 40; i++) await page.keyboard.press('Enter');
  await page.keyboard.type('The last line');

  // Following the caret down scrolls the whole page, header fields included.
  await expect(body.getByText('The last line')).toBeInViewport();
  await expect(title).not.toBeInViewport();
});

test('a back-to-top button returns a long feed and a long entry to the top', async ({ page }) => {
  const ics = diaryIcs(
    Array.from({ length: 60 }, (_, i) => ({
      date: dateKey(new Date(2026, 0, 1 + i)),
      title: `Day ${i}`,
      body: i === 59 ? [...Array(40).fill('A long paragraph about the day.'), 'The final line.'].join('\n\n') : 'A short note.',
    })),
  );
  await importPlainIcs(page, ics);
  const toTop = page.getByRole('button', { name: 'Back to top' });

  // The feed: hidden at the top, offered once a screen down.
  const feed = page.getByRole('region', { name: 'Entries' }).locator('> div').first();
  await expect(toTop).toHaveCount(0);
  await feed.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await toTop.tap();
  await expect.poll(() => feed.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(toTop).toHaveCount(0);

  // A parked draft moves the floating button up; the final feed row must clear it.
  await page.getByRole('button', { name: 'New entry', exact: true }).click();
  await page.getByPlaceholder('Title', { exact: true }).fill('Parked draft');
  await page.getByRole('button', { name: 'Minimize' }).click();
  await feed.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  const lastRow = feed.getByRole('button', { name: /Day 0$/ });
  await expect(toTop).toBeVisible();
  await expect.poll(async () => (await lastRow.boundingBox())!.y + (await lastRow.boundingBox())!.height)
    .toBeLessThanOrEqual((await toTop.boundingBox())!.y);
  await toTop.tap();
  await expect.poll(() => feed.evaluate((el) => el.scrollTop)).toBe(0);

  // A long entry read in the day pane.
  await page.getByRole('button', { name: /Day 59$/ }).tap();
  const reader = page.locator('aside .overflow-y-auto:not([inert])');
  await reader.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  const finalLine = reader.getByText('The final line.');
  const readerTopButton = page.locator('aside').getByRole('button', { name: 'Back to top' });
  await expect(readerTopButton).toBeVisible();
  await expect.poll(async () => (await finalLine.boundingBox())!.y + (await finalLine.boundingBox())!.height)
    .toBeLessThanOrEqual((await readerTopButton.boundingBox())!.y);
  await page.locator('aside').getByRole('button', { name: 'Back to top' }).tap();
  await expect.poll(() => reader.evaluate((el) => el.scrollTop)).toBe(0);
});

test('a format bar sits above the keyboard while typing the body', async ({ page }) => {
  await startPlainDiary(page);
  await page.getByRole('button', { name: /^New entry$/ }).click();
  const toolbar = page.getByRole('toolbar', { name: 'Text format' });
  await expect(toolbar).toBeHidden();

  const body = page.locator('.ProseMirror');
  await body.tap();
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole('button', { name: 'Heading' }).tap();
  await page.getByRole('menuitemradio', { name: 'Heading 1' }).tap();
  await page.keyboard.type('Morning');
  await expect(body.locator('h1')).toHaveText('Morning');

  await page.keyboard.press('Enter');
  await toolbar.getByRole('button', { name: 'Bulleted list' }).tap();
  await page.keyboard.type('Coffee');
  await expect(body.locator('ul li')).toHaveText('Coffee');
  await expect(toolbar.getByRole('button', { name: 'Bulleted list' })).toHaveAttribute('aria-pressed', 'true');

  // Leaving the body for the title hides it again.
  await page.getByPlaceholder('Title', { exact: true }).tap();
  await expect(toolbar).toBeHidden();
});
