import { expect, test, type Page } from '@playwright/test';
import { dateKey } from '../src/lib/date';
import type { Tracker } from '../src/lib/types';
import { diaryIcs, importPlainIcs } from './helpers';

/**
 * The statistics modal: headline totals, the period selector, the characters
 * chart and the top-days ranking, and the tracking view of scores and habits. Dates are relative to today so the
 * assertions hold whenever the suite runs.
 */

/** The day `offsetDays` from today (negative = the past). */
function day(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return dateKey(d);
}

// Bodies are chosen so totals are known: today holds 11 characters (two
// entries), 40 days ago holds 3, 400 days ago holds 10.
const DIARY_ICS = diaryIcs([
  { date: day(0), title: 'Morning walk', body: 'hello' },
  { date: day(0), title: 'Evening swim', body: 'world!' },
  { date: day(-40), title: 'Midsummer', body: 'abc' },
  { date: day(-400), title: 'New year eve', body: '0123456789' },
]);

async function importDiary(page: Page): Promise<void> {
  await importPlainIcs(page, DIARY_ICS);
}

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Statistics' });
const card = (page: Page, label: string) =>
  dialog(page).getByRole('group', { name: label, exact: true });

const periodSelect = (page: Page) =>
  dialog(page).getByRole('button', { name: /^Statistics period/ });

async function switchPeriod(page: Page, option: string): Promise<void> {
  await periodSelect(page).click();
  await page.getByRole('option', { name: option }).click();
}

test('shows totals, chart and top days for the selected period', async ({ page }) => {
  await importDiary(page);
  await page.getByRole('button', { name: 'Statistics' }).click();
  await expect(dialog(page)).toBeVisible();

  // All time is the default: 4 one-word entries and 24 characters across three days.
  await expect(card(page, 'Entries')).toContainText('4');
  await expect(card(page, 'Words')).toContainText('24 characters');
  await expect(card(page, 'Avg. entry')).toContainText('6 characters');
  await expect(card(page, 'Days written')).toContainText('3 of 401 days');
  await expect(card(page, 'Writing streak')).toContainText('1');
  await expect(
    dialog(page).getByRole('img', { name: 'Characters written over the selected period' }),
  ).toBeVisible();

  const top = dialog(page).locator('ol > li').first();
  await expect(top).toContainText('11');
  await expect(dialog(page).locator('ol > li')).toHaveCount(3);

  // Only today falls inside the last 30 days.
  await switchPeriod(page, 'Last 30 days');
  await expect(card(page, 'Entries')).toContainText('2');
  await expect(card(page, 'Words')).toContainText('11 characters');
  await expect(card(page, 'Avg. entry')).toContainText('6 characters'); // 5.5 rounds up

  // The trailing year adds the entry from 40 days ago.
  await switchPeriod(page, 'Last year');
  await expect(card(page, 'Entries')).toContainText('3');
  await expect(card(page, 'Words')).toContainText('14 characters');
});

test('the chart switches to bars and the averages regroup', async ({ page }) => {
  await importDiary(page);
  await page.getByRole('button', { name: 'Statistics' }).click();
  const chart = dialog(page).getByRole('group', { name: 'Chart' });

  // All time spans three calendar years, so yearly bars are offered.
  await chart.getByRole('button', { name: 'Years' }).click();
  await expect(dialog(page).getByRole('heading', { name: 'Characters written' })).toBeVisible();
  await expect(chart.getByRole('button', { name: 'Years' })).toHaveAttribute('aria-pressed', 'true');

  // Thirty days have no yearly bars: the nearest size stands in.
  await switchPeriod(page, 'Last 30 days');
  await expect(chart.getByRole('button', { name: 'Weeks' })).toHaveAttribute('aria-pressed', 'true');
  await expect(chart.getByRole('button', { name: 'Years' })).toHaveCount(0);

  await switchPeriod(page, 'All time');
  const groups = dialog(page).getByRole('group', { name: 'Group by' });
  await expect(dialog(page).getByRole('heading', { name: 'Average by weekday' })).toBeVisible();
  await groups.getByRole('button', { name: 'Season' }).click();
  await expect(dialog(page).getByRole('list', { name: 'Average by season' }).getByRole('listitem')).toHaveCount(4);
});

test('a custom range narrows the statistics to the days picked', async ({ page }) => {
  await importDiary(page);
  await page.getByRole('button', { name: 'Statistics' }).click();
  await periodSelect(page).click();
  await page.getByRole('option', { name: 'Custom range…' }).click();

  // The picker opens on the period on show (all time), which ends today.
  // Moving just the start keeps that end. Its field shows the current start,
  // 400 days ago, so page forward to 40 days ago and pick it.
  const picker = page.getByRole('dialog', { name: 'Custom range' });
  await picker.getByRole('button', { name: /^From / }).click();
  const start = picker.locator(`[data-key="${day(-40)}"]`);
  for (let i = 0; i < 15 && !(await start.isVisible()); i++) {
    await picker.getByRole('button', { name: 'Next month' }).click();
  }
  await start.click();
  await expect(picker).toContainText('41 days');
  await expect(picker).toContainText('2 with entries');
  await picker.getByRole('button', { name: 'Apply' }).click();

  await expect(picker).toBeHidden();
  await expect(card(page, 'Entries')).toContainText('3');
  await expect(card(page, 'Words')).toContainText('14 characters');

  // The custom range is now the chosen option, and Escape only closes the menu.
  await periodSelect(page).click();
  await expect(page.getByRole('option', { name: /Custom range/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toBeHidden();
  await expect(dialog(page)).toBeVisible();
});

test('a ranking row opens that day and Escape closes the modal', async ({ page }) => {
  await importDiary(page);
  await page.getByRole('button', { name: 'Statistics' }).click();
  await expect(dialog(page)).toBeVisible();

  // The top day is today, so its first entry should open in the reader.
  await dialog(page).locator('ol > li button').first().click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByRole('article').getByText('Morning walk')).toBeVisible();

  await page.getByRole('button', { name: 'Statistics' }).click();
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
});

// Scores 8, 6 and 2 in the last 30 days and a 4 two months ago; the habit is
// done today and yesterday, missed three days ago and done once, long before.
const TRACKER: Tracker = {
  habits: [{ id: 'run', name: 'Morning run' }],
  days: new Map([
    [day(0), { score: { value: 8, scale: 10 }, marks: { run: 'done' }, streaks: {} }],
    [day(-1), { score: { value: 6, scale: 10 }, marks: { run: 'done' }, streaks: {} }],
    [day(-3), { score: { value: 2, scale: 10 }, marks: { run: 'missed' }, streaks: {} }],
    [day(-60), { score: { value: 4, scale: 10 }, marks: { run: 'done' }, streaks: {} }],
  ]),
  scoreScale: 10,
  unmarkedDays: 'pause',
  passStreak: true,
};

test('has no tracking view in a diary that never tracked anything', async ({ page }) => {
  await importDiary(page);
  await page.getByRole('button', { name: 'Statistics' }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole('button', { name: 'Tracking' })).toHaveCount(0);
});

test('the tracking view shows scores and habit streaks for the period', async ({ page }) => {
  await importPlainIcs(page, diaryIcs([{ date: day(0), title: 'Walk', body: 'hello' }], TRACKER));
  await page.getByRole('button', { name: 'Statistics' }).click();
  await dialog(page).getByRole('button', { name: 'Tracking' }).click();

  // All time: four scores averaging 5, two of them passing.
  await expect(card(page, 'Avg. score')).toContainText('5');
  await expect(card(page, 'Passing days')).toContainText('50%');
  await expect(card(page, 'Current run')).toContainText('2');
  await expect(card(page, 'Current run')).toContainText('Passing');
  await expect(card(page, 'Best run')).toContainText('Still going');
  await expect(
    dialog(page).getByRole('img', { name: 'Average score over the selected period' }),
  ).toBeVisible();

  const habit = dialog(page).getByText('Morning run').locator('xpath=ancestor::div[contains(@class, "grid")][1]');
  await expect(habit).toContainText('2 days'); // current streak
  await expect(habit).toContainText('Your longest'); // it is the longest the habit has had

  // The last 30 days leave out the old 4, but not the streak.
  await switchPeriod(page, 'Last 30 days');
  await expect(card(page, 'Avg. score')).toContainText('5.3');
  await expect(card(page, 'Passing days')).toContainText('67%');
  await expect(habit).toContainText('2 days');
});

test('switching to the tracking view and back keeps the period', async ({ page }) => {
  await importPlainIcs(page, diaryIcs([{ date: day(0), title: 'Walk', body: 'hello' }], TRACKER));
  await page.getByRole('button', { name: 'Statistics' }).click();
  await switchPeriod(page, 'Last 30 days');
  await dialog(page).getByRole('button', { name: 'Tracking' }).click();
  await expect(card(page, 'Avg. score')).toContainText('5.3');
  await dialog(page).getByRole('button', { name: 'Writing' }).click();
  await expect(card(page, 'Entries')).toContainText('1');
});

test('best and worst share one tile and keep their history when the period changes', async ({ page }) => {
  const tracker: Tracker = {
    ...TRACKER,
    days: new Map([...TRACKER.days,
      [day(-61), { score: { value: 3, scale: 10 }, marks: {}, streaks: {} }],
    ]),
  };
  await importPlainIcs(page, diaryIcs([{ date: day(0), title: 'Walk', body: 'hello' }], tracker));
  await page.getByRole('button', { name: 'Statistics' }).click();
  await dialog(page).getByRole('button', { name: 'Tracking' }).click();

  const best = card(page, 'Best run');
  await expect(best).toContainText('2 days');
  const toggle = dialog(page).getByRole('button', { name: /Show worst run$/ });
  await expect(toggle.locator('..').locator(':scope > *')).toHaveCount(4);
  await toggle.click();

  const worst = card(page, 'Worst run');
  await expect(worst).toContainText('3 days');
  await expect(dialog(page).getByRole('button', { name: /Worst run: 3 days.*Show best run$/ })).toBeVisible();
  await switchPeriod(page, 'Last 30 days');
  await expect(worst).toContainText('3 days');
  await expect(worst).not.toContainText('Still going');

  await dialog(page).getByRole('button', { name: /Show best run$/ }).focus();
  await page.keyboard.press('Enter');
  await expect(best).toContainText('2 days');
  await expect(best).toContainText('Still going');
  await page.keyboard.press('Space');
  await expect(worst).toContainText('3 days');
});

test('hemisphere preference persists and changes seasonal writing and tracking averages', async ({ page }) => {
  const year = new Date().getFullYear() - 1;
  const january = `${year}-01-15`;
  const july = `${year}-07-15`;
  const tracker: Tracker = {
    ...TRACKER,
    days: new Map([
      [january, { score: { value: 9, scale: 10 }, marks: {}, streaks: {} }],
      [july, { score: { value: 2, scale: 10 }, marks: {}, streaks: {} }],
    ]),
  };
  await importPlainIcs(page, diaryIcs([
    { date: january, title: 'January', body: 'a'.repeat(100) },
    { date: july, title: 'July', body: 'b' },
  ], tracker));
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await settings.getByRole('button', { name: /^Hemisphere:/ }).click();
  await page.getByRole('option', { name: 'Southern' }).click();
  await expect(settings.getByRole('button', { name: 'Hemisphere: Southern' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Statistics' }).click();
  await dialog(page).getByRole('group', { name: 'Group by' }).getByRole('button', { name: 'Season' }).click();
  const seasonal = dialog(page).getByRole('list', { name: 'Average by season' });
  const summer = seasonal.getByRole('listitem').nth(1);
  const winter = seasonal.getByRole('listitem').nth(3);
  const summerDescription = await summer.getAttribute('aria-label');
  const winterDescription = await winter.getAttribute('aria-label');
  await dialog(page).getByRole('button', { name: 'Tracking' }).click();
  await expect(seasonal.getByRole('listitem').nth(1)).toHaveAttribute('aria-label', /9/);
  await expect(seasonal.getByRole('listitem').nth(3)).toHaveAttribute('aria-label', /2/);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Hemisphere: Southern' })).toBeVisible();
  await settings.getByRole('button', { name: /^Hemisphere:/ }).click();
  await page.getByRole('option', { name: 'Northern' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Statistics' }).click();
  await dialog(page).getByRole('group', { name: 'Group by' }).getByRole('button', { name: 'Season' }).click();
  // The values swap seasons when the hemisphere changes.
  const northSummer = await seasonal.getByRole('listitem').nth(1).getAttribute('aria-label');
  const northWinter = await seasonal.getByRole('listitem').nth(3).getAttribute('aria-label');
  expect(northSummer?.replace('Summer', '')).toBe(winterDescription?.replace('Winter', ''));
  expect(northWinter?.replace('Winter', '')).toBe(summerDescription?.replace('Summer', ''));
});
