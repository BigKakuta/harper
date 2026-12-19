import { expect, test } from './fixtures';
import { openExtensionPage, setStoredDomainStatus } from './testUtils';

const testPage = 'http://localhost:8081/simple_textarea.html';

test.skip(
	({ browserName }) => browserName === 'firefox',
	'Playwright cannot navigate to the Firefox extension options page.',
);

test.beforeEach(async ({ context, page }) => {
	await openExtensionPage(context, page, 'options.html');
	await expect(page.getByLabel('Auto-apply suggestions')).toHaveValue('off');
});

test('persists single mode and leaves ambiguous spellings for review', async ({ page }) => {
	const setting = page.getByLabel('Auto-apply suggestions');
	await setting.selectOption('single');
	await page.reload();
	await expect(setting).toHaveValue('single');
	await page.goto(testPage);
	const editor = page.locator('textarea');
	// Wait for the content script before sending the edit.
	await editor.fill('I have a speling problem.');
	await expect(page.locator('#harper-highlight').first()).toBeVisible();
	await editor.fill('This is an test. I have a speling problem.');
	await expect(editor).toHaveValue('This is a test. I have a speling problem.');
	await expect(page.locator('#harper-highlight').first()).toBeVisible();
	await editor.press('ControlOrMeta+z');
	await expect(editor).toHaveValue('This is an test. I have a speling problem.');
	await expect(page.locator('#harper-highlight')).toHaveCount(2);
});

test('uses the first suggestion, preserves the caret and picks up changes in open tabs', async ({
	page,
	context,
}) => {
	const tab = await context.newPage();
	await tab.goto(testPage);
	const editor = tab.locator('textarea');
	await editor.fill('This is an test.');
	await expect(tab.locator('#harper-highlight').first()).toBeVisible();
	await page.bringToFront();
	await page.getByLabel('Auto-apply suggestions').selectOption('first');
	await tab.bringToFront();
	await expect(editor).toHaveValue('This is an test.');
	await editor.fill('This is an test. 🙂 I have a speling problem.');
	await expect(editor).toHaveValue('This is a test. 🙂 I have a spelling problem.');
	await tab.keyboard.insertText(' More');
	await expect(editor).toHaveValue('This is a test. 🙂 I have a spelling problem. More');

	await page.bringToFront();
	await page.getByLabel('Auto-apply suggestions').selectOption('off');
	await tab.bringToFront();
	await editor.fill('This is an test.');
	await expect(tab.locator('#harper-highlight').first()).toBeVisible();
	await tab.waitForTimeout(700);
	await expect(editor).toHaveValue('This is an test.');
});

test('waits for a word boundary and skips edits after focus moves', async ({ page }) => {
	await page.getByLabel('Auto-apply suggestions').selectOption('first');
	await page.goto(testPage);
	const editor = page.locator('textarea');
	await editor.fill('Here is teh');
	await expect(page.locator('#harper-highlight').first()).toBeVisible();
	await page.waitForTimeout(700);
	await expect(editor).toHaveValue('Here is teh');
	await editor.press('Space');
	await expect(editor).toHaveValue('Here is the ');
	await editor.fill('This is an test.');
	await editor.blur();
	await page.waitForTimeout(700);
	await expect(editor).toHaveValue('This is an test.');
});

test('corrects text inside an editable paragraph', async ({ page }) => {
	await page.getByLabel('Auto-apply suggestions').selectOption('single');
	await page.goto('http://localhost:8081/editable_body.html');
	const paragraph = page.locator('p');
	await paragraph.click();
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.insertText('This is an test.');
	await expect(page.locator('body')).toContainText('This is a test.');
	await page.keyboard.insertText(' More');
	await expect(page.locator('body')).toContainText('This is a test. More');
});

test('leaves disabled sites and fields with a selection alone', async ({ context, page }) => {
	await page.getByLabel('Auto-apply suggestions').selectOption('first');
	await page.goto(testPage);
	const editor = page.locator('textarea');
	await editor.fill('This is an test.');
	await editor.selectText();
	await expect(page.locator('#harper-highlight').first()).toBeVisible();
	await page.waitForTimeout(700);
	await expect(editor).toHaveValue('This is an test.');

	await setStoredDomainStatus(context, 'localhost', false);
	await editor.fill('');
	await editor.fill('This is an test.');
	await expect(page.locator('#harper-highlight')).toHaveCount(0);
	await page.waitForTimeout(700);
	await expect(editor).toHaveValue('This is an test.');
});
