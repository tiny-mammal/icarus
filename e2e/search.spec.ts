import { expect, test } from '@playwright/test';
import { dateKey } from '../src/lib/date';
import { diaryIcs, importPlainIcs, openSearch } from './helpers';

/** A diary where every entry matches, so the results come in batches. */
function manyMatchesIcs(count: number): string {
  return diaryIcs(
    Array.from({ length: count }, (_, i) => ({
      date: dateKey(new Date(2020, 0, 1 + i)),
      title: `Evening walk ${i}`,
    })),
  );
}

test('scrolling through many results loads more without jumping back up', async ({ page }) => {
  await importPlainIcs(page, manyMatchesIcs(300));
  const field = await openSearch(page);
  await field.fill('walk');

  const list = page.getByRole('list').filter({ hasText: 'Evening walk' });
  await expect(list.getByText(/Showing 50 of 300 results/)).toBeVisible();

  // Scroll to the end of the first batch: the next one loads under it.
  const scrolled = await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    return el.scrollTop;
  });
  expect(scrolled).toBeGreaterThan(100);
  await expect(list.getByText(/Showing 100 of 300 results/)).toBeVisible();

  // Give any stray "keep the active row in view" a few frames to misfire.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThanOrEqual(scrolled - 1);

  // A new query starts from the top again.
  await field.fill('evening walk');
  await expect(list.getByText(/Showing 50 of 300 results/)).toBeVisible();
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeLessThan(10);
});

test('closing an opened result brings the results back where they were left', async ({ page }) => {
  await importPlainIcs(page, manyMatchesIcs(300));
  const field = await openSearch(page);
  await field.fill('walk');

  const list = page.getByRole('list').filter({ hasText: 'Evening walk' });
  await expect(list.getByText(/Showing 50 of 300 results/)).toBeVisible();
  await list.evaluate((el) => (el.scrollTop = 400));
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(400);

  // A programmatic click, so nothing scrolls the list before it closes.
  await list.getByRole('listitem').nth(12).getByRole('button').evaluate((el) => el.click());
  const pane = page.getByRole('complementary');
  await expect(pane.getByRole('article')).toBeVisible();

  // Back closes the day; the query, batch and scroll position are as left.
  await page.goBack();
  await expect(pane.getByRole('article')).toBeHidden();
  await expect(list.getByText(/Showing 50 of 300 results/)).toBeVisible();
  await expect(field).toHaveValue('walk');
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(400);

  // A tap away dismisses them, keeping the query for the next focus.
  await page.getByRole('banner').getByText('Icarus').click();
  await expect(list).toBeHidden();
  await expect(field).toHaveValue('walk');
});

test('the sort menu orders one search through its query', async ({ page }) => {
  await importPlainIcs(page, manyMatchesIcs(3));
  const field = await openSearch(page);
  await field.fill('walk');

  const titles = page.getByRole('banner').getByRole('listitem');
  await expect(titles.first()).toContainText('Evening walk 2');
  await page.getByRole('button', { name: 'Sort results, now Newest first' }).click();
  await page.getByRole('menuitemradio', { name: /^Oldest first/ }).click();
  await expect(field).toHaveValue('walk sort:oldest');
  await expect(titles.first()).toContainText('Evening walk 0');
  await expect(field).toBeFocused();

  // Enter opens the active (now oldest) row.
  await field.press('Enter');
  await expect(page.getByRole('complementary').getByRole('article')).toContainText('Evening walk 0');

  // The sort goes with the query: a new search starts newest first again.
  await (await openSearch(page)).fill('');
  await field.fill('walk');
  await expect(titles.first()).toContainText('Evening walk 2');
});

test('the search order preference sets where each search starts', async ({ page }) => {
  await importPlainIcs(page, manyMatchesIcs(3));
  await page.getByRole('button', { name: 'Settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('group', { name: 'Results start with' }).getByRole('button', { name: 'Oldest' }).click();
  await settings.getByRole('button', { name: 'Close' }).click();
  await expect(settings).toBeHidden();

  const field = await openSearch(page);
  await field.fill('walk');
  const titles = page.getByRole('banner').getByRole('listitem');
  await expect(titles.first()).toContainText('Evening walk 0');

  // The sort menu still changes it for this search only.
  await page.getByRole('button', { name: 'Sort results, now Oldest first' }).click();
  await page.getByRole('menuitemradio', { name: /^Newest first/ }).click();
  await expect(field).toHaveValue('walk sort:newest');
  await expect(titles.first()).toContainText('Evening walk 2');

  // Leaving the search returns to the preference, which survives a reload.
  await field.fill('');
  await field.fill('walk');
  await expect(titles.first()).toContainText('Evening walk 0');
  await page.reload();
  await (await openSearch(page)).fill('walk');
  await expect(titles.first()).toContainText('Evening walk 0');
});

test('filters typed in the search narrow and complete with suggestions', async ({ page }) => {
  await importPlainIcs(
    page,
    diaryIcs([
      { date: '2024-03-02', title: 'Harbour fog', location: 'Vigo', body: 'Short.' },
      { date: '2024-05-10', title: 'Long train ride', location: 'Lisbon', body: 'The train went on. '.repeat(80) },
      { date: '2025-01-20', title: 'Back in Lisbon', location: 'Lisbon', body: 'Rain again.' },
    ]),
  );
  const field = await openSearch(page);
  const results = page.locator('[data-search-results]');

  // An empty field lists the filters.
  await expect(results.getByText('Type to search, or add a filter')).toBeVisible();

  // A key offers its values with how many entries each leaves; Tab completes.
  await field.fill('in:li');
  await expect(results.getByRole('button', { name: /in:lisbon\s*Lisbon\s*2/ })).toBeVisible();
  await field.press('Tab');
  await expect(field).toHaveValue('in:lisbon ');
  await expect(results.getByText('2 results')).toBeVisible();

  // Filters combine with each other and with the searched text.
  await field.pressSequentially('chars:>1k');
  await expect(results.getByText('1 result', { exact: true })).toBeVisible();
  await expect(results.getByRole('listitem').filter({ hasText: 'Long train ride' })).toBeVisible();

  // The chips start a filter without typing its key.
  await field.fill('rain');
  await results.getByRole('button', { name: /^Year/ }).click();
  await expect(field).toHaveValue('rain year:');
  await results.getByRole('button', { name: /^year:2025/ }).click();
  await expect(field).toHaveValue('rain year:2025 ');
  await expect(results.getByText('1 result', { exact: true })).toBeVisible();
  await expect(results.getByRole('listitem').filter({ hasText: 'Back in Lisbon' })).toBeVisible();
});

test('Escape closes the results once, without echoing back', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await importPlainIcs(page, manyMatchesIcs(3));
  const field = await openSearch(page);
  await field.fill('walk');
  const list = page.getByRole('list').filter({ hasText: 'Evening walk' });
  await expect(list).toBeVisible();

  await field.press('Escape');
  await expect(list).toBeHidden();
  expect(errors).toEqual([]);
});
