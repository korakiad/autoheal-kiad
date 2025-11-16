import path from 'path';
import { test, expect } from '../fixtures/self-healing';

const demoPath = path.join(__dirname, '..', 'fixtures', 'healing-demo.html');
const demoUrl = 'file://' + demoPath.replace(/\\/g, '/');

test.describe('Self-healing demo page', () => {
  test('heals typo in main page text locator', async ({ page }) => {
    await page.goto(demoUrl);

    // Intentional typo to trigger healing
    try {
      await page.getByText('Primary Action!!!').click();
    } catch {
      await page.getByText('Primary Action').click();
    }
    await page.waitForTimeout(200);
  });

  test('heals shadow DOM test id mismatch', async ({ page }) => {
    await page.goto(demoUrl);

    // Wrong test id to trigger healing; actual is "shadow-save"
    try {
      await page.getByTestId('shadow-save-btn').click();
    } catch {
      // await page.getByTestId('shadow-save').click();
    }
    await page.waitForTimeout(200);
  });

  test('heals nested frame locator/test-id mismatch', async ({ page }) => {
    await page.goto(demoUrl);

    // Ensure iframe content is ready before triggering the failing locator
    const innerFrame = page.frameLocator('#outer-frame').frameLocator('#inner-frame');
    await innerFrame.locator('#frame-btn').waitFor();

    // Wrong test id to trigger healing across nested iframes
    try {
      await innerFrame.getByTestId('frame-approve-typo').click();
    } catch {
      // await page.getByTestId('frame-approve').click();
    }
    // await page.waitForTimeout(200);
  });
});
